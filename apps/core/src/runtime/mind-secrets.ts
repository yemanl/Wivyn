export type SecretTier = 'tier_a' | 'tier_b';
export type SecretCategory = 'password' | 'token' | 'payment_card' | 'email' | 'phone' | 'street_address';

export type SecretSpan = {
  tier: SecretTier;
  category: SecretCategory;
  start: number;
  end: number;
};

export const SAVED_ELSEWHERE = 'saved elsewhere';
export const BLOCKED_SECRET_MESSAGE =
  'Not stored in memory (saved elsewhere). Credentials, tokens, passwords, and payment cards must never be saved in memory.';
export const BLOCKED_PII_MESSAGE =
  'Not stored in memory (saved elsewhere). Addresses, phone numbers, and email addresses are not persisted in memory.';
export const REDACTED_PII_MESSAGE =
  'Stored with sensitive contact details replaced as "saved elsewhere".';

function luhnValid(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (n < 0 || n > 9) return false;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

function isHighEntropySecret(value: string): boolean {
  if (value.length < 16) return false;
  let classes = 0;
  if (/[a-z]/.test(value)) classes++;
  if (/[A-Z]/.test(value)) classes++;
  if (/\d/.test(value)) classes++;
  if (/[_\-+=/.,!@#$%^&*~:]/.test(value)) classes++;
  return classes >= 2;
}

const PASSWORD_PREDICATE_STOPWORDS = new Set([
  'required',
  'optional',
  'encrypted',
  'hashed',
  'stored',
  'saved',
  'managed',
  'rotated',
  'expired',
  'changed',
  'updated',
  'reset',
  'unknown',
  'missing',
  'strong',
  'weak',
  'invalid',
  'incorrect',
  'wrong',
  'valid',
  'correct',
  'not',
  'never',
  'always',
  'protected',
  'shared',
  'private',
  'secret',
  'configured',
  'enabled',
  'disabled',
  'set',
  'needed',
  'kept',
  'held',
  'in',
  'on',
  'at',
  'by',
  'for',
  'from',
  'very',
  'too',
  'also',
  'still',
  'already',
  'now',
  'here',
  'there',
  'empty',
  'blank',
  'null',
  'none',
  'forgotten',
  'compromised',
  'leaked',
  'elsewhere',
]);

const CJK_PASSWORD_PREDICATE_STOPWORDS = new Set([
  '未知',
  '已重置',
  '已更新',
  '已修改',
  '已加密',
  '必填',
  '可选',
  '另存',
  '保密',
  '空的',
  '无',
  '没有',
]);

function isSavedElsewhereTail(text: string, matchStart: number, value: string): boolean {
  const lower = value.trim().toLocaleLowerCase('en');
  if (lower === SAVED_ELSEWHERE) return true;
  if (lower === 'saved') {
    const rest = text.slice(matchStart).toLocaleLowerCase('en');
    if (/\bsaved\s+elsewhere\b/.test(rest)) return true;
  }
  return false;
}

const TIER_A_PATTERNS: readonly {
  category: SecretCategory;
  pattern: RegExp;
  check?: (match: RegExpExecArray, text: string) => boolean;
}[] = [
  // URL credentials: scheme://user:pass@host
  {
    category: 'password',
    pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@[^\s]+/gi,
  },
  // English password/passphrase/recovery code assignments with explicit = / : / ：
  {
    category: 'password',
    pattern:
      /\b(?:password|passwd|pwd|passphrase|recovery\s+code|backup\s+code|pin\s+code)\b\s*(?:=|:|：)\s*(?:(["'`])([^\r\n]+?)\1|([^\s"'`,;。；，]{1,}))/gi,
    check: (match, text) => {
      const quoted = match[2];
      const bare = match[3]?.replace(/\.+$/, '');
      const val = quoted ?? bare ?? '';
      if (!val) return false;
      if (isSavedElsewhereTail(text, match.index ?? 0, val)) return false;
      return true;
    },
  },
  // English password/passphrase/recovery code prose assignments with is / was
  {
    category: 'password',
    pattern:
      /\b(?:password|passwd|pwd|passphrase|recovery\s+code|backup\s+code|pin\s+code)\b\s*(?:is|was)\s+(?:(["'`])([^\r\n]+?)\1|([^\s"'`,;。；，]{1,}))/gi,
    check: (match, text) => {
      const quoted = match[2];
      const bare = match[3]?.replace(/\.+$/, '');
      const val = quoted ?? bare ?? '';
      if (!val) return false;
      if (isSavedElsewhereTail(text, match.index ?? 0, val)) return false;
      if (quoted !== undefined) return true;
      if (PASSWORD_PREDICATE_STOPWORDS.has(val.toLocaleLowerCase('en'))) return false;
      return true;
    },
  },
  // Explicit PIN assignment
  {
    category: 'password',
    pattern: /\bpin\b\s*(?:is|was|=|:|：)\s*["'`]?(\d{3,12})["'`]?/gi,
  },
  // Chinese password/passcode/verification code assignments
  {
    category: 'password',
    pattern:
      /(?:密码|口令|验证码|恢复码)\s*(?:是|为|=|:|：)\s*(?:(["'「『])([^\r\n]+?)["'」』]|([^\s"'」』，。；,;]{1,}))/gu,
    check: (match, text) => {
      const quoted = match[2];
      const bare = match[3]?.replace(/\.+$/, '');
      const val = quoted ?? bare ?? '';
      if (!val) return false;
      if (isSavedElsewhereTail(text, match.index ?? 0, val)) return false;
      if (quoted !== undefined) return true;
      if (CJK_PASSWORD_PREDICATE_STOPWORDS.has(val)) return false;
      return true;
    },
  },
  // Known API token prefixes
  {
    category: 'token',
    pattern: new RegExp(
      '\\b(?:' +
        'sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}|' +
        'gh[pousr]_[A-Za-z0-9_]{16,}|' +
        'github_pat_[A-Za-z0-9_]{20,}|' +
        'AKIA[0-9A-Z]{16}|' +
        'AIza[0-9A-Za-z_-]{20,}|' +
        'xox[baprs]-[0-9A-Za-z-]{10,}|' +
        'glpat-[A-Za-z0-9_-]{16,}|' +
        'npm_[A-Za-z0-9]{20,}|' +
        'pypi-[A-Za-z0-9_-]{20,}' +
        ')\\b',
      'g',
    ),
  },
  // Bearer token
  {
    category: 'token',
    pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}(?![A-Za-z0-9._~+/=-])/gi,
  },
  // JWT
  {
    category: 'token',
    pattern: /\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g,
  },
  // PEM private key header
  {
    category: 'token',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]{0,4000}?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  },
  // Generic secret/api_key/token + high-entropy string
  {
    category: 'token',
    pattern: new RegExp(
      '(?:\\b(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|auth[_ -]?token|' +
        'client[_ -]?secret|secret[_ -]?key|private[_ -]?key|secret|token)\\b|' +
        '(?:密钥|私钥|访问令牌))\\s*(?:is|was|是|为|=|:|：)\\s*["\'`]?([A-Za-z0-9._~+/=-]{16,})["\'`]?',
      'giu',
    ),
    check: match => Boolean(match[1] && isHighEntropySecret(match[1])),
  },
  // CVV / CVC values
  {
    category: 'payment_card',
    pattern: /\b(?:cvv|cvc|card\s+security\s+code)\b\s*(?:is|=|:|：)?\s*\d{3,4}\b/gi,
  },
];

const TIER_B_PATTERNS: readonly {
  category: SecretCategory;
  pattern: RegExp;
  check?: (match: RegExpExecArray, text: string) => boolean;
}[] = [
  // Email addresses
  {
    category: 'email',
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
  // International phone numbers (+cc ...)
  {
    category: 'phone',
    pattern: /(?<![\w/])\+[1-9]\d{0,2}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?(?:\d[\s.-]?){6,13}\d(?!\w)/g,
    check: match => {
      const digits = match[0].replace(/\D/g, '');
      return digits.length >= 8 && digits.length <= 15;
    },
  },
  // Chinese 11-digit mobile numbers
  {
    category: 'phone',
    pattern: /(?<!\d)1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g,
    check: (match, text) => {
      const before = text.slice(Math.max(0, match.index - 4), match.index);
      if (/[./]$/.test(before)) return false;
      return true;
    },
  },
  // North American formatted phone numbers (xxx) xxx-xxxx or xxx-xxx-xxxx (allowing sentence-ending period)
  {
    category: 'phone',
    pattern: /(?<![\d.])(?:\(\d{3}\)\s*|\d{3}[-.])\d{3}[-.]\d{4}(?!(?:\d|\.\d))/g,
    check: (match, text) => {
      const before = text.slice(Math.max(0, match.index - 4), match.index);
      if (/[vV/.]$/.test(before)) return false;
      return true;
    },
  },
  // Phone with explicit keyword cue
  {
    category: 'phone',
    pattern:
      /(?:\b(?:phone|tel|telephone|mobile|cell)\b|(?:电话|手机|手机号|联系电话))\s*(?:number|num|no\.?|号码)?\s*(?:is|是|为|=|:|：)\s*(\+?[\d\s().-]{7,18}\d)/giu,
    check: match => {
      const digits = (match[1] ?? '').replace(/\D/g, '');
      return digits.length >= 7 && digits.length <= 15;
    },
  },
  // English street addresses: number + street name + thoroughfare suffix with strict word/dot boundary
  {
    category: 'street_address',
    pattern: new RegExp(
      '\\b\\d{1,6}\\s+(?:[NSEW]\\.?\\s+)?(?:[A-Za-z0-9][A-Za-z0-9\'.-]*\\s+){1,4}' +
        '(?:Street|Avenue|Road|Boulevard|Lane|Drive|Way|Court|Place|Parkway|Circle|Terrace|' +
        'St|Ave|Rd|Blvd|Ln|Dr|Ct|Pl|Pkwy|Cir|Ter)(?:\\.(?!\\w)|\\b)' +
        '(?:[,\\s]+(?:Apt\\.?|Suite|Ste\\.?|Unit|#)\\s*[A-Za-z0-9-]+)?' +
        '(?:[,\\s]+[A-Za-z][A-Za-z\\s.-]{1,30},?\\s+[A-Z]{2}\\s+\\d{5}(?:-\\d{4})?)?',
      'gi',
    ),
  },
  // Standalone English Apt/Suite + ZIP pattern
  {
    category: 'street_address',
    pattern: /\b(?:Apt\.?|Suite|Ste\.?|Unit)\s*#?[A-Za-z0-9-]+(?:,\s*[A-Za-z\s]+)?,?\s+(?:[A-Z]{2}\s+)?\d{5}(?:-\d{4})?\b/gi,
  },
  // Chinese granular street / building / unit / room addresses
  {
    category: 'street_address',
    pattern:
      /(?:[\u4e00-\u9fff]{1,12}(?:省|市|区|县))?[\u4e00-\u9fff]{1,12}(?:路|街|大道|巷|弄|胡同)\s*\d+号(?:[\u4e00-\u9fff0-9\-栋幢座单元楼层室号]{0,24})?/gu,
  },
  {
    category: 'street_address',
    pattern:
      /[\u4e00-\u9fff]{1,12}(?:小区|花园|大厦|公寓|广场|苑|里)\s*\d+(?:栋|幢|号楼|座|单元)(?:\s*\d+(?:单元|层|楼|室|号))*/gu,
  },
  {
    category: 'street_address',
    pattern: /(?<!\d)\d{1,3}(?:栋|幢|号楼)\s*\d{1,2}(?:单元)?\s*\d{2,4}(?:室|号)/gu,
  },
  {
    category: 'street_address',
    pattern: /(?<![\d.])(?:\d{1,3}(?:栋|幢|号楼|单元|楼|层)\s*)?\d{1,5}(?:室|号房)/gu,
  },
  {
    category: 'street_address',
    pattern: /(?<![\d.])\d{1,3}(?:栋|幢|号楼)\s*\d{1,2}单元(?:\s*\d{1,5}(?:室|号))?/gu,
  },
];

/**
 * Scan maximal digit runs separated by single spaces/hyphens and test valid card-length
 * group-aligned sub-ranges (13..19 digits) so trailing numeric fields like CVV/expiry
 * (e.g. `Card 4111111111111111 123`) never mask a valid Luhn card prefix.
 */
function detectPaymentCards(text: string): SecretSpan[] {
  const spans: SecretSpan[] = [];
  const runPattern = /(?<!\d)\d(?:[ -]?\d){12,}(?!\d)/g;
  for (const runMatch of text.matchAll(runPattern)) {
    const runStart = runMatch.index ?? 0;
    const runText = runMatch[0];
    const groups: { digits: string; start: number; end: number }[] = [];
    for (const g of runText.matchAll(/\d+/g)) {
      const start = runStart + (g.index ?? 0);
      groups.push({ digits: g[0], start, end: start + g[0].length });
    }
    let i = 0;
    while (i < groups.length) {
      let bestEnd = -1;
      let combined = '';
      for (let j = i; j < groups.length; j++) {
        combined += groups[j]!.digits;
        if (combined.length > 19) break;
        const groupCount = j - i + 1;
        if (combined.length >= 13 && combined.length <= 19) {
          const validGrouping =
            groupCount === 1 ||
            (groupCount <= 5 &&
              groups.slice(i, j).every(g => g.digits.length >= 2) &&
              groups[j]!.digits.length >= 1);
          if (validGrouping && !/^(\d)\1+$/.test(combined) && luhnValid(combined)) {
            bestEnd = j;
          }
        }
      }
      if (bestEnd >= i) {
        spans.push({
          tier: 'tier_a',
          category: 'payment_card',
          start: groups[i]!.start,
          end: groups[bestEnd]!.end,
        });
        i = bestEnd + 1;
      } else {
        i++;
      }
    }
  }
  return spans;
}

/** Find all Tier A and Tier B secret/PII spans in `text`. Never exposes matched text in categories. */
export function detectSecrets(text: string): SecretSpan[] {
  if (!text) return [];
  const spans: SecretSpan[] = detectPaymentCards(text);
  for (const spec of TIER_A_PATTERNS) {
    spec.pattern.lastIndex = 0;
    for (const m of text.matchAll(spec.pattern)) {
      if (spec.check && !spec.check(m as RegExpExecArray, text)) continue;
      spans.push({
        tier: 'tier_a',
        category: spec.category,
        start: m.index ?? 0,
        end: (m.index ?? 0) + m[0].length,
      });
    }
  }
  for (const spec of TIER_B_PATTERNS) {
    spec.pattern.lastIndex = 0;
    for (const m of text.matchAll(spec.pattern)) {
      if (spec.check && !spec.check(m as RegExpExecArray, text)) continue;
      spans.push({
        tier: 'tier_b',
        category: spec.category,
        start: m.index ?? 0,
        end: (m.index ?? 0) + m[0].length,
      });
    }
  }
  return spans;
}

function mergeSpans(spans: readonly SecretSpan[]): { start: number; end: number }[] {
  if (!spans.length) return [];
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: { start: number; end: number }[] = [];
  for (const s of sorted) {
    const prev = merged.at(-1);
    if (prev && s.start <= prev.end) {
      if (s.end > prev.end) prev.end = s.end;
    } else {
      merged.push({ start: s.start, end: s.end });
    }
  }
  return merged;
}

export function redactTierBSpans(text: string, spans: readonly SecretSpan[]): string {
  const tierB = spans.filter(s => s.tier === 'tier_b');
  if (!tierB.length) return text;
  const ranges = mergeSpans(tierB);
  let out = '';
  let cursor = 0;
  for (const range of ranges) {
    out += text.slice(cursor, range.start) + SAVED_ELSEWHERE;
    cursor = range.end;
  }
  out += text.slice(cursor);
  return out.replace(/\s+/g, ' ').trim();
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

  const checkField = (value: string | null | undefined): SecretSpan[] => {
    if (!value) return [];
    const spans = detectSecrets(value);
    for (const s of spans) categories.add(s.category);
    return spans;
  };

  const factSpans = checkField(input.fact);
  const pathSpans = checkField(meta?.path);
  const nameSpans = checkField(meta?.name);
  const goalSpans = checkField(meta?.goal);
  const quoteSpans = checkField(meta?.quote);
  const metaScopeSpans = checkField(meta?.scope);
  const inheritedScopeSpans = checkField(input.scope);
  const aliasSpans = (meta?.aliases ?? []).flatMap(alias => checkField(alias));
  const extraQuoteSpans = (input.extraQuotes ?? []).flatMap(q => checkField(q));

  const allSpans = [
    ...factSpans,
    ...pathSpans,
    ...nameSpans,
    ...goalSpans,
    ...quoteSpans,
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
    factSpans.some(s => s.tier === 'tier_b') ||
    goalSpans.some(s => s.tier === 'tier_b') ||
    quoteSpans.some(s => s.tier === 'tier_b') ||
    extraQuoteSpans.some(s => s.tier === 'tier_b');
  if (!hasTierB) {
    return { verdict: 'allow' };
  }

  const scrubbedFact = factSpans.length ? redactTierBSpans(input.fact, factSpans) : input.fact;
  const scrubbedQuote =
    meta?.quote !== undefined ? (quoteSpans.length ? redactTierBSpans(meta.quote, quoteSpans) : meta.quote) : undefined;
  const scrubbedGoal =
    meta?.goal !== undefined ? (goalSpans.length ? redactTierBSpans(meta.goal, goalSpans) : meta.goal) : undefined;

  if (factSpans.length && countSubstantiveRemainingTokens(scrubbedFact) < 4) {
    return {
      verdict: 'block',
      categories: [...categories].sort(),
      message: BLOCKED_PII_MESSAGE,
    };
  }
  if (goalSpans.length && scrubbedGoal !== undefined && countSubstantiveRemainingTokens(scrubbedGoal) < 4) {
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
  const spans = detectSecrets(reason);
  if (!spans.length) return { verdict: 'allow', reason };
  const categories = [...new Set(spans.map(s => s.category))].sort();
  if (spans.some(s => s.tier === 'tier_a')) {
    return { verdict: 'block', categories, message: BLOCKED_SECRET_MESSAGE };
  }
  const scrubbed = redactTierBSpans(reason, spans);
  if (countSubstantiveRemainingTokens(scrubbed) < 4) {
    return { verdict: 'block', categories, message: BLOCKED_PII_MESSAGE };
  }
  return { verdict: 'redact', reason: scrubbed, categories, message: REDACTED_PII_MESSAGE };
}

/**
 * Scan raw text fields for legacy tools (`memory_remember`, `memory_revise`, `standing_order_set`).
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
 * Shared guard for legacy graph proposals, owner revisions, introspection scenes, and sleep reflections.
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

/**
 * Guard complete standing-order inputs before persistence or projection into typed memory.
 * Rejects secrets/PII in `id`, rejects Tier A anywhere, and redacts mixed Tier B across all fields.
 */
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
    const full = `${o.title}${scopePart}: ${o.instructions}${boundaryPart}`
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const pair = `${o.title}: ${o.instructions}`
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return pair === full ? [full] : [full, pair];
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
