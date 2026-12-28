import { createHash } from 'node:crypto';
import { detectSecrets, isSecretKey } from '../../runtime/mind-secrets.js';
import { canonical } from '../../runtime/mind-store.js';
import type { ResolvedServerEntry, ServerEntry } from './types.js';

export const ENV_REF_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const MIN_SECRET_LENGTH = 4;
const MIN_ENCODED_SECRET_LENGTH = 8;
const AUTH_SCHEME_PAYLOAD_RE = /^(?:Bearer|Basic|Token)\s+(\S+)$/i;
const REDACTED_MARKER_RE = /\[REDACTED(?::[A-Za-z_][A-Za-z0-9_]*)?\]/;
const REDACTED_MARKER_GLOBAL_RE = /\[REDACTED(?::[A-Za-z_][A-Za-z0-9_]*)?\]/g;
const REDACTED_PREFIX_SEP_RE = /(?:=>|->|=|:|：|\s)["'`]?$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export type SecretPattern = {
  readonly value: string;
  readonly label?: string | undefined;
};

export type ConnectorSecretBag = {
  readonly entries: readonly SecretPattern[];
};

export const EMPTY_SECRET_BAG: ConnectorSecretBag = { entries: [] };

export type ResolveServerSuccess = {
  readonly ok: true;
  readonly resolved: ResolvedServerEntry;
  readonly secrets: ConnectorSecretBag;
  readonly credentialDigest: string;
};

export type ResolveServerMissingAuth = {
  readonly ok: false;
  readonly missingVars: readonly string[];
  readonly authHint: string;
  readonly lastError: string;
  readonly secrets: ConnectorSecretBag;
};

export type ResolveServerResult = ResolveServerSuccess | ResolveServerMissingAuth;

function registerSecret(
  map: Map<string, string | undefined>,
  raw: string,
  label?: string,
): void {
  if (raw.length < MIN_SECRET_LENGTH) return;
  const existing = map.get(raw);
  if (!map.has(raw) || (!existing && label)) {
    map.set(raw, label);
  }
  const authPayload = AUTH_SCHEME_PAYLOAD_RE.exec(raw.trim());
  if (authPayload?.[1] && authPayload[1].length >= MIN_SECRET_LENGTH) {
    const inner = authPayload[1];
    if (!map.has(inner) || (!map.get(inner) && label)) {
      map.set(inner, label);
    }
    if (inner.length >= MIN_ENCODED_SECRET_LENGTH) {
      addEncodedVariants(map, inner, label);
    }
  }
  if (raw.length >= MIN_ENCODED_SECRET_LENGTH) {
    addEncodedVariants(map, raw, label);
  }
}

function addEncodedVariants(
  map: Map<string, string | undefined>,
  value: string,
  label?: string,
): void {
  const urlEncoded = encodeURIComponent(value);
  if (urlEncoded !== value && urlEncoded.length >= MIN_SECRET_LENGTH) {
    if (!map.has(urlEncoded) || (!map.get(urlEncoded) && label)) {
      map.set(urlEncoded, label);
    }
  }
  const b64 = Buffer.from(value, 'utf8').toString('base64');
  if (b64 !== value && b64.length >= MIN_SECRET_LENGTH) {
    if (!map.has(b64) || (!map.get(b64) && label)) {
      map.set(b64, label);
    }
  }
}

function buildSecretBag(map: Map<string, string | undefined>): ConnectorSecretBag {
  const entries: SecretPattern[] = [...map.entries()]
    .map(([value, label]) => (label ? { value, label } : { value }))
    .sort((a, b) => b.value.length - a.value.length || a.value.localeCompare(b.value));
  return { entries };
}

/** Extracts sorted deduplicated `${VAR}` references from a string. */
export function extractEnvReferences(value: string): string[] {
  const refs = new Set<string>();
  ENV_REF_RE.lastIndex = 0;
  for (const match of value.matchAll(ENV_REF_RE)) {
    if (match[1]) refs.add(match[1]);
  }
  return [...refs].sort();
}

