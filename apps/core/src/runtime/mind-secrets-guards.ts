import {
  BLOCKED_PII_MESSAGE,
  BLOCKED_SECRET_MESSAGE,
  detectRecordPathSecrets,
  SAVED_ELSEWHERE,
  detectSecrets,
  detectSecretsWithCanonical,
  hasResidualAddressSuffix,
  REDACTED_PII_MESSAGE,
  redactTierBSpans,
  redactWithCanonical,
  type SecretCategory,
  type SecretSpan,
} from './mind-secrets.js';

/**
 * Scrub ALL detected secret/PII spans (both Tier A and Tier B) from a string for safe journal before-images.
 */
export function redactAllSecretSpans(text: string): string {
  const spans = detectSecrets(text);
  if (spans.some(span => span.tier === 'tier_a' || span.ambiguous)) return SAVED_ELSEWHERE;
  if (spans.length === 0) return detectSecretsWithCanonical(text).allSpans.length ? 'saved elsewhere' : text;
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
  return detectSecretsWithCanonical(out).allSpans.length ? 'saved elsewhere' : out;
}

const PATH_LIKE_ROW_KEYS = new Set([
  'path', 'record_path', 'recordPath', 'slug', 'name', 'aliases', 'group', 'id',
  'conversation_id', 'request_id', 'conversationId', 'requestId', 'fact_id', 'superseded_by',
]);

