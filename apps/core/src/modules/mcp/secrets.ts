import { createHash } from 'node:crypto';
import { detectSecrets, isSecretKey } from '../../runtime/mind-secrets.js';
import { canonical } from '../../runtime/mind-store.js';
import type { ResolvedServerEntry, ServerEntry } from './types.js';

export const ENV_REF_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const MIN_ENCODED_SECRET_LENGTH = 8;
const AUTH_SCHEME_PAYLOAD_RE = /^(?:Bearer|Basic|Token)\s+(\S+)$/i;
const WHOLE_REDACTED_MARKER_RE =
  /^(?:(?:Bearer|Basic|Token)\s+)?\[REDACTED(?::[A-Za-z_][A-Za-z0-9_]*)?\]$/i;
const REDACTED_MARKER_GLOBAL_RE = /\[REDACTED(?::[A-Za-z_][A-Za-z0-9_]*)?\]/g;
const LABEL_PREFIX_SEP_RE = /(?:=>|->|=|:|：|\s)$/;
const URL_CREDENTIAL_START_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const URL_REDACTED_PASSWORD_RE =
  /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:\[REDACTED(?::[A-Za-z_][A-Za-z0-9_]*)?\]@[^\s]+$/i;
const OPENING_TO_CLOSING_QUOTE: Readonly<Record<string, string>> = {
  '"': '"',
  "'": "'",
  '`': '`',
  '「': '」',
  '『': '』',
};
const SINGLE_QUOTE_CHAR_RE = /^["'`」』]$/;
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
  if (raw.length === 0) return;
  const existing = map.get(raw);
  if (!map.has(raw) || (!existing && label)) {
    map.set(raw, label);
  }
  const authPayload = AUTH_SCHEME_PAYLOAD_RE.exec(raw.trim());
  if (authPayload?.[1] && authPayload[1].length > 0) {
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
  if (urlEncoded !== value && urlEncoded.length >= MIN_ENCODED_SECRET_LENGTH) {
    if (!map.has(urlEncoded) || (!map.get(urlEncoded) && label)) {
      map.set(urlEncoded, label);
    }
  }
  const b64 = Buffer.from(value, 'utf8').toString('base64');
  if (b64 !== value && b64.length >= MIN_ENCODED_SECRET_LENGTH) {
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
    let hadMissing = false;
    ENV_REF_RE.lastIndex = 0;
    const substituted = rawValue.replace(ENV_REF_RE, (_full, varName: string) => {
      varRefs.push(varName);
      const raw = Object.hasOwn(envSource, varName) ? envSource[varName] : undefined;
      const val = typeof raw === 'string' ? raw : undefined;
      if (val === undefined || val === '') {
        hadMissing = true;
        missingVars.add(varName);
        return '';
      }
      registerSecret(secretMap, val, varName);
      return val;
    });
    resolved[key] = substituted;
    if (!hadMissing && isSecretKey(key) && substituted.length > 0) {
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

function isSpanCoveredByMarker(
  out: string,
  span: { start: number; end: number },
  markerRanges: readonly { start: number; end: number }[],
): boolean {
  const spanText = out.slice(span.start, span.end);
  if (URL_CREDENTIAL_START_RE.test(spanText)) {
    return URL_REDACTED_PASSWORD_RE.test(spanText);
  }
  return markerRanges.some(m => {
    if (span.end <= m.start || span.start >= m.end) return false;
    if (m.start <= span.start && m.end >= span.end) return true;
    const prefix = out.slice(span.start, m.start);
    const suffix = m.end < span.end ? out.slice(m.end, span.end) : '';
    if (suffix.length > 1) return false;
    if (prefix.includes('://') || prefix.includes('@')) return false;

    if (suffix.length === 1) {
      const openQuote = prefix.at(-1);
      if (!openQuote || OPENING_TO_CLOSING_QUOTE[openQuote] !== suffix) return false;
      const beforeQuote = prefix.slice(0, -1);
      if (beforeQuote.length === 0 || !LABEL_PREFIX_SEP_RE.test(beforeQuote)) return false;
      if (detectSecrets(beforeQuote.trimEnd()).some(s => s.tier === 'tier_a')) return false;
      return true;
    }

    if (prefix.length === 0) return true;
    if (!LABEL_PREFIX_SEP_RE.test(prefix)) return false;
    if (detectSecrets(prefix.trimEnd()).some(s => s.tier === 'tier_a')) return false;
    return true;
  });
}

/** Pass 1 exact resolved secret scrubbing (longest-first -> `[REDACTED:VAR]` or `[REDACTED]`). */
export function scrubExactSecrets(
  text: string,
  secrets?: ConnectorSecretBag | readonly ConnectorSecretBag[],
): string {
  if (!text) return text;
  let out = text;
  for (const entry of mergeBags(secrets)) {
    if (!entry.value || !out.includes(entry.value)) continue;
    const replacement = entry.label ? `[REDACTED:${entry.label}]` : '[REDACTED]';
    out = out.replaceAll(entry.value, replacement);
  }
  return out;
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
  const out = scrubExactSecrets(text, secrets);

  // Pass 2: Tier A credential patterns (deliberately preserving Tier B contact info).
  const markerRanges: Array<{ start: number; end: number }> = [];
  REDACTED_MARKER_GLOBAL_RE.lastIndex = 0;
  for (const match of out.matchAll(REDACTED_MARKER_GLOBAL_RE)) {
    const start = match.index ?? 0;
    markerRanges.push({ start, end: start + match[0].length });
  }

  const uncoveredSpans = detectSecrets(out)
    .filter(span => span.tier === 'tier_a')
    .filter(span => !isSpanCoveredByMarker(out, span, markerRanges));

  if (uncoveredSpans.length === 0) return out;

  // Subtract existing redaction markers so overlapping Tier A spans never mangle markers
  // and never drop unredacted secret portions.
  const segments: Array<{ start: number; end: number }> = [];
  for (const span of uncoveredSpans) {
    let cur = span.start;
    for (const m of markerRanges) {
      if (m.end <= cur) continue;
      if (m.start >= span.end) break;
      if (m.start > cur) {
        const sub = out.slice(cur, m.start);
        if (!SINGLE_QUOTE_CHAR_RE.test(sub)) {
          segments.push({ start: cur, end: m.start });
        }
      }
      cur = Math.max(cur, m.end);
    }
    if (cur < span.end) {
      const sub = out.slice(cur, span.end);
      if (!SINGLE_QUOTE_CHAR_RE.test(sub)) {
        segments.push({ start: cur, end: span.end });
      }
    }
  }

  if (segments.length === 0) return out;

  segments.sort((a, b) => a.start - b.start || b.end - a.end);

  const merged: Array<{ start: number; end: number }> = [];
  for (const span of segments) {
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
    if (typeof current === 'number' || typeof current === 'bigint') {
      const asText = String(current);
      const scrubbed = scrubExactSecrets(asText, secrets);
      return scrubbed !== asText ? scrubbed : current;
    }
    if (current === null || current === undefined || typeof current !== 'object') return current;
    if (seen.has(current)) return '[circular]';
    seen.add(current);
    try {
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
            out[scrubbedKey] = WHOLE_REDACTED_MARKER_RE.test(scrubbed.trim()) ? scrubbed : '[REDACTED]';
          } else {
            out[scrubbedKey] = '[REDACTED]';
          }
        } else {
          out[scrubbedKey] = walk(val, seen, depth + 1);
        }
      }
      return out;
    } finally {
      seen.delete(current);
    }
  };
  return walk(value, new Set(), 0) as T;
}
