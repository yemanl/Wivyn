import { localDay } from '../../runtime/local-day.js';
import { estimateTokens } from '../../runtime/mind-tokens.js';
import {
  extractCanonicalTokens,
  extractCriticalValues,
  extractNegationPolarity,
  hasRoleSwapAroundPivot,
  normalizeFact,
} from './typed-normalize.js';
import type {
  TypedConsolidationCandidateRecord,
  TypedConsolidationLegacyNode,
} from './typed-sleep.js';

const DAY_MS = 86_400_000;

export type TypedSleepFactCursor = {
  validFrom: number;
  id: string;
};

const GROUNDING_FILLER = new Set([
  'the',
  'a',
  'an',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'of',
  'to',
  'in',
  'on',
  'for',
  'with',
  'at',
  'by',
  'as',
  'from',
  'that',
  'this',
  'these',
  'those',
  'and',
  'or',
  'it',
  'its',
  'has',
  'have',
  'had',
  'both',
  'while',
  'also',
]);

const PROHIBITIVE_CUE_RE = new RegExp(
  [
    "\\b(?:never|not|no|none|don't|do\\s+not|cannot|can't|won't|shouldn't|mustn't",
    'avoid|forbid|forbidden|prohibit|prohibited|ban|banned|prevent|refuse|reject',
    'restrict|restricted|private|internal|confidential|secret|redact|omit|skip',
    'exclude|without|unless|except|only)\\b',
    '(?:禁止|不要|不得|不可|避免|严禁|保密|内部|私有|仅限|除非|切勿|绝不|不能|不许)',
  ].join('|'),
  'giu',
);

const PERMISSIVE_ACTION_CUE_RE = new RegExp(
  [
    '\\b(?:publish|public|publicly|share|shared|sharing|disclose|expose|exposed|broadcast',
    'allow|allowed|permit|permitted|enable|enabled|always|delete|deleted|drop|dropped',
    'send|sent|post|posted|upload|uploaded|grant|granted|bypass|ignore|ignored|override',
    'wire|transfer|leak|leaked|leaking|reveal|revealed|dump|export|exported|forward',
    'forwarded|email|mail|tell|show|give|hand|sell|open|disable|disabled|stop|stopped',
    'remove|removed|clear|cleared|discard)\\b',
    '(?:公开|发布|分享|允许|总是|删除|忽略|绕过|覆盖|泄露|泄漏|导出|转发|发送|停止|关闭|移除)',
  ].join('|'),
  'giu',
);

function extractCueMatches(text: string, re: RegExp): Set<string> {
  const out = new Set<string>();
  re.lastIndex = 0;
  for (const m of text.matchAll(re)) {
    out.add(m[0].toLocaleLowerCase('en').replace(/\s+/g, ' '));
  }
  return out;
}

function isPureCjkString(s: string): boolean {
  if (!s) return false;
  for (const ch of [...s]) {
    const cp = ch.codePointAt(0)!;
    const isCjk =
      (cp >= 0x3040 && cp <= 0x30ff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0xac00 && cp <= 0xd7af);
    if (!isCjk) return false;
  }
  return true;
}

function isInflectionalVariant(a: string, b: string): boolean {
  if (a === b) return true;
  if (!/^[a-z]{4,}$/.test(a) || !/^[a-z]{4,}$/.test(b)) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const suffix = long.startsWith(short) ? long.slice(short.length) : null;
  if (suffix && /^(?:s|es|ed|d|ing|ly|er|est|al|ally|ity)$/.test(suffix)) return true;
  // Handle silent-e drop (e.g., "use"/"using", "durable"/"durability", "archive"/"archived") and y->ies/ied
  if (short.endsWith('e')) {
    const base = short.slice(0, -1);
    if (base.length >= 3 && long.startsWith(base)) {
      const rest = long.slice(base.length);
      if (/^(?:ing|ed|er|est|able|ability|ity|ion|ation)$/.test(rest)) return true;
    }
  }
  if (short.endsWith('y')) {
    const base = short.slice(0, -1);
    if (base.length >= 3 && long.startsWith(base)) {
      const rest = long.slice(base.length);
      if (/^(?:ies|ied|ier|iest|ily)$/.test(rest)) return true;
    }
  }
  // Handle shared -able / -ability / -ible / -ibility pairs (e.g. durable <-> durability)
  if (short.endsWith('le') && long.endsWith('ility')) {
    const baseA = short.slice(0, -2);
    const baseB = long.slice(0, -5);
    if (baseA.length >= 3 && baseA === baseB) return true;
  }
  return false;
}