export function hasRowSecrets(value: unknown, key?: string): boolean {
  if (typeof value === 'string') {
    // Decode embedded JSON before scanning. Numeric measurements and composite
    // timestamp keys are structured data, not strings of card or phone digits.
    if (/^\s*[[{]/.test(value)) {
      try {
        const decoded: unknown = JSON.parse(value);
        if (hasRowSecrets(decoded, key)) return true;
        if (key === 'id' || key === 'basis') return false;
      } catch {
        // Non-JSON prose still goes through the normal scanner.
      }
    }
    return hasResidualAddressSuffix(value) || (key && PATH_LIKE_ROW_KEYS.has(key)
      ? detectRecordPathSecrets(value).length > 0
      : detectSecretsWithCanonical(value).allSpans.length > 0);
  }
  if (Array.isArray(value)) return value.some(item => hasRowSecrets(item, key));
  if (value && typeof value === 'object') {
    const identity = 'field' in value && (value.field === 'name' || value.field === 'alias');
    return Object.entries(value as Record<string, unknown>).some(([k, v]) =>
      hasRowSecrets(k) || hasRowSecrets(v, k === 'value' && identity ? 'name' : k) ||
      ((typeof v === 'string' || typeof v === 'number') &&
        /(?:password|passwd|pwd|passphrase|token|secret|key|pin|code)$/i.test(k) &&
        hasRowSecrets(JSON.stringify({ [k]: v }).slice(1, -1))),
    );
  }
  return false;
}

export function sanitizeRowSecrets<T>(value: T): T {
  if (typeof value === 'string') {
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
      const safe =
        v.length <= 200 &&
        detectSecretsWithCanonical(v).allSpans.length === 0 &&
        (k !== 'recordPath' || detectRecordPathSecrets(v).length === 0);
      if (safe) out[k] = v;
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
    for (const s of detectSecretsWithCanonical(field).allSpans) {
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

  const inspect = (value: string | null | undefined) => {
    if (!value) {
      return { rawSpans: [] as SecretSpan[], canonicalText: '', canonicalSpans: [] as SecretSpan[], allSpans: [] as SecretSpan[] };
    }
    const res = detectSecretsWithCanonical(value);
    for (const s of res.allSpans) {
      categories.add(s.category);
      if (s.tier === 'tier_a') hasTierA = true;
    }
    return res;
  };

  for (const value of input.strict ?? []) {
    const res = inspect(value);
    if (res.allSpans.some(s => s.tier === 'tier_b')) strictHasTierB = true;
  }

  const proseEntries = Object.entries(input.prose) as [keyof T, string | undefined][];
  const proseSpans = new Map<keyof T, ReturnType<typeof inspect>>();
  for (const [k, v] of proseEntries) {
    const res = inspect(v);
    proseSpans.set(k, res);
    if (res.allSpans.some(s => s.tier === 'tier_b')) proseHasTierB = true;
  }

  const evQuotes = input.evidenceQuotes ?? [];
  const evSpans = evQuotes.map(q => {
    const res = inspect(q);
    if (res.allSpans.some(s => s.tier === 'tier_b')) evidenceHasTierB = true;
    return res;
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

  const redactRes = redactWithCanonical;
  const scrubbedProse = { ...input.prose };
  for (const [k, v] of proseEntries) {
    const res = proseSpans.get(k);
    if (v !== undefined && res && res.allSpans.length > 0) {
      scrubbedProse[k] = redactRes(v, res) as T[keyof T];
    }
  }
  const scrubbedEvidence = evQuotes.map((q, i) =>
    evSpans[i]!.allSpans.length > 0 ? redactRes(q, evSpans[i]!) : q,
  );

  if ([...proseSpans.values(), ...evSpans].some(scan => scan.allSpans.some(span => span.ambiguous))) {
    return { blocked: true, categories: [...categories].sort(), message: BLOCKED_PII_MESSAGE };
  }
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

const CONTACT_BOILERPLATE = new Set([
  'owner',
  'owners',
  'user',
  'users',
  'my',
  'his',
  'her',
  'their',
  'its',
  'phone',
  'number',
  'num',
  'mobile',
  'cell',
  'tel',
  'telephone',
  'email',
  'mail',
  'address',
  'street',
  'home',
  'office',
  'contact',
  'info',
  'information',
  'details',
  'detail',
  'is',
  'are',
  'was',
  'were',
  'at',
  'on',
  'the',
  'a',
  'an',
  'of',
  'to',
  'for',
  'in',
  'by',
  'with',
  'can',
  'be',
  'reached',
  'lives',
  'live',
  'living',
  'saved',
  'elsewhere',
  '电话',
  '手机',
  '手机号',
  '邮箱',
  '邮件',
  '地址',
  '住址',
  '家庭住址',
  '联系方式',
  '联系',
  '号码',
  '主人',
  '的',
  '是',
  '为',
  '在',
  '住',
  '住在',
  '位于',
]);

export function countSubstantiveRemainingTokens(scrubbedFact: string): number {
  const withoutPlaceholder = scrubbedFact
    .normalize('NFKC')
    .toLocaleLowerCase('en')
    .replaceAll(SAVED_ELSEWHERE, ' ')
    .replace(/['’]s\b/g, '');
  let count = 0;
  for (const match of withoutPlaceholder.matchAll(/[a-z0-9_]+/g)) {
    if (!CONTACT_BOILERPLATE.has(match[0])) count++;
  }
  let cjkText = withoutPlaceholder;
  for (const word of [
    '家庭住址',
    '联系方式',
    '手机号',
    '电话',
    '手机',
    '邮箱',
    '邮件',
    '地址',
    '住址',
    '联系',
    '号码',
    '主人',
    '住在',
    '位于',
    '的',
    '是',
    '为',
    '在',
    '住',
  ]) {
    cjkText = cjkText.replaceAll(word, ' ');
  }
  const cjkChars = cjkText.match(/[\u3400-\u9fff]/gu) ?? [];
  count += Math.ceil(cjkChars.length / 2);
  return count;
}

export type TypedSecretScanResult =
  | { verdict: 'allow' }
  | {
      verdict: 'block';
      categories: SecretCategory[];
      message: string;
    }
  | {
      verdict: 'redact';
      categories: SecretCategory[];
      fact: string;
      quote?: string | undefined;
      goal?: string | undefined;
      message: string;
    };

/**
 * Inspect every persisted field of a typed memory write (including scope and extra quotes) before
 * constructing any journal Op or Rejection. Never returns raw secret substrings.
 */
export function scanTypedWriteSecrets(input: {
  fact: string;
  scope?: string | null | undefined;
  extraQuotes?: readonly string[] | undefined;
  meta?: {
    path?: string | undefined;
    name?: string | undefined;
    aliases?: readonly string[] | undefined;
    goal?: string | undefined;
    quote?: string | undefined;
    scope?: string | undefined;
  } | undefined;
}): TypedSecretScanResult {
  const categories = new Set<SecretCategory>();
  const meta = input.meta;

  const checkProseField = (value: string | null | undefined) => {
    if (!value) {
      return { rawSpans: [] as SecretSpan[], canonicalText: '', canonicalSpans: [] as SecretSpan[], allSpans: [] as SecretSpan[] };
    }
    const res = detectSecretsWithCanonical(value);
    for (const s of res.allSpans) categories.add(s.category);
    return res;
  };
  const checkStrictField = (value: string | null | undefined, isPathOrIdentity = false): SecretSpan[] => {
    if (!value) return [];
    const spans = isPathOrIdentity ? detectRecordPathSecrets(value) : detectSecretsWithCanonical(value).allSpans;
    for (const s of spans) categories.add(s.category);
    return spans;
  };

  const factScan = checkProseField(input.fact);
  const pathSpans = checkStrictField(meta?.path, true);
  const nameSpans = checkStrictField(meta?.name, true);
  const goalScan = checkProseField(meta?.goal);
  const quoteScan = checkProseField(meta?.quote);
  const metaScopeSpans = checkStrictField(meta?.scope);
  const inheritedScopeSpans = checkStrictField(input.scope);
  const aliasSpans = (meta?.aliases ?? []).flatMap(alias => checkStrictField(alias, true));
  const extraQuoteSpans = (input.extraQuotes ?? []).flatMap(q => checkProseField(q).allSpans);

  const allSpans = [
    ...factScan.allSpans,
    ...pathSpans,
    ...nameSpans,
    ...goalScan.allSpans,
    ...quoteScan.allSpans,
    ...metaScopeSpans,
    ...inheritedScopeSpans,
    ...aliasSpans,
    ...extraQuoteSpans,
  ];
  if (allSpans.some(s => s.tier === 'tier_a')) {
    return {
      verdict: 'block',
      categories: [...categories].sort(),
      message: BLOCKED_SECRET_MESSAGE,
    };
  }

  // Tier B in structured identifiers (path, name, aliases, scope) is unconditionally rejected.
  if (
    pathSpans.some(s => s.tier === 'tier_b') ||
    nameSpans.some(s => s.tier === 'tier_b') ||
    aliasSpans.some(s => s.tier === 'tier_b') ||
    metaScopeSpans.some(s => s.tier === 'tier_b') ||
    inheritedScopeSpans.some(s => s.tier === 'tier_b')
  ) {
    return {
      verdict: 'block',
      categories: [...categories].sort(),
      message: BLOCKED_PII_MESSAGE,
    };
  }

  const hasTierB =
    factScan.allSpans.some(s => s.tier === 'tier_b') ||
    goalScan.allSpans.some(s => s.tier === 'tier_b') ||
    quoteScan.allSpans.some(s => s.tier === 'tier_b') ||
    extraQuoteSpans.some(s => s.tier === 'tier_b');
  if (!hasTierB) {
    return { verdict: 'allow' };
  }

  const scrubbedFact = factScan.allSpans.length ? redactWithCanonical(input.fact, factScan) : input.fact;
  const scrubbedQuote =
    meta?.quote !== undefined
      ? quoteScan.allSpans.length
        ? redactWithCanonical(meta.quote, quoteScan)
        : meta.quote
      : undefined;
  const scrubbedGoal =
    meta?.goal !== undefined
      ? goalScan.allSpans.length
        ? redactWithCanonical(meta.goal, goalScan)
        : meta.goal
      : undefined;

  if (allSpans.some(span => span.ambiguous)) {
    return {
      verdict: 'block',
      categories: [...categories].sort(),
      message: BLOCKED_PII_MESSAGE,
    };
  }
  if (factScan.allSpans.length && countSubstantiveRemainingTokens(scrubbedFact) < 4) {
    return {
      verdict: 'block',
      categories: [...categories].sort(),
      message: BLOCKED_PII_MESSAGE,
    };
  }
  if (goalScan.allSpans.length && scrubbedGoal !== undefined && countSubstantiveRemainingTokens(scrubbedGoal) < 4) {
    return {
      verdict: 'block',
      categories: [...categories].sort(),
      message: BLOCKED_PII_MESSAGE,
    };
  }

  return {
    verdict: 'redact',
    categories: [...categories].sort(),
    fact: scrubbedFact,
    ...(scrubbedQuote !== undefined ? { quote: scrubbedQuote } : {}),
    ...(scrubbedGoal !== undefined ? { goal: scrubbedGoal } : {}),
    message: REDACTED_PII_MESSAGE,
  };
}

/**
 * Guard forget reason metadata before persistence.
 */
export function scanTypedForgetReason(
  reason: string | undefined,
):
  | { verdict: 'allow'; reason: string | undefined }
  | { verdict: 'redact'; reason: string; categories: SecretCategory[]; message: string }
  | { verdict: 'block'; categories: SecretCategory[]; message: string } {
  if (!reason) return { verdict: 'allow', reason };
  const scanned = detectSecretsWithCanonical(reason);
  if (!scanned.allSpans.length) return { verdict: 'allow', reason };
  const categories = [...new Set(scanned.allSpans.map(s => s.category))].sort();
  if (scanned.allSpans.some(s => s.tier === 'tier_a')) {
    return { verdict: 'block', categories, message: BLOCKED_SECRET_MESSAGE };
  }
  const scrubbed = redactWithCanonical(reason, scanned);
  if (scanned.allSpans.some(span => span.ambiguous) || countSubstantiveRemainingTokens(scrubbed) < 4) {
    return { verdict: 'block', categories, message: BLOCKED_PII_MESSAGE };
  }
  return { verdict: 'redact', reason: scrubbed, categories, message: REDACTED_PII_MESSAGE };
}