function computeCredentialDigest(data: unknown): string {
  return createHash('sha256').update(canonical(data)).digest('hex');
}

function resolveStringMap(
  record: Readonly<Record<string, string>>,
  envSource: NodeJS.ProcessEnv,
  secretMap: Map<string, string | undefined>,
  missingVars: Set<string>,
): Record<string, string> {
  const resolved: Record<string, string> = {};
  for (const [key, rawValue] of Object.entries(record)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const varRefs: string[] = [];
    ENV_REF_RE.lastIndex = 0;
    const substituted = rawValue.replace(ENV_REF_RE, (_full, varName: string) => {
      varRefs.push(varName);
      const raw = Object.hasOwn(envSource, varName) ? envSource[varName] : undefined;
      const val = typeof raw === 'string' ? raw : undefined;
      if (val === undefined || val === '') {
        missingVars.add(varName);
        return '';
      }
      registerSecret(secretMap, val, varName);
      return val;
    });
    resolved[key] = substituted;
    if (isSecretKey(key) && substituted.length >= MIN_SECRET_LENGTH) {
      const soleLabel = varRefs.length === 1 ? varRefs[0] : undefined;
      registerSecret(secretMap, substituted, soleLabel);
    }
  }
  return resolved;
}

/**
 * Resolves `${VAR}` references in memory at connect/reconnect time without touching disk.
 * Missing or empty referenced variables fail closed with safe `needs_auth` diagnostics.
 */
export function resolveServerEntry(
  entry: ServerEntry,
  envSource: NodeJS.ProcessEnv,
): ResolveServerResult {
  const secretMap = new Map<string, string | undefined>();
  const missingVars = new Set<string>();

  if ('url' in entry) {
    const headers = resolveStringMap(entry.headers, envSource, secretMap, missingVars);
    const secrets = buildSecretBag(secretMap);
    if (missingVars.size > 0) {
      const sorted = [...missingVars].sort();
      return {
        ok: false,
        missingVars: sorted,
        authHint: `Missing environment variable(s): ${sorted.join(', ')}`.slice(0, 300),
        lastError: `Missing required credentials (${sorted.map(v => `\${${v}}`).join(', ')})`.slice(0, 500),
        secrets,
      };
    }
    return {
      ok: true,
      resolved: { kind: 'http', url: entry.url, headers },
      secrets,
      credentialDigest: computeCredentialDigest({ kind: 'http', url: entry.url, headers }),
    };
  }

  const resolvedExplicitEnv = resolveStringMap(entry.env, envSource, secretMap, missingVars);
  const secrets = buildSecretBag(secretMap);
  if (missingVars.size > 0) {
    const sorted = [...missingVars].sort();
    return {
      ok: false,
      missingVars: sorted,
      authHint: `Missing environment variable(s): ${sorted.join(', ')}`.slice(0, 300),
      lastError: `Missing required credentials (${sorted.map(v => `\${${v}}`).join(', ')})`.slice(0, 500),
      secrets,
    };
  }

  const mergedEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(envSource)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    if (typeof v === 'string') mergedEnv[k] = v;
  }
  for (const [k, v] of Object.entries(resolvedExplicitEnv)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    mergedEnv[k] = v;
  }

  return {
    ok: true,
    resolved: {
      kind: 'stdio',
      command: entry.command,
      args: [...entry.args],
      env: mergedEnv,
      ...(entry.cwd ? { cwd: entry.cwd } : {}),
    },
    secrets,
    credentialDigest: computeCredentialDigest({
      kind: 'stdio',
      command: entry.command,
      args: entry.args,
      env: resolvedExplicitEnv,
    }),
  };
}

function mergeBags(
  secrets?: ConnectorSecretBag | readonly ConnectorSecretBag[],
): readonly SecretPattern[] {
  if (!secrets) return [];
  const bags = Array.isArray(secrets) ? secrets : [secrets];
  if (bags.length === 0) return [];
  if (bags.length === 1) return bags[0]!.entries;
  const map = new Map<string, string | undefined>();
  for (const bag of bags) {
    for (const entry of bag.entries) {
      if (!map.has(entry.value) || (!map.get(entry.value) && entry.label)) {
        map.set(entry.value, entry.label);
      }
    }
  }
  return buildSecretBag(map).entries;
}

