const HAN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;

export function bigrams(text: string): string {
  const out: string[] = [];
  for (const [run] of text.matchAll(HAN)) {
    const chars = [...run];
    if (chars.length === 1) out.push(chars[0]!);
    for (let i = 0; i < chars.length - 1; i++) out.push(chars[i]! + chars[i + 1]!);
  }
  return out.join(" ");
}

export const MAX_FACT_CHARS = 1_000;
export const MAX_SLUG_CHARS = 80;
export const MAX_RECORD_NAME_CHARS = 200;
export const MAX_ALIASES_PER_RECORD = 32;

const ENGLISH_STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'is',
  'are',
  'was',
  'were',
  'be',
  'of',
  'to',
  'in',
  'on',
  'for',
  'with',
  'at',
  'by',
  'as',
  'that',
  'this',
]);

function isCjkCodePoint(cp: number): boolean {
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0x1100 && cp <= 0x11ff) ||
    (cp >= 0x3130 && cp <= 0x318f) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x2ebef)
  );
}

/** Canonical lowercase ASCII NFKC name normalization for record/alias lookup. */
export function normalizeName(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');
}

/** Canonical slug matching ADR-0034 Section 1 (retains Unicode letters/digits, caps at 80 code points). */
export function slugifyRecordName(name: string): string | null {
  const folded = name.normalize('NFKC').toLocaleLowerCase('en');
  const slug = folded
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  if (!slug) return null;
  const chars = [...slug];
  const capped = chars.length > MAX_SLUG_CHARS ? chars.slice(0, MAX_SLUG_CHARS).join('').replace(/-+$/g, '') : slug;
  return capped || null;
}

/** Append a collision suffix while strictly preserving MAX_SLUG_CHARS (80 code points) (#22). */
export function appendSlugSuffix(baseSlug: string, suffix: number | string): string {
  const tail = `-${String(suffix).normalize('NFKC').toLocaleLowerCase('en').replace(/[^\p{L}\p{N}]+/gu, '')}`;
  const tailChars = [...tail];
  const maxBase = Math.max(1, MAX_SLUG_CHARS - tailChars.length);
  const baseChars = [...baseSlug];
  const prefix =
    baseChars.length > maxBase ? baseChars.slice(0, maxBase).join('').replace(/-+$/g, '') : baseSlug;
  return `${prefix || 'r'}${tail}`;
}

const BULLET_LIST_RE = /(?:^|\r?\n)\s*(?:[-*•]\s+|\d+[.)]\s+)/u;

/** Validate and normalize whitespace of a self-contained single-sentence fact. */
export function validateSingleSentenceFact(
  raw: string,
  maxChars = MAX_FACT_CHARS,
): { ok: true; fact: string } | { ok: false; reason: 'fact_empty' | 'fact_too_long' | 'fact_must_be_single_sentence' } {
  const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length === 0) return { ok: false, reason: 'fact_empty' };
  if (lines.length > 1) {
    let bulletLines = 0;
    for (const line of lines) {
      if (BULLET_LIST_RE.test(line)) bulletLines++;
    }
    if (bulletLines >= 1 || lines.length > 2) {
      return { ok: false, reason: 'fact_must_be_single_sentence' };
    }
  }
  const collapsed = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!collapsed) return { ok: false, reason: 'fact_empty' };
  if (collapsed.length > maxChars) return { ok: false, reason: 'fact_too_long' };

  // Mask URLs, decimals/versions, abbreviations, initials, and ellipses before counting sentence endings.
  const masked = collapsed
    .replace(/https?:\/\/\S+/gi, 'URL')
    .replace(/\b\d+(?:\.\d+)+/g, 'NUM')
    .replace(/\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|Inc|Ltd|Corp|Co|No|e\.g|i\.e)\./gi, 'ABBR')
    .replace(/\b[A-Z]\./g, 'INIT')
    .replace(/\.{2,}/g, 'ELLIPSIS');

  // Count CJK sentence boundaries independently of following whitespace, while ASCII boundaries require whitespace or end.
  const endingRe = /(?:[。！？]+|[.!?]+(?=\s|$))/gu;
  let sentences = 0;
  let lastEnd = 0;
  for (const m of masked.matchAll(endingRe)) {
    sentences++;
    lastEnd = (m.index ?? 0) + m[0].length;
  }
  if (masked.slice(lastEnd).trim().length > 0) {
    sentences++;
  }
  if (sentences > 2) return { ok: false, reason: 'fact_must_be_single_sentence' };
  return { ok: true, fact: collapsed };
}

/** Deterministic canonical normalization for exact write-time dedup and exact forget matching. */
function stripThousandsCommas(text: string): string {
  return text.replace(/(?<![\d.,])(\d{1,3}(?:,\d{3})+)(?![\d,])/g, match => match.replace(/,/g, ''));
}

