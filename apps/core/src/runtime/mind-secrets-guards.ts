import {
  BLOCKED_PII_MESSAGE,
  BLOCKED_SECRET_MESSAGE,
  countSubstantiveRemainingTokens,
  detectSecrets,
  REDACTED_PII_MESSAGE,
  redactTierBSpans,
  SAVED_ELSEWHERE,
  type SecretCategory,
  type SecretSpan,
} from './mind-secrets.js';

/**
 * Guard complete standing-order inputs before persistence or projection into typed memory.
 * Rejects secrets/PII in `id`, rejects Tier A anywhere, and redacts mixed Tier B across all fields.
 */
export function flattenStandingOrderClause(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/([.!?]+)\s+(?=\S)/g, '; ')
    .replace(/([。！？]+)\s*(?=\S)/gu, '；')
    .replace(/[.!?。！？]+$/gu, '')
    .trim();
}

export function renderStandingOrderUnbounded(o: {
  title: string;
  scope?: string | undefined;
  instructions: string;
  boundaries?: string | undefined;
}): {
  title: string;
  scope: string;
  instructions: string;
  boundaries: string;
  full: string;
  pair: string;
} {
  const title = flattenStandingOrderClause(o.title) || 'Standing order';
  const scope = o.scope ? flattenStandingOrderClause(o.scope) : '';
  const instructions = flattenStandingOrderClause(o.instructions);
  const boundaries = o.boundaries ? flattenStandingOrderClause(o.boundaries) : '';
  const scopePart = scope ? ` [${scope}]` : '';
  const boundaryPart = boundaries ? ` (Boundaries: ${boundaries})` : '';
  const full = `${title}${scopePart}: ${instructions}${boundaryPart}.`.trim();
  const pair = `${title}: ${instructions}.`.trim();
  return { title, scope, instructions, boundaries, full, pair };
}

/**
 * Render a standing order into a single-sentence behavior fact matching ADR-0034 §8.2.
 * Preserves the complete `(Boundaries: ...)` operational constraints without truncation (#10, #18).
 */
export function renderStandingOrderBounded(
  o: {
    title: string;
    scope?: string | undefined;
    instructions: string;
    boundaries?: string | undefined;
  },
  maxFactChars = 1_000,
): string {
  const { title, scope, instructions, boundaries, full } = renderStandingOrderUnbounded(o);
  if (full.length <= maxFactChars) {
    return full;
  }

  const scopePart = scope ? ` [${scope}]` : '';
  const prefix = `${title}${scopePart}: `;
  const boundaryPart = boundaries ? ` (Boundaries: ${boundaries})` : '';

  const maxPrefixChars = Math.min(prefix.length, 160);
  const effectivePrefix =
    prefix.length > maxPrefixChars
      ? `${prefix.slice(0, Math.max(12, maxPrefixChars - 5)).trimEnd()}...: `
      : prefix;

  // Never discard operational boundaries; truncate long instructions instead while keeping at least 80 chars.
  const minInstructionBudget = Math.min(instructions.length, 80);
  const instrBudget = Math.max(minInstructionBudget, maxFactChars - effectivePrefix.length - boundaryPart.length - 1);
  const boundedInstr =
    instructions.length > instrBudget
      ? `${instructions.slice(0, Math.max(1, instrBudget - 3)).trimEnd()}...`
      : instructions;
  return `${effectivePrefix}${boundedInstr}${boundaryPart}.`;
}

/**
 * Scrub ALL detected secret/PII spans (both Tier A and Tier B) from a string for safe journal before-images (#2).
 */
export function redactAllSecretSpans(text: string): string {
  const spans = detectSecrets(text);
  if (!spans.length) return text;
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: { start: number; end: number }[] = [];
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
  for (const span of merged) {
    out += text.slice(cursor, span.start) + SAVED_ELSEWHERE;
    cursor = span.end;
  }
  out += text.slice(cursor);
  return out;
}

/**
 * Sanitize all string columns of a serialized row image so previously stored secrets/PII are never
 * re-journaled into changesets (#2). Returns the original value if no secrets/PII are present.
 */
export function sanitizeRowSecrets<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }
  const obj = value as Record<string, unknown>;
  let changed = false;
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && v.length > 0) {
      const scrubbed = redactAllSecretSpans(v);
      if (scrubbed !== v) changed = true;
      copy[k] = scrubbed;
    } else {
      copy[k] = v;
    }
  }
  return changed ? (copy as T) : value;
}