/**
 * Two-pass connector text redaction:
 * 1. Exact resolved secret scrubbing (longest-first -> `[REDACTED:VAR]` or `[REDACTED]`)
 * 2. Tier A credential pattern scrubbing via `detectSecrets` (preserving Tier B contact info)
 */
export function scrubConnectorText(
  text: string,
  secrets?: ConnectorSecretBag | readonly ConnectorSecretBag[],
): string {
  if (!text) return text;
  let out = text;

  // Pass 1: exact resolved secrets (longest-first).
  for (const entry of mergeBags(secrets)) {
    if (!out.includes(entry.value)) continue;
    const replacement = entry.label ? `[REDACTED:${entry.label}]` : '[REDACTED]';
    out = out.replaceAll(entry.value, replacement);
  }

  // Pass 2: Tier A credential patterns (deliberately preserving Tier B contact info).
  const markerRanges: Array<{ start: number; end: number }> = [];
  REDACTED_MARKER_GLOBAL_RE.lastIndex = 0;
  for (const match of out.matchAll(REDACTED_MARKER_GLOBAL_RE)) {
    const start = match.index ?? 0;
    markerRanges.push({ start, end: start + match[0].length });
  }

  const tierASpans = detectSecrets(out)
    .filter(span => span.tier === 'tier_a')
    .filter(span => {
      // Do not clobber values that Pass 1 already replaced with `[REDACTED]` / `[REDACTED:VAR]`.
      const coveredByMarker = markerRanges.some(m => {
        if (span.end <= m.start || span.start >= m.end) return false;
        const prefix = out.slice(span.start, m.start);
        const suffix = out.slice(m.end, span.end);
        return (
          (prefix.length === 0 || REDACTED_PREFIX_SEP_RE.test(prefix)) &&
          /^["'`]?$/.test(suffix)
        );
      });
      return !coveredByMarker;
    })
    .sort((a, b) => a.start - b.start || b.end - a.end);

  if (tierASpans.length === 0) return out;

  const merged: Array<{ start: number; end: number }> = [];
  for (const span of tierASpans) {
    const prev = merged.at(-1);
    if (prev && span.start <= prev.end) {
      if (span.end > prev.end) prev.end = span.end;
    } else {
      merged.push({ start: span.start, end: span.end });
    }
  }

  let redacted = '';
  let cursor = 0;
  for (const span of merged) {
    redacted += out.slice(cursor, span.start) + '[REDACTED]';
    cursor = span.end;
  }
  redacted += out.slice(cursor);
  return redacted;
}

export function scrubConnectorValue<T>(
  value: T,
  secrets?: ConnectorSecretBag | readonly ConnectorSecretBag[],
  options?: { readonly redactSecretKeys?: boolean },
): T {
  const redactKeys = Boolean(options?.redactSecretKeys);
  const walk = (current: unknown, seen: Set<unknown>, depth: number): unknown => {
    if (depth > 16) return '[truncated]';
    if (typeof current === 'string') return scrubConnectorText(current, secrets);
    if (current === null || current === undefined || typeof current !== 'object') return current;
    if (seen.has(current)) return '[circular]';
    seen.add(current);
    if (Array.isArray(current)) {
      return current.map(item => walk(item, seen, depth + 1));
    }
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(current as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      const scrubbedKey = scrubConnectorText(key, secrets);
      if (FORBIDDEN_KEYS.has(scrubbedKey)) continue;
      if (redactKeys && isSecretKey(key)) {
        if (typeof val === 'string') {
          const scrubbed = scrubConnectorText(val, secrets);
          out[scrubbedKey] = REDACTED_MARKER_RE.test(scrubbed) ? scrubbed : '[REDACTED]';
        } else {
          out[scrubbedKey] = '[REDACTED]';
        }
      } else {
        out[scrubbedKey] = walk(val, seen, depth + 1);
      }
    }
    return out;
  };
  return walk(value, new Set(), 0) as T;
}