function normalizeUnicodeOperators(text: string): string {
  return text
    .replace(/[‘’`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—―−﹣－]/g, '-')
    .replace(/<=/g, '≤')
    .replace(/>=/g, '≥')
    .replace(/!=/g, '≠')
    .replace(/[⁄∕]/g, '/')
    .replace(/[⋅∙]/g, '·')
    // Canonicalize leading decimal points (e.g. ".5%" -> "0.5%", "- .5" -> "- 0.5") so ".5%" never collides with "5%".
    .replace(/(?<![\p{L}\p{N}.])\.(\d+)/gu, '0.$1');
}

export function normalizeFact(fact: string): string {
  let s = normalizeUnicodeOperators(fact.normalize('NFKC').toLocaleLowerCase('en'))
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
  // Remove only valid thousands-grouped commas (e.g. "$50,000" -> "$50000", keeping "1,2" distinct from "12").
  s = stripThousandsCommas(s);
  // Strip leading and trailing terminal punctuation (leading decimals are already "0.x").
  s = s.replace(/^[.。!！;；?？,\s]+|[.。!！;；?？,\s]+$/gu, '');
  // Strip redundant internal punctuation except value/ID/sign/comparison-significant characters.
  s = s.replace(/[^\p{L}\p{N}.\-+_/#%$€¥£:<>≤≥≠≈~=×÷±°‰Ω\s]/gu, ' ');
  // Strip standalone periods that are not inside decimals/versions/identifiers.
  s = s.replace(/(?<![\p{L}\p{N}])\.+|\.+(?![\p{L}\p{N}])/gu, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

function extractCjkTokens(text: string): string[] {
  const out = new Set<string>();
  const bi = bigrams(text);
  if (bi) {
    for (const token of bi.split(' ')) {
      if (token) out.add(token);
    }
  }
  // Include standalone single CJK characters where a CJK run has length 1.
  let runLen = 0;
  let lastChar = '';
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    if (isCjkCodePoint(cp)) {
      lastChar = step === 1 ? text[i]! : text.slice(i, i + 2);
      runLen++;
    } else {
      if (runLen === 1 && lastChar) out.add(lastChar);
      runLen = 0;
      lastChar = '';
    }
    i += step;
  }
  if (runLen === 1 && lastChar) out.add(lastChar);
  return [...out];
}

/** Extract canonical tokens (identifiers, non-stopword words, CJK bigrams/singles) for dedup and recall. */
export function extractCanonicalTokens(fact: string): string[] {
  const folded = stripThousandsCommas(normalizeUnicodeOperators(fact.normalize('NFKC').toLocaleLowerCase('en')));

  const tokens = new Set<string>();

  const wordRe = /[\p{L}\p{N}]+(?:[._:/#-][\p{L}\p{N}]+)*/gu;
  for (const match of folded.matchAll(wordRe)) {
    const token = match[0];
    let hasNonCjk = false;
    for (let i = 0; i < token.length; ) {
      const cp = token.codePointAt(i)!;
      if (!isCjkCodePoint(cp)) {
        hasNonCjk = true;
        break;
      }
      i += cp > 0xffff ? 2 : 1;
    }
    if (!hasNonCjk) continue;
    if (ENGLISH_STOPWORDS.has(token)) continue;
    tokens.add(token);
  }

  for (const cjk of extractCjkTokens(folded)) {
    tokens.add(cjk);
  }
  return [...tokens].sort();
}

const VALUE_COMPARATOR_PREFIX =
  '(?:' +
  '[<>≤≥≠≈~=]\\s*|' +
  '\\b(?:no\\s+more\\s+than|no\\s+less\\s+than|not\\s+more\\s+than|not\\s+less\\s+than|' +
  'greater\\s+than|more\\s+than|less\\s+than|fewer\\s+than|at\\s+least|at\\s+most|' +
  'up\\s+to|down\\s+to|above|below|over|under|exceeding|exceeds|minimum|maximum|' +
  'min\\.?|max\\.?|before|after|until|since|beyond|within)\\s+|' +
  '(?:不超过|不少于|不低于|不高于|超过|高于|大于|多于|低于|小于|少于|至少|最少|至多|最多|之前|之后)\\s*' +
  ')';

const UNIT_POWER = '(?:\\s*\\^\\s*[+-]?\\d+|[+-]?\\d+)?';
const UNIT_TAIL =
  UNIT_POWER + '(?:\\s*[/*·]\\s*[A-Za-zµμΩ]+' + UNIT_POWER + ')*(?![A-Za-zµμΩ0-9_^])';

const VALUE_MAGNITUDE_AND_UNIT =
  '(?:' +
  '(?:(?:\\s*|-)(?:hundred|thousand|million|billion|trillion|[kmbt])\\b)?' +
  '(?:(?:\\s*|-)(?:usd|eur|cny|rmb|gbp|jpy|hkd|cad|aud|chf|krw|inr|sgd|' +
  'pib|tib|gib|mib|kib|pb|tb|gb|mb|kb|bytes?|bits?|tbps|gbps|mbps|kbps|bps|' +
  'twh|gwh|mwh|kwh|wh|mah|ah|kcal|mcal|cal|btu|hp|' +
  'thz|ghz|mhz|khz|hz|gpa|mpa|kpa|hpa|pa|gj|mj|kj|mn|kn|' +
  'pf|nf|uf|µf|μf|mf|ph|nh|uh|µh|μh|mh|kohm|mohm|ohms?|' +
  'tev|gev|mev|kev|ev|dbm|dbi|dbw|db|' +
  'mbar|bar|psi|atm|ppm|ppb|ppt|mmol|umol|µmol|μmol|nmol|mol|' +
  'msv|usv|µsv|μsv|sv|mgy|gy|gbq|mbq|kbq|bq|mwb|wb|rad|sr|lm|lx|' +
  'fs|ps|ns|us|µs|μs|ms|ks|secs?|seconds?|s|mins?|minutes?|hrs?|hours?|h|days?|d|wks?|weeks?|mos?|months?|yrs?|years?|' +
  'km|dm|cm|mm|um|µm|μm|nm|pm|fm|m|miles?|mi|yards?|yd|feet|ft|inches?|in|' +
  'kg|mg|ug|µg|μg|ng|pg|g|lbs?|oz|tons?|ml|dl|cl|ul|µl|μl|nl|l|liters?|litres?|gal|gallons?|' +
  'tw|gw|mw|kw|uw|µw|μw|w|kv|mv|uv|µv|μv|v|ka|ma|ua|µa|μa|na|a|' +
  'fps|rps|qps|tps|rpm|px|rem|em|pt|vw|vh|am|pm|' +
  'pct|percent|percentage|pp|times|fold|x)' + UNIT_TAIL + '|' +
  '\\s*(?:°[CFKcfk]?|%|‰|×|÷|[kMGmµμ]?Ω' + UNIT_TAIL + '|万(?:美元|欧元|港币|日元|英镑|人民币|元)?|亿(?:美元|欧元|港币|日元|英镑|人民币|元)?|' +
  '千|百|毫秒|微秒|纳秒|秒|分钟|小时|天|日|周|星期|个月|月|年|千米|公里|米|厘米|毫米|' +
  '千克|公斤|克|毫克|吨|升|毫升|字节|比特|次|倍|折|人民币|美元|欧元|港币|日元|英镑|元))' +
  '(?:\\s*(?:以上|以下|以内|以外|之前|之后))?' +
  ')';

const VALUE_PREFIX_BOUNDARY = '(?<![A-Za-z0-9_\\u00C0-\\u024F\\u0400-\\u04FF])';
const VALUE_NUMBER_SRC = '\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?';

type ValuePatternSpec = {
  re: RegExp;
  preserveUnitCase?: boolean;
  /** Optional filter for generic uppercase/mixed-case unit suffixes (e.g. "5 K", "5 F", "5 C", "5 Ω"). */
  rejectIfStopwordUnit?: boolean;
};

const VALUE_PATTERNS: readonly ValuePatternSpec[] = [
  { re: new RegExp(`${VALUE_PREFIX_BOUNDARY}${VALUE_COMPARATOR_PREFIX}?\\b\\d{4}-\\d{2}-\\d{2}\\b`, 'giu') },
  { re: new RegExp(`${VALUE_PREFIX_BOUNDARY}${VALUE_COMPARATOR_PREFIX}?\\b\\d{4}\\/\\d{1,2}\\/\\d{1,2}\\b`, 'giu') },
  { re: new RegExp(`${VALUE_PREFIX_BOUNDARY}${VALUE_COMPARATOR_PREFIX}?\\d{4}年\\d{1,2}月(?:\\d{1,2}[日号])?(?:之前|之后|前|后)?`, 'giu') },
  { re: new RegExp(`${VALUE_PREFIX_BOUNDARY}${VALUE_COMPARATOR_PREFIX}?\\d{1,2}月\\d{1,2}[日号](?:之前|之后|前|后)?`, 'giu') },
  // Claim comparison/signed/currency/percentage/unitized-quantity spans BEFORE semver & bare numbers.
  {
    re: new RegExp(
      `${VALUE_PREFIX_BOUNDARY}${VALUE_COMPARATOR_PREFIX}?(?:[+-]\\s*)?[$€¥£]\\s*${VALUE_NUMBER_SRC}(?:\\s*(?:hundred|thousand|million|billion|trillion|[kmbt])\\b)?`,
      'giu',
    ),
    preserveUnitCase: true,
  },
  {
    re: new RegExp(
      `${VALUE_PREFIX_BOUNDARY}${VALUE_COMPARATOR_PREFIX}?(?:[+-]\\s*)?${VALUE_NUMBER_SRC}${VALUE_MAGNITUDE_AND_UNIT}`,
      'giu',
    ),
    preserveUnitCase: true,
  },
  // Case-sensitive SI-prefixed and scientific/engineering units (e.g. "5 kWh", "5 mWh", "1e3 mW", "1e3 MW", "5 pF", "5 K", "5 Ω") (#4).
  {
    re: new RegExp(
      `${VALUE_PREFIX_BOUNDARY}${VALUE_COMPARATOR_PREFIX}?(?:[+-]\\s*)?${VALUE_NUMBER_SRC}(?:\\s*|-)((?:[yzafpnµμumcdhkMGTPEZYRQ]|da)?[A-ZΩ][A-Za-zΩ]{0,3}${UNIT_TAIL})`,
      'gu',
    ),
    preserveUnitCase: true,
    rejectIfStopwordUnit: true,
  },
  {
    re: new RegExp(
      `${VALUE_PREFIX_BOUNDARY}${VALUE_COMPARATOR_PREFIX}?(?:[+-]\\s*)?${VALUE_NUMBER_SRC}(?:\\s*|-)(?:hundred|thousand|million|billion|trillion)\\b`,
      'giu',
    ),
  },
  // Fractions & ratios (e.g. "1/2" vs "1/4", "1:2" vs "2:1")
  { re: new RegExp(`${VALUE_PREFIX_BOUNDARY}${VALUE_COMPARATOR_PREFIX}?\\d+(?:\\.\\d+)?[:/]\\d+(?:\\.\\d+)?\\b`, 'giu') },
  { re: new RegExp(`${VALUE_PREFIX_BOUNDARY}${VALUE_COMPARATOR_PREFIX}?[+-]\\s*${VALUE_NUMBER_SRC}\\b`, 'giu') },
  {
    re: /(?<![A-Za-z0-9_\u00C0-\u024F\u0400-\u04FF+\-$€¥£<>≤≥≠≈~=])(?:v\d+\.\d+(?:\.\d+)*(?:-[a-z0-9.]+)?|\d+\.\d+\.\d+(?:-[a-z0-9.]+)?|\d+\.\d+-[a-z0-9.]+)\b/giu,
  },
  { re: /\b(?:pr|adr|issue|bug|ticket|rfc|m\d|q[1-4])[-_#]?\d+\b/gi },
  { re: /\b[a-z]{1,6}-\d+\b/gi },
  { re: /#\d+\b/g },
  { re: new RegExp(`${VALUE_PREFIX_BOUNDARY}${VALUE_COMPARATOR_PREFIX}?(?:[+-]\\s*)?${VALUE_NUMBER_SRC}\\b`, 'giu') },
];

const CASE_INSENSITIVE_UNITS = new Set([
  'usd', 'eur', 'cny', 'rmb', 'gbp', 'jpy', 'hkd', 'cad', 'aud', 'chf', 'krw', 'inr', 'sgd',
  'hundred', 'thousand', 'million', 'billion', 'trillion',
  'byte', 'bytes', 'bit', 'bits', 'sec', 'secs', 'second', 'seconds', 'min', 'mins', 'minute', 'minutes',
  'hr', 'hrs', 'hour', 'hours', 'day', 'days', 'wk', 'wks', 'week', 'weeks', 'mo', 'mos', 'month', 'months',
  'yr', 'yrs', 'year', 'years', 'mile', 'miles', 'yard', 'yards', 'feet', 'inch', 'inches',
  'lb', 'lbs', 'oz', 'ton', 'tons', 'liter', 'liters', 'litre', 'litres', 'gal', 'gallons',
  'pct', 'percent', 'percentage', 'times', 'fold',
]);

function canonicalizeCriticalSpan(raw: string, preserveUnitCase: boolean): string {
  if (!preserveUnitCase) {
    return raw.toLocaleLowerCase('en').replace(/\s+/g, '');
  }
  // Lowercase comparator prefix before the first digit/currency/sign, while preserving EXACT case
  // of SI/IEC/scientific unit suffixes (MW vs mW, MB vs Mb, K vs F, Ms vs ms, 5× vs 5) (#4).
  const numIdx = raw.search(/[+-]?[$€¥£]?\d/);
  if (numIdx < 0) return raw.toLocaleLowerCase('en').replace(/\s+/g, '');
  const prefix = raw.slice(0, numIdx).toLocaleLowerCase('en').replace(/\s+/g, '');
  const rest = raw.slice(numIdx).replace(/\s+/g, '');
  const unitMatch = /^([+-]?[$€¥£]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(.*)$/.exec(rest);
  if (!unitMatch) return `${prefix}${rest}`;
  const numPart = unitMatch[1]!.toLocaleLowerCase('en');
  const unitPart = unitMatch[2]!;
  const unitLower = unitPart.replace(/^-/, '').toLocaleLowerCase('en');
  const normUnit = CASE_INSENSITIVE_UNITS.has(unitLower) ? unitPart.toLocaleLowerCase('en') : unitPart;
  return `${prefix}${numPart}${normUnit}`;
}

type ValueOccurrence = {
  value: string;
  raw: string;
  start: number;
  end: number;
  prevAnchors: string[];
  clauseAnchors: string[];
  unparsedUnit?: boolean | undefined;
};

function extractContentTokensSequence(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/[\p{L}\p{N}]+(?:[._:/#-][\p{L}\p{N}]+)*/gu)) {
    const tok = m[0];
    if (ENGLISH_STOPWORDS.has(tok)) continue;
    let isPureCjk = true;
    for (let i = 0; i < tok.length; ) {
      const cp = tok.codePointAt(i)!;
      if (!isCjkCodePoint(cp)) {
        isPureCjk = false;
        break;
      }
      i += cp > 0xffff ? 2 : 1;
    }
    if (isPureCjk) {
      for (const ch of [...tok]) out.push(ch);
    } else {
      out.push(tok);
    }
  }
  return out;
}

const PROSE_PAREN_STOPWORDS = new Set([
  ...ENGLISH_STOPWORDS,
  'approx', 'about', 'est', 'max', 'min', 'net', 'avg', 'sum', 'old', 'new', 'see', 'ref', 'fig',
  'tab', 'eq', 'sec', 'vol', 'no', 'id', 'etc', 'per', 'and', 'or', 'all', 'one', 'two', 'ten',
  'yes', 'not', 'via', 'raw', 'top', 'end', 'low', 'mid', 'off', 'out', 'run', 'set', 'use', 'try',
  'pre', 'pro', 'dev', 'ops', 'api', 'app', 'bug', 'fix', 'wip', 'tbd', 'na', 'ok', 'eg', 'ie',
]);

function scanBalancedUnitGroup(text: string, openIdx: number): number {
  const openChar = text[openIdx];
  const closeChar = openChar === '(' ? ')' : openChar === '[' ? ']' : openChar === '{' ? '}' : '';
  if (!closeChar) return -1;
  let depth = 0;
  let hasUnitIndicator = false;
  const maxEnd = Math.min(text.length, openIdx + 80);
  for (let i = openIdx; i < maxEnd; i++) {
    const ch = text[i]!;
    if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) {
        if (!hasUnitIndicator) return -1;
        let end = i + 1;
        const pow = /^(?:\s*\^\s*[+-]?\d+|[+-]?\d+)/.exec(text.slice(end));
        if (pow) end += pow[0].length;
        return end;
      }
    } else if (/[\p{L}°%‰′″]/u.test(ch)) {
      hasUnitIndicator = true;
    } else if (!/[0-9\s/*·⋅∙×÷^+\-−.,()\[\]{}]/.test(ch)) {
      return -1;
    }
  }
  return -1;
}

function isParenthesizedUnitAfterNumber(groupText: string): boolean {
  const inner = groupText.slice(1, -1).trim();
  if (!inner) return false;
  // Reject prose-like parentheticals containing long words (e.g. "(approximately)", "(default setting)").
  const words = inner.match(/[A-Za-z]+/g) ?? [];
  if (words.some(w => w.length > 6)) return false;
  // Compound or symbol-bearing unit expressions (e.g. "(W / mm2)", "(°C · mm2)", "(°C)", "(%)").
  if (/[/*·⋅∙×÷^°%‰ΩΩµμ]/.test(inner)) return true;
  // Unit with exponent (e.g. "(mm2)", "(Mm2)", "(cm3)", "(s-1)").
  if (/^[\p{L}]+\s*[+-]?\d+$/u.test(inner)) return true;
  // Single compact SI/unit token (e.g. "(mW)", "(MW)", "(ms)", "(Ms)", "(MB)", "(Mb)", "(kWh)").
  if (/^(?:[yzafpnµμumcdhkMGTPEZYRQ]|da)?[A-Za-zµμΩ]{1,4}$/.test(inner)) {
    return !PROSE_PAREN_STOPWORDS.has(inner.toLocaleLowerCase('en'));
  }
  return false;
}

// Extend a matched unitized value span across grouped/parenthesized compound unit factors
// (e.g. `1e3 W / (°C · mm2)`, `1e3 W / (Mm2 · K)`, `1e3 W / ((mm2) · K)`), preserving exact case.
// If a trailing unit operator cannot be parsed cleanly (e.g. unbalanced paren or exotic symbol),
// capture the remaining clause tail and flag `unparsedUnit` so deduplication fails closed.
function extendCompoundUnitTail(text: string, end: number): { end: number; unparsedUnit: boolean } {
  let pos = end;
  let unparsedUnit = false;
  while (pos < text.length) {
    const opMatch = /^\s*[/*·⋅∙×÷]\s*/.exec(text.slice(pos));
    if (!opMatch) break;
    const afterOp = pos + opMatch[0].length;
    if (afterOp >= text.length) break;
    const ch = text[afterOp]!;
    if (ch === '(' || ch === '[' || ch === '{') {
      const groupEnd = scanBalancedUnitGroup(text, afterOp);
      if (groupEnd > afterOp) {
        pos = groupEnd;
        continue;
      }
      const unparsed = /^[^,;.!?。；，！？\r\n]+/.exec(text.slice(afterOp));
      if (unparsed && /[\p{L}°%‰Ωµμ]/u.test(unparsed[0])) {
        pos = afterOp + unparsed[0].trimEnd().length;
        unparsedUnit = true;
      }
      break;
    }
    const atom = /^(?:°[CFKcfk]?|[A-Za-zµμΩ]+)(?:\s*\^\s*[+-]?\d+|[+-]?\d+)?(?![A-Za-zµμΩ0-9_^])/.exec(
      text.slice(afterOp),
    );
    if (atom) {
      pos = afterOp + atom[0].length;
      continue;
    }
    const unparsed = /^[^,;.!?。；，！？\r\n]+/.exec(text.slice(afterOp));
    if (unparsed && /[\p{L}°%‰Ωµμ]/u.test(unparsed[0])) {
      pos = afterOp + unparsed[0].trimEnd().length;
      unparsedUnit = true;
    }
    break;
  }
  return { end: pos, unparsedUnit };
}

function extractValueOccurrences(fact: string): ValueOccurrence[] {
  const preserved = stripThousandsCommas(normalizeUnicodeOperators(fact.normalize('NFKC')));
  const folded = preserved.toLocaleLowerCase('en');

  const claimed: { start: number; end: number; value: string; raw: string; unparsedUnit?: boolean }[] = [];

  for (const spec of VALUE_PATTERNS) {
    spec.re.lastIndex = 0;
    const sourceText = spec.preserveUnitCase ? preserved : folded;
    for (const match of sourceText.matchAll(spec.re)) {
      if (spec.rejectIfStopwordUnit) {
        const unitCandidate = (match[1] ?? '').toLocaleLowerCase('en');
        if (!unitCandidate || ENGLISH_STOPWORDS.has(unitCandidate)) continue;
      }
      const start = match.index ?? 0;
      let end = start + match[0].length;
      let preserveCase = Boolean(spec.preserveUnitCase);
      let unparsedUnit = false;
      if (preserveCase && !/^[+-]?\s*[$€¥£]/.test(match[0])) {
        const ext = extendCompoundUnitTail(preserved, end);
        end = ext.end;
        unparsedUnit = ext.unparsedUnit;
      } else if (!preserveCase) {
        // Also catch numbers directly followed by a parenthesized unit expression like `1e3 (mm²)`, `1e3 (W / (°C · mm²))`.
        const parenStart = /^(?:\s*|-)([(\[{])/.exec(preserved.slice(end));
        if (parenStart) {
          const openIdx = end + parenStart[0].length - 1;
          const groupEnd = scanBalancedUnitGroup(preserved, openIdx);
          if (groupEnd > openIdx) {
            const groupText = preserved.slice(openIdx, groupEnd);
            if (isParenthesizedUnitAfterNumber(groupText)) {
              const ext = extendCompoundUnitTail(preserved, groupEnd);
              end = ext.end;
              unparsedUnit = ext.unparsedUnit;
              preserveCase = true;
            }
          } else {
            // Unbalanced or unrecognized symbol inside a parenthesized unit expression right after a number:
            // capture the clause tail and fail closed on dedup if it contains potentially case-sensitive unit letters.
            const unparsed = /^[^,;.!?。；，！？\r\n]+/.exec(preserved.slice(openIdx));
            if (unparsed && /[A-Za-zµμΩ]/.test(unparsed[0])) {
              end = openIdx + unparsed[0].trimEnd().length;
              preserveCase = true;
              unparsedUnit = true;
            }
          }
        }
      }
      if (claimed.some(span => start < span.end && end > span.start)) continue;
      const matchedText = preserveCase ? preserved.slice(start, end) : sourceText.slice(start, end);
      claimed.push({
        start,
        end,
        raw: matchedText.toLocaleLowerCase('en'),
        value: canonicalizeCriticalSpan(matchedText, preserveCase),
        ...(unparsedUnit ? { unparsedUnit: true } : {}),
      });
    }
  }

  claimed.sort((a, b) => a.start - b.start);

  return claimed.map((span, idx) => {
    // Capture the full local clause since the previous value span so subject bindings remain visible
    // even when several words separate an entity name from its numeric allocation (#12).
    const clauseStart = idx > 0 ? claimed[idx - 1]!.end : 0;
    const localPrefix = folded.slice(Math.max(clauseStart, span.start - 128), span.start);
    const clauseAll = extractContentTokensSequence(localPrefix).filter(
      t => !/^[+-]?[$€¥£]?\d/.test(t) && !ENGLISH_STOPWORDS.has(t),
    );
    const clauseAnchors = clauseAll.slice(-8);
    const prevAnchors = clauseAll.slice(-2);
    return {
      value: span.value,
      raw: span.raw,
      start: span.start,
      end: span.end,
      prevAnchors,
      clauseAnchors,
      ...(span.unparsedUnit ? { unparsedUnit: true } : {}),
    };
  });
}

/** Extract signed critical value tokens (numbers, currency, percentages, dates, semver, IDs) with multiplicity. */
export function extractCriticalValues(fact: string): string[] {
  return extractValueOccurrences(fact)
    .map(occ => occ.value)
    .sort();
}

const ENGLISH_NEGATION_RE =
  /\b(?:no\s+longer|not|no|never|don't|doesn't|didn't|won't|wouldn't|can't|cannot|couldn't|shouldn't|isn't|aren't|wasn't|weren't|stopped|left|former|without)\b/gi;
const CJK_NEGATION_RE = /(?:不再|不要|没有|已离职|停止|不是|并非|从未|未曾|没|不)/gu;

const NEGATION_AUX_STOPWORDS = new Set([
  'a',
  'an',
  'the',
  'to',
  'be',
  'is',
  'are',
  'was',
  'were',
  'do',
  'does',
  'did',
  'at',
  'in',
  'on',
  'of',
  'for',
  'with',
  'any',
  'longer',
]);

/**
 * Extract negation polarity AND scope signature so affirmative/negated facts and inverted negation scopes
 * (e.g. "prefers tea not coffee" vs "prefers coffee not tea") are never silently merged.
 */
export function extractNegationPolarity(fact: string): string {
  const folded = normalizeUnicodeOperators(fact.normalize('NFKC').toLocaleLowerCase('en'));

  const hits: { start: number; end: number; canonical: string }[] = [];
  for (const m of folded.matchAll(ENGLISH_NEGATION_RE)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (hits.some(h => start < h.end && end > h.start)) continue;
    hits.push({ start, end, canonical: 'neg' });
  }
  for (const m of folded.matchAll(CJK_NEGATION_RE)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (hits.some(h => start < h.end && end > h.start)) continue;
    hits.push({ start, end, canonical: 'neg' });
  }

  if (hits.length === 0) return '0';
  hits.sort((a, b) => a.start - b.start);

  const scopes: string[] = [];
  for (const hit of hits) {
    const tail = folded.slice(hit.end, hit.end + 48);
    // Stop at clause punctuation
    const clause = tail.split(/[,;.!?，。；！？]/)[0] ?? '';
    const tokens = extractContentTokensSequence(clause).filter(t => !NEGATION_AUX_STOPWORDS.has(t));
    const scope = tokens.slice(0, 2).join('+');
    scopes.push(`${hit.canonical}:${scope}`);
  }
  return `1:${scopes.length}:${scopes.sort().join('|')}`;
}

export function trigramDice(a: string, b: string): number {
  const ca = [...a];
  const cb = [...b];
  if (!ca.length && !cb.length) return 1;
  if (!ca.length || !cb.length) return 0;
  const n = ca.length < 3 || cb.length < 3 ? Math.min(2, ca.length, cb.length) : 3;
  const grams = (chars: string[]) => {
    const map = new Map<string, number>();
    for (let i = 0; i <= chars.length - n; i++) {
      const g = chars.slice(i, i + n).join('');
      map.set(g, (map.get(g) ?? 0) + 1);
    }
    return map;
  };
  const ga = grams(ca);
  const gb = grams(cb);
  let overlap = 0;
  let totalA = 0;
  let totalB = 0;
  for (const [k, va] of ga) {
    totalA += va;
    const vb = gb.get(k);
    if (vb) overlap += Math.min(va, vb);
  }
  for (const vb of gb.values()) totalB += vb;
  if (totalA + totalB === 0) return 0;
  return (2 * overlap) / (totalA + totalB);
}

function sameSorted(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function orderedBigramDice(a: readonly string[], b: readonly string[]): number {
  if (a.length < 2 || b.length < 2) return 1;
  const make = (seq: readonly string[]) => {
    const map = new Map<string, number>();
    for (let i = 0; i < seq.length - 1; i++) {
      const k = `${seq[i]}\0${seq[i + 1]}`;
      map.set(k, (map.get(k) ?? 0) + 1);
    }
    return map;
  };
  const ga = make(a);
  const gb = make(b);
  let overlap = 0;
  let totalA = 0;
  let totalB = 0;
  for (const [k, va] of ga) {
    totalA += va;
    const vb = gb.get(k);
    if (vb) overlap += Math.min(va, vb);
  }
  for (const vb of gb.values()) totalB += vb;
  return totalA + totalB > 0 ? (2 * overlap) / (totalA + totalB) : 1;
}

function distinctiveClauseTokens(list: readonly ValueOccurrence[]): Set<string>[] {
  const counts = new Map<string, number>();
  const sets = list.map(occ => {
    const uniq = new Set(occ.clauseAnchors);
    for (const tok of uniq) counts.set(tok, (counts.get(tok) ?? 0) + 1);
    return uniq;
  });
  return sets.map(uniq => {
    const out = new Set<string>();
    for (const tok of uniq) {
      if ((counts.get(tok) ?? 0) < list.length) out.add(tok);
    }
    return out;
  });
}

function valueBindingsCompatible(a: readonly ValueOccurrence[], b: readonly ValueOccurrence[]): boolean {
  if (a.length !== b.length) return false;
  if (a.length === 0) return true;
  if (a.length === 1) {
    return a[0]!.value === b[0]!.value;
  }
  // Require a 1-to-1 bijection where each value keeps its distinctive subject/slot clause bindings
  // (preventing swapped entities like "Alice receives allocation 30% and Bob receives allocation 70%"
  // vs "Bob receives allocation 30% and Alice receives allocation 70%").
  const distA = distinctiveClauseTokens(a);
  const distB = distinctiveClauseTokens(b);
  const allDistA = new Set<string>();
  for (const s of distA) for (const t of s) allDistA.add(t);
  const allDistB = new Set<string>();
  for (const s of distB) for (const t of s) allDistB.add(t);

  const pairCompatible = (i: number, j: number): boolean => {
    const occA = a[i]!;
    const occB = b[j]!;
    if (occA.value !== occB.value) return false;
    const setClauseA = new Set(occA.clauseAnchors);
    const setClauseB = new Set(occB.clauseAnchors);
    // Every distinctive token from A's clause that appears in B's distinctive set must bind to this same value in B.
    for (const tok of distA[i]!) {
      if (allDistB.has(tok) && !setClauseB.has(tok)) return false;
    }
    for (const tok of distB[j]!) {
      if (allDistA.has(tok) && !setClauseA.has(tok)) return false;
    }
    if (occA.prevAnchors.length > 0 && occB.prevAnchors.length > 0) {
      if (!occA.prevAnchors.some(tok => setClauseB.has(tok)) || !occB.prevAnchors.some(tok => setClauseA.has(tok))) {
        return false;
      }
    }
    return true;
  };

  // Bound total value count and match per value component via Kuhn's polynomial O(k^3) augmenting-path algorithm (#16).
  if (a.length > 64) return false;
  const groupsA = new Map<string, number[]>();
  const groupsB = new Map<string, number[]>();
  for (let i = 0; i < a.length; i++) {
    const val = a[i]!.value;
    const list = groupsA.get(val);
    if (list) list.push(i);
    else groupsA.set(val, [i]);
  }
  for (let j = 0; j < b.length; j++) {
    const val = b[j]!.value;
    const list = groupsB.get(val);
    if (list) list.push(j);
    else groupsB.set(val, [j]);
  }
  if (groupsA.size !== groupsB.size) return false;

  for (const [val, idxsA] of groupsA) {
    const idxsB = groupsB.get(val);
    if (!idxsB || idxsA.length !== idxsB.length) return false;
    const k = idxsA.length;
    if (k > 32) return false;
    if (k === 1) {
      if (!pairCompatible(idxsA[0]!, idxsB[0]!)) return false;
      continue;
    }
    const matchB = new Int32Array(k).fill(-1);
    const visited = new Uint8Array(k);
    const augment = (u: number): boolean => {
      const idxA = idxsA[u]!;
      for (let v = 0; v < k; v++) {
        if (visited[v] || !pairCompatible(idxA, idxsB[v]!)) continue;
        visited[v] = 1;
        if (matchB[v] === -1 || augment(matchB[v]!)) {
          matchB[v] = u;
          return true;
        }
      }
      return false;
    };
    for (let u = 0; u < k; u++) {
      visited.fill(0);
      if (!augment(u)) return false;
    }
  }
  return true;
}

const COORDINATOR_TOKENS = new Set(['and', 'or', 'plus', 'vs', '和', '与', '及', '或', '跟', '同']);

function extractOrderedTokensWithPrepositions(normalized: string): string[] {
  const out: string[] = [];
  for (const m of normalized.matchAll(/[\p{L}\p{N}]+(?:[._:/#-][\p{L}\p{N}]+)*/gu)) {
    const tok = m[0];
    let isPureCjk = true;
    for (let i = 0; i < tok.length; ) {
      const cp = tok.codePointAt(i)!;
      if (!isCjkCodePoint(cp)) {
        isPureCjk = false;
        break;
      }
      i += cp > 0xffff ? 2 : 1;
    }
    if (isPureCjk) {
      for (const ch of [...tok]) out.push(ch);
    } else {
      out.push(tok);
    }
  }
  return out;
}

/**
 * Detect grammatical role swaps where two unique tokens trade sides across a shared non-coordinator pivot
 * (e.g., "Alice receives payment from Bob for consulting $500" vs "Bob receives payment from Alice ... $500").
 * Block shifts ("In Q4, Alice leads backend" vs "Alice leads backend in Q4") and simple "A and B" coordinate
 * swaps never trigger this condition because no non-coordinator pivot stays strictly between swapped elements.
 */
export function hasRoleSwapAroundPivot(normA: string, normB: string): boolean {
  const tokA = extractOrderedTokensWithPrepositions(normA);
  const tokB = extractOrderedTokensWithPrepositions(normB);
  const countA = new Map<string, number>();
  const countB = new Map<string, number>();
  for (const t of tokA) countA.set(t, (countA.get(t) ?? 0) + 1);
  for (const t of tokB) countB.set(t, (countB.get(t) ?? 0) + 1);

  const posA = new Map<string, number>();
  const posB = new Map<string, number>();
  const uniqueCommon: string[] = [];
  for (let i = 0; i < tokA.length; i++) {
    const t = tokA[i]!;
    if (countA.get(t) === 1 && countB.get(t) === 1) {
      posA.set(t, i);
      uniqueCommon.push(t);
    }
  }
  if (uniqueCommon.length < 3) return false;
  for (let i = 0; i < tokB.length; i++) {
    const t = tokB[i]!;
    if (posA.has(t)) posB.set(t, i);
  }

  for (const pivot of uniqueCommon) {
    if (COORDINATOR_TOKENS.has(pivot)) continue;
    const pA = posA.get(pivot)!;
    const pB = posB.get(pivot)!;
    let hasLeftToRight = false;
    let hasRightToLeft = false;
    for (const tok of uniqueCommon) {
      if (tok === pivot || COORDINATOR_TOKENS.has(tok)) continue;
      const aPos = posA.get(tok)!;
      const bPos = posB.get(tok)!;
      if (aPos < pA && bPos > pB) hasLeftToRight = true;
      else if (aPos > pA && bPos < pB) hasRightToLeft = true;
      if (hasLeftToRight && hasRightToLeft) return true;
    }
  }
  return false;
}

export type DedupComparison =
  | { kind: 'exact' }
  | { kind: 'near_merged'; score: number }
  | { kind: 'near_refined'; score: number }
  | { kind: 'conflict'; stemOverlap: number }
  | { kind: 'distinct' };

/** Compare an existing active fact and an incoming fact within the same record. */
export function compareFactsForDedup(
  existing: { fact: string; normalizedFact: string; tokens: readonly string[]; factDate?: string | undefined },
  incoming: { fact: string; normalizedFact: string; tokens: readonly string[]; factDate?: string | undefined },
): DedupComparison {
  const occExisting = extractValueOccurrences(existing.fact);
  const occIncoming = extractValueOccurrences(incoming.fact);
  const valuesExisting = occExisting.map(o => o.value).sort();
  const valuesIncoming = occIncoming.map(o => o.value).sort();
  const negExisting = extractNegationPolarity(existing.fact);
  const negIncoming = extractNegationPolarity(incoming.fact);

  const hasUnparsedUnit =
    occExisting.some(o => o.unparsedUnit) || occIncoming.some(o => o.unparsedUnit);
  const unparsedCaseDiffers =
    hasUnparsedUnit && existing.fact.normalize('NFKC').trim() !== incoming.fact.normalize('NFKC').trim();
  const valuesDiffer =
    unparsedCaseDiffers ||
    !sameSorted(valuesExisting, valuesIncoming) ||
    !valueBindingsCompatible(occExisting, occIncoming);
  const negationDiffers = negExisting !== negIncoming;
  const datesDiffer = Boolean(
    existing.factDate && incoming.factDate && existing.factDate !== incoming.factDate,
  );

  if (existing.normalizedFact === incoming.normalizedFact && !valuesDiffer && !negationDiffers && !datesDiffer) {
    return { kind: 'exact' };
  }

  const setA = new Set(existing.tokens);
  const setB = new Set(incoming.tokens);
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection++;
  }
  const minLen = Math.min(setA.size, setB.size);
  const unionLen = setA.size + setB.size - intersection;
  const jaccard = unionLen > 0 ? intersection / unionLen : 0;
  const containment = minLen > 0 ? intersection / minLen : 0;

  if (valuesDiffer || negationDiffers || datesDiffer) {
    const valSet = new Set([...valuesExisting, ...valuesIncoming]);
    const valSubTokens = new Set<string>();
    for (const occ of [...occExisting, ...occIncoming]) {
      for (const tok of extractContentTokensSequence(occ.raw)) {
        valSubTokens.add(tok);
      }
    }
    const stemA = new Set(
      existing.tokens.filter(t => !valSet.has(t) && !valSubTokens.has(t) && !/^[+-]?\d/.test(t)),
    );
    const stemB = new Set(
      incoming.tokens.filter(t => !valSet.has(t) && !valSubTokens.has(t) && !/^[+-]?\d/.test(t)),
    );
    let stemInter = 0;
    for (const t of stemA) if (stemB.has(t)) stemInter++;
    const stemMin = Math.min(stemA.size, stemB.size);
    const stemOverlap = stemMin > 0 ? stemInter / stemMin : 0;
    if (stemMin >= 2 && stemOverlap >= 0.7) {
      return { kind: 'conflict', stemOverlap };
    }
    return { kind: 'distinct' };
  }

  const dice = minLen < 5 ? trigramDice(existing.normalizedFact, incoming.normalizedFact) : 0;
  const isNear = jaccard >= 0.82 || (containment >= 0.9 && minLen >= 4) || (minLen < 5 && dice >= 0.85);
  if (!isNear) return { kind: 'distinct' };

  // Guard against subject/object swaps (e.g. "Alice receives payment from Bob ... $500" vs
  // "Bob receives payment from Alice ... $500", "Alice reports to Bob" vs "Bob reports to Alice").
  if (hasRoleSwapAroundPivot(existing.normalizedFact, incoming.normalizedFact)) {
    return { kind: 'conflict', stemOverlap: 1 };
  }
  const seqA = extractContentTokensSequence(existing.normalizedFact);
  const seqB = extractContentTokensSequence(incoming.normalizedFact);
  if (setA.size === setB.size && intersection === setA.size && orderedBigramDice(seqA, seqB) < 0.5) {
    return { kind: 'conflict', stemOverlap: 1 };
  }
  if (occExisting.length <= 1) {
    const seqSetA = new Set(seqA);
    const seqSetB = new Set(seqB);
    const commonA = seqA.filter(t => seqSetB.has(t));
    const commonB = seqB.filter(t => seqSetA.has(t));
    if (commonA.length >= 3 && commonA.length === commonB.length && orderedBigramDice(commonA, commonB) < 0.5) {
      return { kind: 'conflict', stemOverlap: 1 };
    }
  }

  if (containment >= 0.9 && setB.size > setA.size) {
    return { kind: 'near_refined', score: Math.max(jaccard, containment, dice) };
  }
  return { kind: 'near_merged', score: Math.max(jaccard, containment, dice) };
}


/** Conservative exact-equivalence check shared across dedup, forget, and protected-introspection verification. */
export function areFactsExactEquivalent(a: string, b: string): boolean {
  const trimmedA = a.trim();
  const trimmedB = b.trim();
  if (!trimmedA || !trimmedB) return false;
  if (trimmedA === trimmedB) return true;
  const normA = normalizeFact(trimmedA);
  const normB = normalizeFact(trimmedB);
  if (!normA || normA !== normB) return false;
  const cmp = compareFactsForDedup(
    { fact: trimmedA, normalizedFact: normA, tokens: extractCanonicalTokens(trimmedA) },
    { fact: trimmedB, normalizedFact: normB, tokens: extractCanonicalTokens(trimmedB) },
  );
  return cmp.kind === 'exact';
}

export function mergeAliases(existing: readonly string[], incoming: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...existing, ...(incoming ?? [])]) {
    const trimmed = raw.trim().slice(0, MAX_RECORD_NAME_CHARS);
    if (!trimmed) continue;
    const norm = normalizeName(trimmed);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(trimmed);
    if (out.length >= MAX_ALIASES_PER_RECORD) break;
  }
  return out;
}

export function parseAliases(raw: unknown): string[] {
  try {
    const parsed = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}