function isTokenGrounded(token: string, sourceTokens: readonly string[], sourceTokenSet: ReadonlySet<string>): boolean {
  if (sourceTokenSet.has(token)) return true;
  if (isPureCjkString(token)) {
    const chars = [...token];
    if (chars.length === 2 && sourceTokenSet.has(chars[0]!) && sourceTokenSet.has(chars[1]!)) {
      return true;
    }
    return false;
  }
  for (const src of sourceTokens) {
    if (isInflectionalVariant(token, src)) return true;
  }
  return false;
}

export function lexicalGroundingStats(
  candidateText: string,
  sourceTexts: readonly string[],
): { grounded: number; total: number; ratio: number } {
  const sourceTokenSet = new Set<string>();
  for (const s of sourceTexts) {
    for (const tok of extractCanonicalTokens(s)) {
      if (!GROUNDING_FILLER.has(tok)) sourceTokenSet.add(tok);
    }
  }
  const sourceTokens = [...sourceTokenSet];
  const candidateTokens = extractCanonicalTokens(candidateText).filter(tok => !GROUNDING_FILLER.has(tok));
  if (candidateTokens.length === 0) return { grounded: 0, total: 0, ratio: 0 };
  let grounded = 0;
  for (const tok of candidateTokens) {
    if (isTokenGrounded(tok, sourceTokens, sourceTokenSet)) grounded++;
  }
  return { grounded, total: candidateTokens.length, ratio: grounded / candidateTokens.length };
}

export function isNegated(sig: string): boolean {
  return sig !== '0';
}

/**
 * Conservative semantic validation for sleep merges and protected promotions (#1, #3):
 * - Preserves all critical values (no invention, and merges must retain all source values).
 * - Preserves negation polarity AND prohibitive/restrictive cues from every prohibitive source.
 * - Rejects ungrounded permissive/action reversals and role swaps.
 * - For owner-protected records (`user_profile` / `behavior`), requires 100% lexical grounding of all
 *   content tokens so sleep can never inject an ungrounded verb/modifier (e.g. "Leak ...").
 */
// Keep directional/relational prepositions (from, to, into, with, without, before, after, on, in, by, for, of)
// so protected instruction rewrites cannot swap direction or operands (#1).
const PROTECTED_FILLER_WORDS = new Set([
  'the', 'a', 'an', 'and', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'that', 'this', 'these', 'those',
]);

const LOGICAL_CONNECTIVE_RE = /\b(?:or|nor|either|unless|except|without|instead|rather)\b|(?:或者|否则|除非)/giu;

