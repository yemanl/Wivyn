import { detectSecrets } from './mind-secrets.js';

/**
 * Scrub ALL detected secret/PII spans (both Tier A and Tier B) from a string for safe journal before-images.
 */
export function redactAllSecretSpans(text: string): string {
  const spans = detectSecrets(text);
  if (spans.length === 0) return text;
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Array<{ start: number; end: number }> = [];
  for (const s of sorted) {
    const prev = merged.at(-1);
    if (prev && s.start <= prev.end) {
      prev.end = Math.max(prev.end, s.end);
    } else {
      merged.push({ start: s.start, end: s.end });
    }
  }
  let out = '';
  let cursor = 0;
  for (const m of merged) {
    out += text.slice(cursor, m.start) + 'saved elsewhere';
    cursor = m.end;
  }
  out += text.slice(cursor);
  return out;
}

export function hasRowSecrets(value: unknown): boolean {
  if (typeof value === 'string') return detectSecrets(value).length > 0;
  if (Array.isArray(value)) return value.some(hasRowSecrets);
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some(hasRowSecrets);
  }
  return false;
}

export function sanitizeRowSecrets<T>(value: T): T {
  if (typeof value === 'string') {
    const spans = detectSecrets(value);
    if (spans.length === 0) return value;
    return redactAllSecretSpans(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    let changed = false;
    const mapped = value.map(item => {
      const next = sanitizeRowSecrets(item);
      if (next !== item) changed = true;
      return next;
    });
    return (changed ? mapped : value) as unknown as T;
  }
  if (value && typeof value === 'object') {
    let changed = false;
    const copy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const next = sanitizeRowSecrets(v);
      if (next !== v) changed = true;
      copy[k] = next;
    }
    return (changed ? copy : value) as unknown as T;
  }
  return value;
}

const SAFE_REJECTION_KEYS = new Set([
  'id',
  'requestId',
  'target',
  'op',
  'kind',
  'type',
  'recordPath',
  'factId',
  'outcome',
  'status',
]);

/**
 * Strip raw model prose / secrets from rejected proposals before writing into `changesets.rejected`.
 * Retains only safe, secret-free structural metadata needed for diagnostics.
 */
export function safeRejectionDiagnostic(value: unknown): string | null {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!SAFE_REJECTION_KEYS.has(k)) continue;
    if (typeof v === 'string') {
      if (v.length <= 200 && detectSecrets(v).length === 0) out[k] = v;
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v;
    }
  }
  return Object.keys(out).length > 0 ? JSON.stringify(out) : null;
}