export function guardStandingOrderFields<
  T extends {
    id?: string | undefined;
    title: string;
    scope?: string | undefined;
    instructions: string;
    boundaries?: string | undefined;
  },
>(
  input: T,
):
  | { blocked: true; categories: SecretCategory[]; message: string }
  | { blocked: false; redacted: boolean; categories: SecretCategory[]; order: T; message?: string | undefined } {
  const categories = new Set<SecretCategory>();
  const inspect = (v: string | undefined): SecretSpan[] => {
    if (!v) return [];
    const spans = detectSecrets(v);
    for (const s of spans) categories.add(s.category);
    return spans;
  };

  const idSpans = inspect(input.id);
  const titleSpans = inspect(input.title);
  const scopeSpans = inspect(input.scope);
  const instrSpans = inspect(input.instructions);
  const boundSpans = inspect(input.boundaries);

  const assemblePreview = (o: {
    title: string;
    scope?: string | undefined;
    instructions: string;
    boundaries?: string | undefined;
  }): string[] => {
    const scopePart = o.scope ? ` [${o.scope}]` : '';
    const boundaryPart = o.boundaries ? ` (Boundaries: ${o.boundaries})` : '';
    const rawFull = `${o.title}${scopePart}: ${o.instructions}${boundaryPart}`
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const rawPair = `${o.title}: ${o.instructions}`
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const rendered = renderStandingOrderUnbounded(o);
    const bounded = renderStandingOrderBounded(o);
    return [...new Set([rawFull, rawPair, rendered.full, rendered.pair, bounded])];
  };

  const rawAssembledSpans = assemblePreview(input).flatMap(s => inspect(s));
  const all = [...idSpans, ...titleSpans, ...scopeSpans, ...instrSpans, ...boundSpans, ...rawAssembledSpans];
  if (all.some(s => s.tier === 'tier_a')) {
    return { blocked: true, categories: [...categories].sort(), message: BLOCKED_SECRET_MESSAGE };
  }
  if (idSpans.some(s => s.tier === 'tier_b')) {
    return { blocked: true, categories: [...categories].sort(), message: BLOCKED_PII_MESSAGE };
  }
  const hasTierB = all.some(s => s.tier === 'tier_b');
  if (!hasTierB) {
    return { blocked: false, redacted: false, categories: [], order: input };
  }

  const scrubbedTitle = titleSpans.length ? redactTierBSpans(input.title, titleSpans) : input.title;
  const scrubbedScope =
    input.scope !== undefined ? (scopeSpans.length ? redactTierBSpans(input.scope, scopeSpans) : input.scope) : undefined;
  const scrubbedInstr = instrSpans.length ? redactTierBSpans(input.instructions, instrSpans) : input.instructions;
  const scrubbedBound =
    input.boundaries !== undefined
      ? boundSpans.length
        ? redactTierBSpans(input.boundaries, boundSpans)
        : input.boundaries
      : undefined;

  // Re-scan assembled sentence after per-field scrubbing to catch cross-field credentials/PII split across title/instructions/boundaries.
  const scrubbedAssembledSpans = assemblePreview({
    title: scrubbedTitle,
    scope: scrubbedScope,
    instructions: scrubbedInstr,
    boundaries: scrubbedBound,
  }).flatMap(s => inspect(s));
  if (scrubbedAssembledSpans.some(s => s.tier === 'tier_a')) {
    return { blocked: true, categories: [...categories].sort(), message: BLOCKED_SECRET_MESSAGE };
  }
  if (scrubbedAssembledSpans.some(s => s.tier === 'tier_b')) {
    return { blocked: true, categories: [...categories].sort(), message: BLOCKED_PII_MESSAGE };
  }

  const joinedBody = [scrubbedTitle, scrubbedInstr, scrubbedBound].filter(Boolean).join(' ');
  if (countSubstantiveRemainingTokens(joinedBody) < 4) {
    return { blocked: true, categories: [...categories].sort(), message: BLOCKED_PII_MESSAGE };
  }

  return {
    blocked: false,
    redacted: true,
    categories: [...categories].sort(),
    order: {
      ...input,
      title: scrubbedTitle,
      ...(scrubbedScope !== undefined ? { scope: scrubbedScope } : {}),
      instructions: scrubbedInstr,
      ...(scrubbedBound !== undefined ? { boundaries: scrubbedBound } : {}),
    },
    message: REDACTED_PII_MESSAGE,
  };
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
  'legacyNodeId',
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