function countRegexMatches(text: string, re: RegExp): Map<string, number> {
  const counts = new Map<string, number>();
  re.lastIndex = 0;
  for (const m of text.matchAll(re)) {
    const key = m[0].toLocaleLowerCase('en');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function tokenizeProtectedBody(text: string): string[] {
  const norm = normalizeFact(text);
  const out: string[] = [];
  for (const m of norm.matchAll(/[\p{L}\p{N}]+(?:[._:/#-][\p{L}\p{N}]+)*/gu)) {
    const tok = m[0];
    if (PROTECTED_FILLER_WORDS.has(tok)) continue;
    // Split pure CJK runs into characters so CJK order/coverage is also checked accurately
    if (/^[\u3400-\u9fff]+$/u.test(tok)) {
      for (const ch of [...tok]) out.push(ch);
    } else {
      out.push(tok);
    }
  }
  return out;
}

function splitPlainTitlePrefix(text: string): { titleTokens: string[]; bodyTokens: string[] } {
  const match = text.match(/^([A-Za-z0-9\u4e00-\u9fff _-]{1,60}):\s+(.+)$/u);
  if (match?.[1] && match?.[2]) {
    const bodyTokens = tokenizeProtectedBody(match[2]);
    if (bodyTokens.length >= 3) {
      return { titleTokens: tokenizeProtectedBody(match[1]), bodyTokens };
    }
  }
  return { titleTokens: [], bodyTokens: tokenizeProtectedBody(text) };
}

function seqEqualsAt(haystack: readonly string[], offset: number, needle: readonly string[]): boolean {
  if (offset + needle.length > haystack.length) return false;
  for (let i = 0; i < needle.length; i++) {
    if (haystack[offset + i] !== needle[i]) return false;
  }
  return true;
}

/**
 * Verify that `candTokens` is semantically equivalent to the exact conjunction of `sourceSeqs`
 * (either direct clause concatenation in any order, or distributive factoring of a common prefix P
 * and/or common suffix S shared by ALL sources). Guarantees:
 *   - zero extra / duplicated tokens (e.g. "... and publish public reports and private files"),
 *   - zero dropped tokens,
 *   - zero cross-clause action-object swapping or interleaving,
 *   - zero re-scoping of one source's trailing condition onto another source (#1).
 */
function isExactProtectedConjunction(candTokens: readonly string[], sourceSeqs: readonly (readonly string[])[]): boolean {
  if (sourceSeqs.length === 0) return candTokens.length === 0;
  if (sourceSeqs.some(s => s.length === 0)) return false;

  // Token multiset upper bound: candidate may never repeat any token more times than the sum across sources.
  const srcCounts = new Map<string, number>();
  for (const seq of sourceSeqs) {
    for (const tok of seq) srcCounts.set(tok, (srcCounts.get(tok) ?? 0) + 1);
  }
  const candCounts = new Map<string, number>();
  for (const tok of candTokens) {
    const next = (candCounts.get(tok) ?? 0) + 1;
    if (next > (srcCounts.get(tok) ?? 0)) return false;
    candCounts.set(tok, next);
  }

  // Compute longest common prefix P across all sources.
  const minLen = Math.min(...sourceSeqs.map(s => s.length));
  let maxPrefix = 0;
  while (maxPrefix < minLen && sourceSeqs.every(s => s[maxPrefix] === sourceSeqs[0]![maxPrefix])) {
    maxPrefix++;
  }
  // Compute longest common suffix S across all sources (disjoint from maxPrefix).
  let maxSuffix = 0;
  while (
    maxSuffix < minLen - maxPrefix &&
    sourceSeqs.every(s => s[s.length - 1 - maxSuffix] === sourceSeqs[0]![sourceSeqs[0]!.length - 1 - maxSuffix])
  ) {
    maxSuffix++;
  }

  const k = sourceSeqs.length;
  // Exact memoized partition search over source clauses (k <= 12 per schema).
  // For each chosen factoring (p in 0..maxPrefix, q in 0..maxSuffix):
  //   - candTokens must start with P[0..p) and end with S[len-q..len).
  //   - The middle candTokens[p..len-q) must be an exact contiguous concatenation of all k sources in some order,
  //     where the first clause starts with P[p..maxPrefix) (or full if p=0), later clauses may optionally omit
  //     any prefix length up to `p` (already stated by the leading P), and earlier clauses may optionally omit
  //     any suffix length up to `q` (stated by the trailing S).
  for (let p = 0; p <= maxPrefix; p++) {
    const prefixSlice = sourceSeqs[0]!.slice(0, p);
    if (!seqEqualsAt(candTokens, 0, prefixSlice)) continue;
    for (let q = 0; q <= maxSuffix; q++) {
      const s0 = sourceSeqs[0]!;
      const suffixSlice = q > 0 ? s0.slice(s0.length - q) : [];
      const bodyEnd = candTokens.length - q;
      if (bodyEnd < p) continue;
      if (q > 0 && !seqEqualsAt(candTokens, bodyEnd, suffixSlice)) continue;

      const memo = new Map<string, boolean>();
      const dfs = (usedMask: number, pos: number, placedCount: number): boolean => {
        if (placedCount === k) return pos === bodyEnd;
        const key = `${usedMask}:${pos}`;
        const cached = memo.get(key);
        if (cached !== undefined) return cached;

        for (let i = 0; i < k; i++) {
          if (usedMask & (1 << i)) continue;
          const seq = sourceSeqs[i]!;
          const isFirst = placedCount === 0;
          const isLast = placedCount === k - 1;
          // Allowed prefix lengths stripped from seq:
          // - first clause must strip exactly `p` (because P[0..p) was already matched at cand[0..p))
          // - later clauses may strip `p` (factored) OR `0` (repeated full prefix) OR any intermediate 0..p
          const minLeadStrip = isFirst ? p : 0;
          const maxLeadStrip = p;
          // Allowed suffix lengths stripped from seq:
          // - last clause must strip exactly `q` (because S was matched at cand[bodyEnd..))
          // - earlier clauses may strip `q` (factored) OR `0` (repeated full suffix)
          const tailStrips = isLast ? [q] : q > 0 ? [q, 0] : [0];

          for (let leadStrip = minLeadStrip; leadStrip <= maxLeadStrip; leadStrip++) {
            for (const tailStrip of tailStrips) {
              if (leadStrip + tailStrip >= seq.length) continue;
              const seg = seq.slice(leadStrip, seq.length - tailStrip);
              if (pos + seg.length <= bodyEnd && seqEqualsAt(candTokens, pos, seg)) {
                if (dfs(usedMask | (1 << i), pos + seg.length, placedCount + 1)) {
                  memo.set(key, true);
                  return true;
                }
              }
            }
          }
        }
        memo.set(key, false);
        return false;
      };

      if (dfs(0, p, 0)) return true;
    }
  }
  return false;
}


export function validateSleepSemanticPreservation(input: {
  candidateText: string;
  sourceTexts: readonly string[];
  extraGroundingTexts?: readonly string[] | undefined;
  isOwnerProtected: boolean;
  requireAllSourceValues: boolean;
}): { ok: true } | { ok: false; reason: 'value_mismatch' | 'polarity_mismatch' | 'ungrounded' } {
  const { candidateText, sourceTexts, extraGroundingTexts, isOwnerProtected, requireAllSourceValues } = input;

  const allowedValues = new Set(sourceTexts.flatMap(s => extractCriticalValues(s)));
  const candidateValues = extractCriticalValues(candidateText);
  if (candidateValues.some(v => !allowedValues.has(v))) {
    return { ok: false, reason: 'value_mismatch' };
  }
  if (requireAllSourceValues && allowedValues.size > 0) {
    const candidateValueSet = new Set(candidateValues);
    for (const requiredVal of allowedValues) {
      if (!candidateValueSet.has(requiredVal)) {
        return { ok: false, reason: 'value_mismatch' };
      }
    }
  }

  const sourceNegFlags = sourceTexts.map(s => isNegated(extractNegationPolarity(s)));
  const candNegFlag = isNegated(extractNegationPolarity(candidateText));
  const allAff = sourceNegFlags.every(f => !f);
  const allNeg = sourceNegFlags.every(f => f);
  if ((!allAff && !allNeg) || (allAff && candNegFlag) || (allNeg && !candNegFlag)) {
    return { ok: false, reason: 'polarity_mismatch' };
  }

  // Reject grammatical role swaps relative to any source sentence.
  const normCand = normalizeFact(candidateText);
  for (const s of sourceTexts) {
    if (hasRoleSwapAroundPivot(normalizeFact(s), normCand)) {
      return { ok: false, reason: 'polarity_mismatch' };
    }
  }

  const sourceProhibitive = new Set<string>();
  const sourcePermissive = new Set<string>();
  const perSourceProhibitive: Set<string>[] = [];
  for (const s of sourceTexts) {
    const cues = extractCueMatches(s, PROHIBITIVE_CUE_RE);
    perSourceProhibitive.push(cues);
    for (const c of cues) sourceProhibitive.add(c);
    for (const c of extractCueMatches(s, PERMISSIVE_ACTION_CUE_RE)) sourcePermissive.add(c);
  }
  const candProhibitive = extractCueMatches(candidateText, PROHIBITIVE_CUE_RE);
  const candPermissive = extractCueMatches(candidateText, PERMISSIVE_ACTION_CUE_RE);

  // If sources carry prohibitive/restrictive semantics, the candidate must retain prohibitive semantics.
  if (sourceProhibitive.size > 0 && candProhibitive.size === 0) {
    return { ok: false, reason: 'polarity_mismatch' };
  }
  // Never introduce an ungrounded prohibitive cue that did not exist in the sources.
  if (sourceProhibitive.size === 0 && candProhibitive.size > 0) {
    return { ok: false, reason: 'polarity_mismatch' };
  }
  // For owner-protected merges, every source that carries a substantive prohibitive cue must keep at least one.
  if (isOwnerProtected && requireAllSourceValues) {
    for (const srcCues of perSourceProhibitive) {
      if (srcCues.size === 0) continue;
      const substantive = [...srcCues].filter(c => c !== 'only' && c !== '仅限');
      const required = substantive.length > 0 ? substantive : [...srcCues];
      if (!required.some(c => candProhibitive.has(c))) {
        return { ok: false, reason: 'polarity_mismatch' };
      }
    }
  }
  // Never introduce an ungrounded permissive/action-reversal cue (e.g. "leak", "publish", "always", "share").
  for (const cue of candPermissive) {
    if (!sourcePermissive.has(cue)) {
      return { ok: false, reason: 'polarity_mismatch' };
    }
  }

  const grounding = lexicalGroundingStats(candidateText, [...sourceTexts, ...(extraGroundingTexts ?? [])]);
  if (isOwnerProtected) {
    if (grounding.total === 0 || grounding.grounded < grounding.total || grounding.grounded < Math.min(2, grounding.total)) {
      return { ok: false, reason: 'ungrounded' };
    }
    // For owner-protected merges of multiple sources, the merged instruction must be semantically
    // equivalent to the exact conjunction of the sources (zero invented combinations, zero dropped words,
    // zero ungrounded logical connectives, zero cross-clause re-scoping #1).
    if (requireAllSourceValues && sourceTexts.length >= 2) {
      // Reject ungrounded disjunctive/conditional connectives (e.g. changing "and" into "or" / "unless").
      const srcConnectives = new Map<string, number>();
      for (const src of sourceTexts) {
        for (const [k, v] of countRegexMatches(src, LOGICAL_CONNECTIVE_RE)) {
          srcConnectives.set(k, (srcConnectives.get(k) ?? 0) + v);
        }
      }
      for (const [k, v] of countRegexMatches(candidateText, LOGICAL_CONNECTIVE_RE)) {
        if (v > (srcConnectives.get(k) ?? 0)) {
          return { ok: false, reason: 'polarity_mismatch' };
        }
      }

      const splitSources = sourceTexts.map(src => splitPlainTitlePrefix(src));
      const splitCand = splitPlainTitlePrefix(candidateText);
      const fullCandTokens = tokenizeProtectedBody(candidateText);
      const fullSourceSeqs = sourceTexts.map(src => tokenizeProtectedBody(src));
      const bodySourceSeqs = splitSources.map(sp => sp.bodyTokens);

      let validConjunction = false;
      if (splitCand.titleTokens.length > 0) {
        // Candidate has a `Title: Body` prefix: verify title tokens come only from source titles (within multiset)
        // AND body is an exact conjunction of source bodies.
        const srcTitleCounts = new Map<string, number>();
        for (const sp of splitSources) {
          for (const t of sp.titleTokens) srcTitleCounts.set(t, (srcTitleCounts.get(t) ?? 0) + 1);
        }
        const candTitleCounts = new Map<string, number>();
        let titleOk = true;
        for (const t of splitCand.titleTokens) {
          const next = (candTitleCounts.get(t) ?? 0) + 1;
          if (next > (srcTitleCounts.get(t) ?? 0)) {
            titleOk = false;
            break;
          }
          candTitleCounts.set(t, next);
        }
        if (titleOk && isExactProtectedConjunction(splitCand.bodyTokens, bodySourceSeqs)) {
          validConjunction = true;
        }
      }
      if (!validConjunction) {
        validConjunction =
          isExactProtectedConjunction(fullCandTokens, bodySourceSeqs) ||
          isExactProtectedConjunction(fullCandTokens, fullSourceSeqs);
      }
      if (!validConjunction) {
        return { ok: false, reason: 'polarity_mismatch' };
      }
    }
  } else {
    if (grounding.total === 0 || grounding.ratio < 0.72 || grounding.grounded < Math.min(2, grounding.total)) {
      return { ok: false, reason: 'ungrounded' };
    }
  }
  return { ok: true };
}

const MONTH_INDEX: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function formatValidIsoDate(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const PERMANENT_ORIGIN_CUE_RE = new RegExp(
  [
    '\\b(?:born|birthday|birth|founded|established|graduated|married|hired|joined',
    'launched|released|shipped|migrated|decided|approved|signed|created|built',
    'published|adopted|chose|incorporated)\\b',
    '(?:出生|生日|成立|毕业|加入|入职|发布|上线|决定|批准|签署|采用)',
  ].join('|'),
  'iu',
);

const STANDING_OR_OPEN_START_CUE_RE = new RegExp(
  [
    '\\b(?:always|never|every|each|daily|weekly|monthly|yearly|annually|regularly',
    'routinely|permanently|indefinitely|ongoing|continuously|forever|habitually',
    'generally|usually|by\\s+default|starting(?:\\s+on|\\s+from)?|since',
    'beginning(?:\\s+on|\\s+from)?|effective(?:\\s+on|\\s+from)?|as\\s+of|onwards?)\\b',
    '\\bfrom\\s+(?:\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\\w*\\.?\\s+\\d{1,2})\\b',
    '(?:总是|始终|永远|每次|每天|每周|每月|每年|定期|持续|永久|一直|长期|默认|不要|禁止|不得|必须|以来|生效|起开始|自\\d{4}年|从\\d{4}年)',
  ].join('|'),
  'iu',
);

const DATE_TOKEN_SRC =
  '(?:\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}|\\d{4}年\\d{1,2}月\\d{1,2}[日号]|' +
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}|' +
  '(?:q[1-4]\\s+\\d{4}|\\d{4}\\s+q[1-4]))';

// Strict rule/validity endpoint directly governing a date (safe even for behavior/user_profile).
// Note: past-tense `expired on` is deliberately excluded here because it typically describes a past object
// (e.g. "Never disclose the contract that expired on 2025-01-01."), NOT a rule's own active window (#1).
const DIRECT_RULE_ENDPOINT_RE = new RegExp(
  [
    `\\b(?:(?:valid|effective|applies)\\s+(?:until|through|thru)|until|through|thru|ending(?:\\s+on)?|ends(?:\\s+on)?|expires(?:\\s+(?:on|after))?|for\\s+the\\s+week\\s+of)\\s+${DATE_TOKEN_SRC}\\b`,
    `(?:有效期至|截至|截止至|截止到)\\s*${DATE_TOKEN_SRC}`,
    `${DATE_TOKEN_SRC}\\s*(?:为止|到期|截止|结束)`,
  ].join('|'),
  'giu',
);

// Detect whether a matched endpoint sits inside a subordinate/relative clause modifying a noun
// (e.g. "... the contract that expired on 2025-01-01", "... records which end on 2025-01-01",
// "... 2025-01-01 到期的合同") rather than bounding the rule itself (#1).
function hasRuleGoverningEndpoint(fact: string): boolean {
  DIRECT_RULE_ENDPOINT_RE.lastIndex = 0;
  for (const m of fact.matchAll(DIRECT_RULE_ENDPOINT_RE)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const beforeClause = fact.slice(0, start);
    const afterClause = fact.slice(end);
    // Reject CJK attributive modifier `...到期的<noun>` / `...截止的<noun>` / `...结束的<noun>`
    if (/^\s*的/u.test(afterClause)) continue;
    // Check the local clause fragment since the last clause boundary (, ; : ( ) —)
    const localBefore = beforeClause.split(/[,;:()—–]|\band\b/i).at(-1) ?? beforeClause;
    if (/\b(?:that|which|who|whom|whose|where)\b/i.test(localBefore)) continue;
    // Also reject when the endpoint phrase modifies an object noun via `expires/ends` directly after a noun
    // in a prohibitive/permanent directive like "Never share contracts ending on 2025-01-01" without comma/rule subject.
    if (/^(?:ends|ending|expires)\b/i.test(m[0])) {
      const precedesDirectRuleSubject =
        /(?:^|[,;:(]\s*|\b(?:this\s+)?(?:rule|policy|order|freeze|override|exception|restriction|window|pause|ban)\s+)$/i.test(
          beforeClause,
        );
      if (!precedesDirectRuleSubject && (STANDING_OR_OPEN_START_CUE_RE.test(fact) || PROHIBITIVE_CUE_RE.test(fact))) {
        continue;
      }
    }
    return true;
  }
  return false;
}

// Task-level deadline/due date directly governing a date (only for non-standing workstream/world facts).
const DIRECT_TASK_DEADLINE_RE = new RegExp(
  [
    `\\b(?:deadline(?:\\s+(?:is|was|of))?\\s*:?|due(?:\\s+(?:by|on))?)\\s+${DATE_TOKEN_SRC}\\b`,
    `(?:截止日期|截止时间|到期日)(?:是|为|:|：)?\\s*${DATE_TOKEN_SRC}`,
  ].join('|'),
  'iu',
);

// Origin / historical / agreement verbs immediately preceding a date (date describes when something was agreed/created, NOT when a rule expires).
const DATE_ORIGIN_VERB_RE = new RegExp(
  [
    `\\b(?:agreed|decided|signed|created|set|established|adopted|published|announced|mentioned|discussed|reported|born|founded|started|began|effective|since|from)\\s+(?:on\\s+|in\\s+)?${DATE_TOKEN_SRC}\\b`,
    `(?:出生于|成立于|创办于|签订于|达成于|约定于|发布于|创建于|始于|自|从)\\s*${DATE_TOKEN_SRC}`,
  ].join('|'),
  'iu',
);

const BOUNDED_EVENT_CUE_RE = new RegExp(
  [
    '\\b(?:meeting|sync|standup|appointment|flight|trip|conference|summit|interview',
    'presentation|session|workshop|dentist|doctor|reservation|event|dinner|lunch',
    'vacation|pto|out\\s+of\\s+office|ooo|traveling|sprint|freeze|maintenance\\s+window',
    'outage|kickoff|design\\s+review|scheduled\\s+(?:for|on)|happening\\s+on|held\\s+on',
    'takes\\s+place\\s+on|set\\s+for|temporar(?:y|ily))\\b',
    '(?:会议|约会|航班|出差|休假|假期|面试|演示|预约|日程|活动|安排在|定于|维护窗口|临时|暂时)',
  ].join('|'),
  'iu',
);

/**
 * Verify that a fact proposed for sleep expiration has an explicit elapsed endpoint or bounded
 * temporary/scheduled event window relative to `now` (#1, #3).
 * Permanent dated facts (e.g. "Owner was born on 1990-01-01.") AND ongoing dated rules
 * (e.g. "Always review release notes starting 2025-01-01.") are strictly rejected.
 */
export function isFactDemonstrablyElapsed(
  fact: string,
  validFrom: number,
  now: number,
  factType?: 'world' | 'user_profile' | 'behavior' | 'workstream',
): boolean {
  const hasDirectRuleEndpoint = hasRuleGoverningEndpoint(fact);
  const hasDirectTaskDeadline = DIRECT_TASK_DEADLINE_RE.test(fact);
  const isStandingOrPermanent = PERMANENT_ORIGIN_CUE_RE.test(fact) || STANDING_OR_OPEN_START_CUE_RE.test(fact);
  if (isStandingOrPermanent && !hasDirectRuleEndpoint) {
    return false;
  }

  const today = localDay(now).date;
  const explicitDates: string[] = [];

  for (const m of fact.matchAll(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/g)) {
    const iso = formatValidIsoDate(Number(m[1]), Number(m[2]), Number(m[3]));
    if (iso) explicitDates.push(iso);
  }
  for (const m of fact.matchAll(/(\d{4})年(\d{1,2})月(\d{1,2})[日号]/gu)) {
    const iso = formatValidIsoDate(Number(m[1]), Number(m[2]), Number(m[3]));
    if (iso) explicitDates.push(iso);
  }
  for (const m of fact.matchAll(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/gi,
  )) {
    const month = MONTH_INDEX[m[1]!.toLowerCase()];
    if (month) {
      const iso = formatValidIsoDate(Number(m[3]), month, Number(m[2]));
      if (iso) explicitDates.push(iso);
    }
  }
  // Quarter bounds like "Q1 2025" or "2025 Q4" -> end date of that quarter.
  for (const m of fact.matchAll(/\b(?:q([1-4])\s+(\d{4})|(\d{4})\s+q([1-4]))\b/gi)) {
    const q = Number(m[1] ?? m[4]);
    const y = Number(m[2] ?? m[3]);
    const endMonth = q * 3;
    const endDay = endMonth === 3 || endMonth === 12 ? 31 : 30;
    const iso = formatValidIsoDate(y, endMonth, endDay);
    if (iso) explicitDates.push(iso);
  }

  if (explicitDates.length > 0) {
    const latest = explicitDates.sort().at(-1)!;
    if (latest >= today) return false;
    if (factType === 'behavior' || factType === 'user_profile') {
      if (hasDirectRuleEndpoint) return true;
      if (DATE_ORIGIN_VERB_RE.test(fact)) return false;
      return /\b(?:temporar(?:y|ily)|vacation|pto|out\s+of\s+office|ooo|traveling)\b|(?:临时|暂时|休假|出差)/iu.test(fact);
    }
    if (hasDirectRuleEndpoint || hasDirectTaskDeadline) return true;
    if (DATE_ORIGIN_VERB_RE.test(fact)) return false;
    return BOUNDED_EVENT_CUE_RE.test(fact);
  }

  const elapsedMs = now - validFrom;
  if (elapsedMs <= 0) return false;
  if (/\b(?:today|tonight|this\s+(?:morning|afternoon|evening))\b|(?:今天|今日|今晚)/iu.test(fact)) {
    return elapsedMs >= DAY_MS;
  }
  if (/\btomorrow\b|明天/iu.test(fact)) {
    return elapsedMs >= 2 * DAY_MS;
  }
  if (
    /\b(?:this\s+(?:week|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|on\s+vacation|out\s+of\s+office|currently\s+traveling)\b|(?:本周|这周|出差|休假)/iu.test(
      fact,
    )
  ) {
    return elapsedMs >= 7 * DAY_MS;
  }
  if (/\bnext\s+week\b|下周/iu.test(fact)) {
    return elapsedMs >= 14 * DAY_MS;
  }
  if (/\b(?:this\s+month|temporar(?:y|ily))\b|(?:本月|暂时|临时)/iu.test(fact)) {
    return elapsedMs >= 31 * DAY_MS;
  }

  return false;
}

/**
 * Trim or partition typed sleep candidates so the model call ALWAYS fits `budgetTokens` instead of
 * silently skipping the entire pass, returning any unprocessed record paths AND per-record fact cursors
 * for durable progress across sleep nights (#22).
 */
export function trimTypedCandidatesToBudget(
  candidates: {
    records: readonly TypedConsolidationCandidateRecord[];
    legacyNodes: readonly TypedConsolidationLegacyNode[];
    overflowRecordPaths?: readonly string[] | undefined;
    factHasMoreByPath?: Readonly<Record<string, boolean>> | undefined;
  },
  budgetTokens: number,
  formatInput: (batch: {
    typedRecords: readonly TypedConsolidationCandidateRecord[];
    legacyNodes: readonly TypedConsolidationLegacyNode[];
  }) => string,
  previousFactCursors?: Readonly<Record<string, TypedSleepFactCursor>> | undefined,
): {
  records: TypedConsolidationCandidateRecord[];
  legacyNodes: TypedConsolidationLegacyNode[];
  deferredPaths: string[];
  factCursors: Record<string, TypedSleepFactCursor>;
} {
  const selectedRecords: TypedConsolidationCandidateRecord[] = [];
  const selectedLegacy: TypedConsolidationLegacyNode[] = [];
  const deferredSet = new Set<string>();
  const factCursors: Record<string, TypedSleepFactCursor> = {};
  const hasMoreByPath = candidates.factHasMoreByPath ?? {};

  const stripCursorFields = (
    recs: readonly TypedConsolidationCandidateRecord[],
  ): TypedConsolidationCandidateRecord[] =>
    recs.map(r => ({
      ...r,
      facts: r.facts.map(({ validFrom: _vf, ...rest }) => rest as TypedConsolidationCandidateRecord['facts'][number]),
    }));

  const fits = (
    recs: readonly TypedConsolidationCandidateRecord[],
    legacy: readonly TypedConsolidationLegacyNode[],
  ): boolean =>
    estimateTokens(formatInput({ typedRecords: stripCursorFields(recs), legacyNodes: legacy })) <= budgetTokens;

  for (const rec of candidates.records) {
    if (selectedRecords.length >= 8) {
      deferredSet.add(rec.path);
      if (previousFactCursors?.[rec.path]) factCursors[rec.path] = previousFactCursors[rec.path]!;
      continue;
    }
    if (fits([...selectedRecords, rec], selectedLegacy)) {
      selectedRecords.push(rec);
      if (hasMoreByPath[rec.path] && rec.facts.length > 0) {
        const last = rec.facts.at(-1)!;
        deferredSet.add(rec.path);
        factCursors[rec.path] = { validFrom: last.validFrom, id: last.id };
      }
      continue;
    }
    // If the record is too dense on its own (or partially fits), trim its facts slice so it can still consolidate!
    let trimmed: TypedConsolidationCandidateRecord | null = null;
    let hi = rec.facts.length - 1;
    let lo = 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const attempt: TypedConsolidationCandidateRecord = { ...rec, facts: rec.facts.slice(0, mid) };
      if (fits([...selectedRecords, attempt], selectedLegacy)) {
        trimmed = attempt;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (trimmed) {
      selectedRecords.push(trimmed);
      const last = trimmed.facts.at(-1)!;
      deferredSet.add(rec.path);
      factCursors[rec.path] = { validFrom: last.validFrom, id: last.id };
    } else {
      deferredSet.add(rec.path);
      if (previousFactCursors?.[rec.path]) factCursors[rec.path] = previousFactCursors[rec.path]!;
    }
  }

  for (const extraPath of candidates.overflowRecordPaths ?? []) {
    deferredSet.add(extraPath);
    if (previousFactCursors?.[extraPath]) factCursors[extraPath] = previousFactCursors[extraPath]!;
  }

  for (const node of candidates.legacyNodes) {
    if (fits(selectedRecords, [...selectedLegacy, node])) {
      selectedLegacy.push(node);
    }
  }

  return {
    records: selectedRecords,
    legacyNodes: selectedLegacy,
    deferredPaths: [...deferredSet],
    factCursors,
  };
}
