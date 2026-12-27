import {
  BLOCKED_PII_MESSAGE,
  BLOCKED_SECRET_MESSAGE,
  countSubstantiveRemainingTokens,
  detectSecrets,
  REDACTED_PII_MESSAGE,
  redactTierBSpans,
  type SecretCategory,
  type SecretSpan,
} from './mind-secrets.js';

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

/**
 * Scan raw text fields for secrets and PII.
 * Blocks Tier A secrets and pure-PII Tier B strings; redacts mixed Tier B strings when caller permits.
 */
export function scanRawTextForSecrets(
  fields: readonly (string | undefined)[],
):
  | { blocked: true; categories: SecretCategory[]; message: string }
  | { blocked: false; hasTierB: boolean; categories: SecretCategory[] } {
  const categories = new Set<SecretCategory>();
  let hasTierA = false;
  let hasTierB = false;
  for (const field of fields) {
    if (!field) continue;
    for (const s of detectSecrets(field)) {
      categories.add(s.category);
      if (s.tier === 'tier_a') hasTierA = true;
      else hasTierB = true;
    }
  }
  if (hasTierA) {
    return { blocked: true, categories: [...categories].sort(), message: BLOCKED_SECRET_MESSAGE };
  }
  if (hasTierB) {
    const joined = fields.filter(Boolean).join(' ');
    const spans = detectSecrets(joined);
    const scrubbed = redactTierBSpans(joined, spans);
    if (countSubstantiveRemainingTokens(scrubbed) < 4) {
      return { blocked: true, categories: [...categories].sort(), message: BLOCKED_PII_MESSAGE };
    }
  }
  return { blocked: false, hasTierB, categories: [...categories].sort() };
}

/**
 * Shared guard for introspection scenes, stances, concerns, and waking presence prose.
 * Blocks Tier A everywhere, blocks Tier B in strict fields (triggers/scope/identifiers), and redacts mixed
 * Tier B in prose fields (blocking when remaining substantive content is < 4 tokens).
 */
export function guardMemoryTextFields<T extends Record<string, string | undefined>>(input: {
  prose: T;
  strict?: readonly (string | null | undefined)[] | undefined;
  evidenceQuotes?: readonly string[] | undefined;
}):
  | { blocked: true; categories: SecretCategory[]; message: string }
  | {
      blocked: false;
      redacted: boolean;
      categories: SecretCategory[];
      prose: T;
      evidenceQuotes: string[];
      message?: string | undefined;
    } {
  const categories = new Set<SecretCategory>();
  let hasTierA = false;
  let strictHasTierB = false;
  let proseHasTierB = false;
  let evidenceHasTierB = false;

  const inspect = (value: string | null | undefined): SecretSpan[] => {
    if (!value) return [];
    const spans = detectSecrets(value);
    for (const s of spans) {
      categories.add(s.category);
      if (s.tier === 'tier_a') hasTierA = true;
    }
    return spans;
  };

  for (const value of input.strict ?? []) {
    const spans = inspect(value);
    if (spans.some(s => s.tier === 'tier_b')) strictHasTierB = true;
  }

  const proseEntries = Object.entries(input.prose) as [keyof T, string | undefined][];
  const proseSpans = new Map<keyof T, SecretSpan[]>();
  for (const [k, v] of proseEntries) {
    const spans = inspect(v);
    proseSpans.set(k, spans);
    if (spans.some(s => s.tier === 'tier_b')) proseHasTierB = true;
  }

  const evQuotes = input.evidenceQuotes ?? [];
  const evSpans = evQuotes.map(q => {
    const spans = inspect(q);
    if (spans.some(s => s.tier === 'tier_b')) evidenceHasTierB = true;
    return spans;
  });

  if (hasTierA) {
    return { blocked: true, categories: [...categories].sort(), message: BLOCKED_SECRET_MESSAGE };
  }
  if (strictHasTierB) {
    return { blocked: true, categories: [...categories].sort(), message: BLOCKED_PII_MESSAGE };
  }
  if (!proseHasTierB && !evidenceHasTierB) {
    return {
      blocked: false,
      redacted: false,
      categories: [],
      prose: input.prose,
      evidenceQuotes: [...evQuotes],
    };
  }

  const scrubbedProse = { ...input.prose };
  for (const [k, v] of proseEntries) {
    const spans = proseSpans.get(k) ?? [];
    if (v !== undefined && spans.length > 0) {
      scrubbedProse[k] = redactTierBSpans(v, spans) as T[keyof T];
    }
  }
  const scrubbedEvidence = evQuotes.map((q, i) =>
    evSpans[i]!.length > 0 ? redactTierBSpans(q, evSpans[i]!) : q,
  );

  if (proseHasTierB) {
    const joinedProse = Object.values(scrubbedProse)
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .join(' ');
    if (countSubstantiveRemainingTokens(joinedProse) < 4) {
      return { blocked: true, categories: [...categories].sort(), message: BLOCKED_PII_MESSAGE };
    }
  }

  return {
    blocked: false,
    redacted: true,
    categories: [...categories].sort(),
    prose: scrubbedProse,
    evidenceQuotes: scrubbedEvidence,
    message: REDACTED_PII_MESSAGE,
  };
}
