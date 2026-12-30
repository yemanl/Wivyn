import { createHash } from 'node:crypto';
import { detectSecrets, isSecretKey, normalizeForSecretScan } from '../../runtime/mind-secrets.js';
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
const URL_CREDENTIAL_PARTS_RE = /^([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)([^/\s@]+)(@[^\s]+)$/i;
const OPENING_TO_CLOSING_QUOTE: Readonly<Record<string, string>> = {
  '"': '"',
  "'": "'",
  '`': '`',
  '「': '」',
  '『': '』',
};
const SINGLE_QUOTE_CHAR_RE = /^["'`」』]$/;
const WORD_CHAR_RE = /[A-Za-z0-9]/;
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

function addSecretEntry(
  map: Map<string, string | undefined>,
  value: string,
  label?: string,
): void {
  if (value.length === 0) return;
  const existing = map.get(value);
  if (!map.has(value) || (!existing && label)) {
    map.set(value, label);
  }
}

function addJsonEscapedVariant(
  map: Map<string, string | undefined>,
  value: string,
  label?: string,
): void {
  const escaped = JSON.stringify(value).slice(1, -1);
  if (escaped !== value && escaped.length > 0) {
    addSecretEntry(map, escaped, label);
  }
}

function registerSecret(
  map: Map<string, string | undefined>,
  raw: string,
  label?: string,
): void {
  if (raw.length === 0) return;
  addSecretEntry(map, raw, label);
  addJsonEscapedVariant(map, raw, label);
  const authPayload = AUTH_SCHEME_PAYLOAD_RE.exec(raw.trim());
  if (authPayload?.[1] && authPayload[1].length > 0) {
    const inner = authPayload[1];
    addSecretEntry(map, inner, label);
    addJsonEscapedVariant(map, inner, label);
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
    addSecretEntry(map, urlEncoded, label);
  }
  const b64 = Buffer.from(value, 'utf8').toString('base64');
  if (b64 !== value && b64.length >= MIN_ENCODED_SECRET_LENGTH) {
    addSecretEntry(map, b64, label);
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

export type TextRange = {
  readonly start: number;
  readonly end: number;
};

type ReplacementSpan = {
  start: number;
  end: number;
  replacement: string;
  labeled: boolean;
};

function findExistingMarkerRanges(text: string): TextRange[] {
  const ranges: TextRange[] = [];
  REDACTED_MARKER_GLOBAL_RE.lastIndex = 0;
  for (const match of text.matchAll(REDACTED_MARKER_GLOBAL_RE)) {
    const start = match.index ?? 0;
    ranges.push({ start, end: start + match[0].length });
  }
  return ranges;
}

function mergeRanges(ranges: readonly TextRange[]): TextRange[] {
  if (ranges.length <= 1) return [...ranges];
  const sorted = [...ranges].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Array<{ start: number; end: number }> = [];
  for (const r of sorted) {
    const prev = merged.at(-1);
    if (prev && r.start <= prev.end) {
      if (r.end > prev.end) prev.end = r.end;
    } else {
      merged.push({ start: r.start, end: r.end });
    }
  }
  return merged;
}

// Disjoint merged ranges have monotonically increasing ends.
function firstEndingAfter(ranges: readonly TextRange[], offset: number): number {
  let lo = 0;
  let hi = ranges.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (ranges[mid]!.end <= offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function containsRange(ranges: readonly TextRange[], start: number, end: number): boolean {
  const range = ranges[firstEndingAfter(ranges, start)];
  return !!range && range.start <= start && range.end >= end;
}

function findExactSecretSpans(
  text: string,
  entries: readonly SecretPattern[],
  trustedMarkers: readonly TextRange[],
): ReplacementSpan[] {
  if (!text || entries.length === 0) return [];
  const raw: ReplacementSpan[] = [];
  for (const entry of entries) {
    if (!entry.value) continue;
    const replacement = entry.label ? `[REDACTED:${entry.label}]` : '[REDACTED]';
    const labeled = Boolean(entry.label);
    let from = 0;
    while (from <= text.length - entry.value.length) {
      const pos = text.indexOf(entry.value, from);
      if (pos === -1) break;
      const end = pos + entry.value.length;
      // Only a previously scrubbed block can supply protected offsets. A match
      // crossing either edge must still redact the entire credential.
      if (!containsRange(trustedMarkers, pos, end)) {
        raw.push({ start: pos, end, replacement, labeled });
      }
      from = pos + 1;
    }
  }
  if (raw.length <= 1) return raw;
  raw.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: ReplacementSpan[] = [];
  for (const cur of raw) {
    const prev = merged.at(-1);
    if (prev && cur.start < prev.end) {
      if (cur.end > prev.end) {
        prev.end = cur.end;
        if (prev.replacement !== cur.replacement) {
          prev.replacement = '[REDACTED]';
          prev.labeled = false;
        }
      }
      // If cur is strictly contained inside prev, keep prev (longer match wins).
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

function isSpanCoveredByRanges(
  text: string,
  span: TextRange,
  coveredRanges: readonly TextRange[],
): boolean {
  const spanText = text.slice(span.start, span.end);
  if (URL_CREDENTIAL_START_RE.test(spanText)) {
    const parts = URL_CREDENTIAL_PARTS_RE.exec(spanText);
    if (!parts) return false;
    const passStart = span.start + parts[1]!.length;
    const passEnd = passStart + parts[2]!.length;
    return containsRange(coveredRanges, passStart, passEnd);
  }
  // Coverage permits at most one trailing quote, so only ranges reaching
  // the final two characters can qualify.
  for (let i = firstEndingAfter(coveredRanges, span.end - 2); i < coveredRanges.length; i++) {
    const m = coveredRanges[i]!;
    if (span.end <= m.start) break;
    if (span.start >= m.end) continue;
    if (m.start <= span.start && m.end >= span.end) return true;
    const prefix = text.slice(span.start, m.start);
    const suffix = m.end < span.end ? text.slice(m.end, span.end) : '';
    if (suffix.length > 1) continue;
    if (prefix.includes('://') || prefix.includes('@')) continue;

    if (suffix.length === 1) {
      const openQuote = prefix.at(-1);
      if (!openQuote) continue;
      const normOpenQuote = normalizeForSecretScan(openQuote);
      const normSuffix = normalizeForSecretScan(suffix);
      if (OPENING_TO_CLOSING_QUOTE[normOpenQuote] !== normSuffix) continue;
      const beforeQuote = prefix.slice(0, -1);
      const normBeforeQuote = normalizeForSecretScan(beforeQuote);
      if (normBeforeQuote.length === 0 || !LABEL_PREFIX_SEP_RE.test(normBeforeQuote)) continue;
      const sepMatches = [...normBeforeQuote.matchAll(/(?:=>|->|=|:|：)/g)];
      const lastSep = sepMatches.at(-1);
      if (lastSep && lastSep.index !== undefined) {
        if (!/^\s*$/.test(normBeforeQuote.slice(lastSep.index + lastSep[0].length))) continue;
        const beforeLastSep = normBeforeQuote
          .slice(0, lastSep.index)
          .trimEnd()
          .replace(/(?<=[A-Za-z0-9_-])["'`]$/, '');
        if (/["'`「『]/.test(beforeLastSep)) continue;
      } else if (/["'`「『]/.test(normBeforeQuote)) {
        continue;
      }
      if (detectSecrets(beforeQuote.trimEnd()).some(s => s.tier === 'tier_a')) continue;
      return true;
    }

    if (prefix.length === 0) return true;
    if (!LABEL_PREFIX_SEP_RE.test(normalizeForSecretScan(prefix))) continue;
    if (detectSecrets(prefix.trimEnd()).some(s => s.tier === 'tier_a')) continue;
    return true;
  }
  return false;
}

function isCleanBoundary(text: string, start: number, end: number): boolean {
  const before = start > 0 ? text[start - 1]! : '';
  const after = end < text.length ? text[end]! : '';
  return (!before || !WORD_CHAR_RE.test(before)) && (!after || !WORD_CHAR_RE.test(after));
}

function applyReplacements(text: string, spans: readonly ReplacementSpan[]): string {
  if (spans.length === 0) return text;
  let out = '';
  let cursor = 0;
  for (const span of spans) {
    out += text.slice(cursor, span.start) + span.replacement;
    cursor = span.end;
  }
  out += text.slice(cursor);
  return out;
}

/** Single-pass exact resolved secret scrubbing (longest-first -> `[REDACTED:VAR]` or `[REDACTED]`). */
export function scrubExactSecrets(
  text: string,
  secrets?: ConnectorSecretBag | readonly ConnectorSecretBag[],
  protectedRanges?: readonly TextRange[],
): string {
  if (!text) return text;
  const entries = mergeBags(secrets);
  if (entries.length === 0) return text;
  const trustedMarkers = mergeRanges(protectedRanges ?? []);
  const exactSpans = findExactSecretSpans(text, entries, trustedMarkers);
  return applyReplacements(text, exactSpans);
}

/**
 * Single-pass span-based connector text redaction:
 * Computes both exact resolved-secret spans and Tier A credential spans against the ORIGINAL
 * unmutated content, merges overlapping spans without rewriting generated markers, and renders
 * replacements once (preserving Tier B contact info).
 */
export function scrubConnectorTextWithEdits(
  text: string,
  secrets?: ConnectorSecretBag | readonly ConnectorSecretBag[],
  protectedRanges?: readonly TextRange[],
  skipTierARanges?: readonly TextRange[],
): { readonly text: string; readonly edits: readonly { readonly start: number; readonly end: number; readonly replacement: string }[] } {
  if (!text) return { text, edits: [] };
  const entries = mergeBags(secrets);
  const trustedMarkers = mergeRanges(protectedRanges ?? []);
  const exactSpans = findExactSecretSpans(text, entries, trustedMarkers);
  const existingMarkers = mergeRanges([...findExistingMarkerRanges(text), ...(protectedRanges ?? [])]);
  const coveredRanges = mergeRanges([...exactSpans, ...existingMarkers]);
  const mergedSkipTierA = skipTierARanges && skipTierARanges.length > 0 ? mergeRanges(skipTierARanges) : [];

  const uncoveredTierA = mergeRanges(detectSecrets(text)
    .filter(span => span.tier === 'tier_a')
    .filter(span => !containsRange(mergedSkipTierA, span.start, span.end))
    .filter(span => !isSpanCoveredByRanges(text, span, coveredRanges)));

  if (uncoveredTierA.length === 0) {
    return { text: applyReplacements(text, exactSpans), edits: exactSpans };
  }

  // Keep labeled exact spans that sit on clean word boundaries intact (e.g. `?token=KNOWN`)
  // while merging mid-word / unlabeled exact overlaps (e.g. short secret `B` inside `Bearer ...`)
  // into the surrounding Tier A redaction span.
  const preserveRanges = mergeRanges([
    ...existingMarkers,
    ...exactSpans.filter(e => e.labeled && isCleanBoundary(text, e.start, e.end)),
  ]);

  const tierASegments: ReplacementSpan[] = [];
  let marker = 0;
  for (const span of uncoveredTierA) {
    let cur = span.start;
    while (marker < preserveRanges.length && preserveRanges[marker]!.end <= cur) marker++;
    for (; marker < preserveRanges.length; marker++) {
      const m = preserveRanges[marker]!;
      if (m.start >= span.end) break;
      if (m.start > cur) {
        const sub = text.slice(cur, m.start);
        if (!SINGLE_QUOTE_CHAR_RE.test(sub)) {
          tierASegments.push({ start: cur, end: m.start, replacement: '[REDACTED]', labeled: false });
        }
      }
      cur = Math.max(cur, m.end);
      if (cur >= span.end) break;
    }
    if (cur < span.end) {
      const sub = text.slice(cur, span.end);
      if (!SINGLE_QUOTE_CHAR_RE.test(sub)) {
        tierASegments.push({ start: cur, end: span.end, replacement: '[REDACTED]', labeled: false });
      }
    }
  }

  const combined: ReplacementSpan[] = [...exactSpans, ...tierASegments];
  if (combined.length === 0) return { text, edits: [] };

  combined.sort((a, b) => a.start - b.start || b.end - a.end);
  const finalSpans: ReplacementSpan[] = [];
  for (const span of combined) {
    const prev = finalSpans.at(-1);
    if (prev && span.start < prev.end) {
      if (span.end > prev.end) prev.end = span.end;
      prev.replacement = '[REDACTED]';
      prev.labeled = false;
    } else if (prev && span.start === prev.end && prev.replacement === '[REDACTED]' && span.replacement === '[REDACTED]') {
      prev.end = span.end;
    } else {
      finalSpans.push({ ...span });
    }
  }

  return { text: applyReplacements(text, finalSpans), edits: finalSpans };
}

export function scrubConnectorText(
  text: string,
  secrets?: ConnectorSecretBag | readonly ConnectorSecretBag[],
  protectedRanges?: readonly TextRange[],
): string {
  return scrubConnectorTextWithEdits(text, secrets, protectedRanges).text;
}

/**
 * Serializes a structured connector payload after applying object-level secret-key redaction,
 * returning both the JSON string and the exact ranges of generated `[REDACTED...]` markers so an
 * outer assembly-level pass never rewrites already-rendered markers.
 */
export function scrubConnectorJsonBlock(
  value: unknown,
  secrets?: ConnectorSecretBag | readonly ConnectorSecretBag[],
): { readonly text: string; readonly protectedRanges: readonly TextRange[] } {
  const scrubbed = scrubConnectorValue(value, secrets, { redactSecretKeys: true });
  const text = JSON.stringify(scrubbed);
  return { text, protectedRanges: findExistingMarkerRanges(text) };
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
      const scrubbed = scrubConnectorText(asText, secrets);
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
        if (redactKeys && (isSecretKey(key) || /^(?:cvv|cvc|card security code)$/i.test(key))) {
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
