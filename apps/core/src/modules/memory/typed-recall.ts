import type { SQLInputValue } from 'node:sqlite';
import { estimateTokens } from '../../runtime/mind-tokens.js';
import { bigrams } from './typed-normalize.js';
import type { MemoryStore } from './store.js';
import type {
  TypedFactProvenance,
  TypedFactRow,
  TypedFactSource,
  TypedFactStatus,
  TypedMemoryType,
  TypedRecordRow,
  WorldEntityKind,
  WorkstreamLifecycleStatus,
} from './typed.js';

export const TYPED_MEMORY_TOKEN_BUDGET = 1_600;
export const MAX_TYPED_MEMORY_CHARS = 6_400;
const BEHAVIOR_TOKEN_BUDGET = 600;
const PROFILE_TOKEN_BUDGET = 500;

const QUERY_STOPWORDS = new Set([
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
  'it',
  'and',
  'or',
]);

export type TypedRecordView = {
  path: string;
  type: TypedMemoryType;
  slug: string;
  name: string;
  entityKind: WorldEntityKind | null;
  aliases: string[];
  goal: string | null;
  lifecycleStatus: WorkstreamLifecycleStatus;
  summary: string | null;
  activeFactCount: number;
  createdAt: string;
  updatedAt: string;
};

export type TypedFactView = {
  id: string;
  recordPath: string;
  type: TypedMemoryType;
  fact: string;
  date: string;
  status: TypedFactStatus;
  validFrom: string;
  validUntil: string | null;
  supersededBy: string | null;
  provenanceOrigin: TypedFactProvenance;
  source: TypedFactSource;
  confidence: number;
  scope: string | null;
  forgetReason: string | null;
};

export type TypedRecallHit = {
  id: string;
  date: string;
  type: TypedMemoryType;
  recordPath: string;
  recordName: string;
  fact: string;
  status: TypedFactStatus;
  validFrom: string;
  validUntil: string | null;
  provenanceOrigin: TypedFactProvenance;
  source: TypedFactSource;
  confidence: number;
  score: number;
};

export type TypedRecallInput = {
  query?: string | undefined;
  path?: string | undefined;
  type?: TypedMemoryType | undefined;
  within?: string | undefined;
  after?: string | undefined;
  before?: string | undefined;
  limit?: number | undefined;
  includeHistorical?: boolean | undefined;
};

export type TypedRecallOutput = {
  record: TypedRecordView | null;
  hits: TypedRecallHit[];
};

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

function parseJsonStringArray(raw: unknown): string[] {
  try {
    const parsed = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function toTypedRecordView(row: TypedRecordRow, activeFactCount: number): TypedRecordView {
  return {
    path: row.path,
    type: row.type,
    slug: row.slug,
    name: row.name,
    entityKind: row.entity_kind,
    aliases: parseJsonStringArray(row.aliases),
    goal: row.goal,
    lifecycleStatus: row.lifecycle_status,
    summary: row.summary,
    activeFactCount,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export function toTypedFactView(row: TypedFactRow): TypedFactView {
  return {
    id: row.id,
    recordPath: row.record_path,
    type: row.type,
    fact: row.fact,
    date: row.fact_date,
    status: row.status,
    validFrom: new Date(row.valid_from).toISOString(),
    validUntil: row.valid_until !== null ? new Date(row.valid_until).toISOString() : null,
    supersededBy: row.superseded_by,
    provenanceOrigin: row.provenance_origin,
    source: row.source,
    confidence: row.confidence,
    scope: row.scope,
    forgetReason: row.forget_reason,
  };
}

function toTypedRecallHit(row: TypedFactRow & { record_name: string }, score: number): TypedRecallHit {
  return {
    id: row.id,
    date: row.fact_date,
    type: row.type,
    recordPath: row.record_path,
    recordName: row.record_name,
    fact: row.fact,
    status: row.status,
    validFrom: new Date(row.valid_from).toISOString(),
    validUntil: row.valid_until !== null ? new Date(row.valid_until).toISOString() : null,
    provenanceOrigin: row.provenance_origin,
    source: row.source,
    confidence: row.confidence,
    score: Math.round(score * 1000) / 1000,
  };
}

type DateBound = { kind: 'date'; date: string } | { kind: 'ts'; ts: number };

function isValidCalendarDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Strict calendar date / ISO-8601 timestamp validation (#27). */
export function parseDateBound(
  raw: string | undefined,
): { ok: true; bound: DateBound | null } | { ok: false; reason: 'invalid_date_bound' } {
  if (raw === undefined) return { ok: true, bound: null };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: 'invalid_date_bound' };
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    if (!isValidCalendarDate(Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3]))) {
      return { ok: false, reason: 'invalid_date_bound' };
    }
    return { ok: true, bound: { kind: 'date', date: trimmed } };
  }
  const isoTs = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/.exec(trimmed);
  if (isoTs) {
    if (!isValidCalendarDate(Number(isoTs[1]), Number(isoTs[2]), Number(isoTs[3]))) {
      return { ok: false, reason: 'invalid_date_bound' };
    }
    const ts = Date.parse(trimmed);
    if (Number.isFinite(ts)) return { ok: true, bound: { kind: 'ts', ts } };
  }
  return { ok: false, reason: 'invalid_date_bound' };
}

type ParsedQuery = {
  wordTokens: string[];
  ftsTerms: string[];
  biTerms: string[];
  rawIdTerms: string[];
  allScoringTerms: string[];
  needsSubstringFallback: boolean;
};

function tokenizeTextForScoring(text: string): Set<string> {
  const folded = text.normalize('NFKC').toLocaleLowerCase('en');
  const out = new Set<string>();
  for (const m of folded.matchAll(/[\p{L}\p{N}]+(?:[._:/#-][\p{L}\p{N}]+)*/gu)) {
    const tok = m[0];
    out.add(tok);
    if (/[._:/#-]/.test(tok)) {
      for (const part of tok.split(/[._:/#-]+/)) {
        if (part) out.add(part);
      }
    }
  }
  const bi = bigrams(folded);
  if (bi) {
    for (const b of bi.split(' ')) {
      if (b) out.add(b);
    }
  }
  for (let i = 0; i < folded.length; ) {
    const cp = folded.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    if (isCjkCodePoint(cp)) {
      out.add(step === 1 ? folded[i]! : folded.slice(i, i + 2));
    }
    i += step;
  }
  return out;
}

function parseRecallQuery(rawQuery: string): ParsedQuery {
  const normalized = rawQuery.normalize('NFKC').trim();
  const wordTokensSet = new Set<string>();
  const ftsTermsSet = new Set<string>();
  const rawIdTermsSet = new Set<string>();
  let needsSubstringFallback = false;

  for (const m of normalized.matchAll(/[\p{L}\p{N}]+(?:[._:/#-][\p{L}\p{N}]+)*/gu)) {
    const orig = m[0];
    const lower = orig.toLocaleLowerCase('en');
    const chars = [...lower];
    const isPureCjk = chars.every(ch => isCjkCodePoint(ch.codePointAt(0)!));
    if (isPureCjk) {
      if (chars.length < 2) {
        rawIdTermsSet.add(lower);
        needsSubstringFallback = true;
      }
      continue;
    }

    const hasPunctOrDigit = /[\d._:/#-]/.test(orig);
    const isUpperAbbrev = orig.length >= 2 && orig.length <= 6 && /^[A-Z][A-Z0-9]*$/.test(orig);
    const isShort = chars.length <= 3;

    if (isShort || hasPunctOrDigit || isUpperAbbrev) {
      rawIdTermsSet.add(lower);
      needsSubstringFallback = true;
    }

    wordTokensSet.add(lower);
    for (const part of lower.split(/[._:/#-]+/)) {
      if ([...part].length >= 2 && !QUERY_STOPWORDS.has(part)) {
        ftsTermsSet.add(part);
      }
    }
  }

  const nonStopWords = [...wordTokensSet].filter(t => !QUERY_STOPWORDS.has(t));
  const wordTokens = nonStopWords.length ? nonStopWords : [...wordTokensSet];

  const biStr = bigrams(normalized.toLocaleLowerCase('en'));
  const biTerms = biStr ? biStr.split(' ').filter(Boolean) : [];

  const allScoringTerms = [...new Set([...wordTokens, ...biTerms, ...rawIdTermsSet])];
  return {
    wordTokens,
    ftsTerms: [...ftsTermsSet],
    biTerms,
    rawIdTerms: [...rawIdTermsSet],
    allScoringTerms,
    needsSubstringFallback,
  };
}

function buildFilterSql(
  input: TypedRecallInput,
  afterBound: DateBound | null,
  beforeBound: DateBound | null,
  includeHistorical: boolean,
  isChild: boolean,
): { where: string[]; values: SQLInputValue[] } {
  const where: string[] = [];
  const values: SQLInputValue[] = [];

  if (!includeHistorical) {
    where.push("f.status = 'active'");
  }
  if (isChild) {
    where.push("f.type <> 'user_profile'");
  }
  if (input.type) {
    where.push('f.type = ?');
    values.push(input.type);
  }
  if (input.within) {
    const prefix = input.within.trim().replace(/\/+$/, '');
    if (prefix) {
      const escaped = prefix.replace(/[\\%_]/g, '\\$&');
      where.push("(f.record_path = ? OR f.record_path LIKE ? ESCAPE '\\')");
      values.push(prefix, `${escaped}/%`);
    }
  }
  if (afterBound) {
    if (afterBound.kind === 'date') {
      where.push('f.fact_date >= ?');
      values.push(afterBound.date);
    } else {
      where.push('f.valid_from >= ?');
      values.push(afterBound.ts);
    }
  }
  if (beforeBound) {
    if (beforeBound.kind === 'date') {
      where.push('f.fact_date <= ?');
      values.push(beforeBound.date);
    } else {
      where.push('f.valid_from <= ?');
      values.push(beforeBound.ts);
    }
  }
  return { where, values };
}

type FactWithRecordMeta = TypedFactRow & {
  record_name: string;
  record_aliases: string;
};

function computeEligibleTermStats(
  store: MemoryStore,
  parsed: ParsedQuery,
  includeHistorical: boolean,
  isChild: boolean,
): { totalDocs: number; dfByTerm: Map<string, number>; idfMap: Map<string, number> } {
  const eligClauses: string[] = [];
  if (!includeHistorical) eligClauses.push("f.status = 'active'");
  if (isChild) eligClauses.push("f.type <> 'user_profile'");
  const eligSql = eligClauses.length ? eligClauses.join(' AND ') : '1=1';

  const totalDocs = Math.max(
    1,
    Number(store.db.prepare(`SELECT count(*) AS n FROM memory_facts f WHERE ${eligSql}`).get()?.n ?? 1),
  );

  // Compute document frequency strictly over eligible documents (never polluted by forgotten/superseded rows!) (#26).
  const ftsDfStmt = store.db.prepare(
    `SELECT count(DISTINCT f.rowid) AS n
     FROM memory_facts_fts
     JOIN memory_facts f ON f.rowid = memory_facts_fts.rowid
     WHERE memory_facts_fts MATCH ? AND ${eligSql}`,
  );
  const biDfStmt = store.db.prepare(
    `SELECT count(DISTINCT f.rowid) AS n
     FROM memory_facts_bi
     JOIN memory_facts f ON f.rowid = memory_facts_bi.rowid
     WHERE memory_facts_bi MATCH ? AND ${eligSql}`,
  );
  const subDfStmt = store.db.prepare(
    `SELECT count(*) AS n
     FROM memory_facts f
     JOIN memory_records r ON r.path = f.record_path
     WHERE ${eligSql}
       AND instr(lower(r.path || ' ' || r.name || ' ' || r.aliases || ' ' || f.fact), lower(?)) > 0`,
  );

  const biSet = new Set(parsed.biTerms);
  const dfByTerm = new Map<string, number>();
  const idfMap = new Map<string, number>();

  for (const term of parsed.allScoringTerms) {
    let df = 0;
    const escaped = `"${term.replaceAll('"', '""')}"`;
    if (biSet.has(term)) {
      df = Number(biDfStmt.get(escaped)?.n ?? 0);
    } else if (!/[._:/#-]/.test(term) && [...term].length >= 2) {
      df = Number(ftsDfStmt.get(escaped)?.n ?? 0);
    }
    if (df === 0) {
      df = Number(subDfStmt.get(term)?.n ?? 0);
    }
    dfByTerm.set(term, df);
    const clampedDf = Math.min(df, totalDocs);
    const idf = Math.log(1 + (totalDocs - clampedDf + 0.5) / (clampedDf + 0.5));
    idfMap.set(term, idf);
  }

  return { totalDocs, dfByTerm, idfMap };
}

function scoreAndSortCandidates(
  candidates: readonly FactWithRecordMeta[],
  parsed: ParsedQuery,
  idfMap: ReadonlyMap<string, number>,
  limit: number,
): TypedRecallHit[] {
  if (!candidates.length) return [];

  const scored: {
    row: FactWithRecordMeta;
    score: number;
    exactMatched: number;
    distinctMatched: number;
  }[] = [];

  for (const row of candidates) {
    const factTokens = tokenizeTextForScoring(row.fact);
    for (const storedTok of parseJsonStringArray(row.tokens_json)) {
      factTokens.add(storedTok);
    }
    const metaText = `${row.record_path} ${row.record_name} ${row.record_aliases}`;
    const metaTokens = tokenizeTextForScoring(metaText);
    const factLower = row.fact.normalize('NFKC').toLocaleLowerCase('en');
    const metaLower = metaText.normalize('NFKC').toLocaleLowerCase('en');

    let exactScore = 0;
    let substringScore = 0;
    let substringBonus = 0;
    const exactMatchedTerms = new Set<string>();
    const matchedTerms = new Set<string>();

    const rawIdSet = new Set(parsed.rawIdTerms);
    for (const term of parsed.allScoringTerms) {
      const idf = idfMap.get(term) ?? 1;
      const exactFact = factTokens.has(term);
      const exactMeta = metaTokens.has(term);
      if (exactFact || exactMeta) {
        if (exactFact) exactScore += idf;
        if (exactMeta) exactScore += 1.25 * idf;
        // ADR-0034 §4.2 exact identifier / short-term bonus (+1.5 per exact matched raw ID/short term).
        if (rawIdSet.has(term)) {
          exactScore += 1.5;
        }
        exactMatchedTerms.add(term);
        matchedTerms.add(term);
        continue;
      }
      // Substring-only fallback (e.g. `ui` in `SwiftUI`, `q4` in `TeamQ4`, `cto` in `PlatformCTO`):
      // tracked separately from exact coverage and strictly capped below a single exact fact match (1.0 * idf).
      const subFact = factLower.includes(term);
      const subMeta = metaLower.includes(term);
      if (subFact || subMeta) {
        const subWeight = subFact && subMeta ? 0.55 : subMeta ? 0.45 : 0.35;
        substringScore += subWeight * idf;
        if (rawIdSet.has(term)) {
          substringBonus += 0.35;
        }
        matchedTerms.add(term);
      }
    }

    const score = exactScore + substringScore + Math.min(substringBonus, 0.7);
    if (score <= 0) continue;
    scored.push({
      row,
      score,
      exactMatched: exactMatchedTerms.size,
      distinctMatched: matchedTerms.size,
    });
  }

  scored.sort(
    (a, b) =>
      Number(b.exactMatched > 0) - Number(a.exactMatched > 0) ||
      b.score - a.score ||
      b.distinctMatched - a.distinctMatched ||
      b.row.valid_from - a.row.valid_from ||
      a.row.record_path.localeCompare(b.row.record_path) ||
      a.row.id.localeCompare(b.row.id),
  );

  return scored.slice(0, limit).map(item => toTypedRecallHit(item.row, item.score));
}

export function recallTyped(
  store: MemoryStore,
  input: TypedRecallInput,
  options?: { isChild?: boolean | undefined },
): TypedRecallOutput {
  const isChild = Boolean(options?.isChild);
  const limit = Math.max(1, Math.min(100, Math.trunc(input.limit ?? 20)));
  const trimmedPath = input.path?.trim() ?? '';
  const trimmedQuery = input.query?.trim() ?? '';

  // Enforce required query-or-path contract (#27).
  if (!trimmedPath && !trimmedQuery) {
    throw new Error('query_or_path_required');
  }

  // Validate calendar dates / ISO bounds strictly (#27).
  const afterParsed = parseDateBound(input.after);
  if (!afterParsed.ok) throw new Error(afterParsed.reason);
  const beforeParsed = parseDateBound(input.before);
  if (!beforeParsed.ok) throw new Error(beforeParsed.reason);

  // ADR-0034 historical `before` semantics (#27): supplying `before` reveals historical facts unless
  // `includeHistorical: false` is explicitly specified.
  const includeHistorical = input.includeHistorical ?? beforeParsed.bound !== null;

  // 1. Open-by-path mode
  if (trimmedPath) {
    if (isChild && trimmedPath.startsWith('user_profile')) {
      return { record: null, hits: [] };
    }
    const recordRow = store.db.prepare('SELECT * FROM memory_records WHERE path = ?').get(trimmedPath) as
      | TypedRecordRow
      | undefined;
    if (!recordRow) return { record: null, hits: [] };
    if (isChild && recordRow.type === 'user_profile') return { record: null, hits: [] };

    const activeCount = Number(
      store.db
        .prepare("SELECT count(*) AS n FROM memory_facts WHERE record_path = ? AND status = 'active'")
        .get(trimmedPath)?.n ?? 0,
    );
    const record = toTypedRecordView(recordRow, activeCount);

    const { where, values } = buildFilterSql(
      { ...input, type: undefined, within: undefined },
      afterParsed.bound,
      beforeParsed.bound,
      includeHistorical,
      isChild,
    );
    where.unshift('f.record_path = ?');
    values.unshift(trimmedPath);

    const rows = store.db
      .prepare(
        `SELECT f.*, r.name AS record_name, r.aliases AS record_aliases
         FROM memory_facts f
         JOIN memory_records r ON r.path = f.record_path
         WHERE ${where.join(' AND ')}
         ORDER BY CASE WHEN f.status='active' THEN 0 ELSE 1 END, f.valid_from DESC, f.id ASC`,
      )
      .all(...values) as FactWithRecordMeta[];

    if (trimmedQuery) {
      const parsed = parseRecallQuery(trimmedQuery);
      const { idfMap } = computeEligibleTermStats(store, parsed, includeHistorical, isChild);
      const hits = scoreAndSortCandidates(rows, parsed, idfMap, limit);
      return { record, hits };
    }
    return {
      record,
      hits: rows.slice(0, limit).map(row => toTypedRecallHit(row, 1)),
    };
  }

  // 2. Query mode (with optional filters)
  const { where, values } = buildFilterSql(input, afterParsed.bound, beforeParsed.bound, includeHistorical, isChild);
  const parsed = parseRecallQuery(trimmedQuery);
  if (!parsed.allScoringTerms.length) {
    return { record: null, hits: [] };
  }

  const { dfByTerm, idfMap } = computeEligibleTermStats(store, parsed, includeHistorical, isChild);

  const candidateById = new Map<string, FactWithRecordMeta>();
  const addRows = (rows: readonly FactWithRecordMeta[]) => {
    for (const row of rows) {
      if (!candidateById.has(row.id)) candidateById.set(row.id, row);
    }
  };

  const extraWhere = where.length ? `AND ${where.join(' AND ')}` : '';
  // Candidate retrieval caps are intentionally independent of requested `limit` (1..100) so `limit: 1`
  // is always an exact prefix of `limit: 20` and never drops stronger older matches (#19).
  const ftsLimit = 10_000;
  const ftsAndLimit = 10_000;
  const ftsPerTermLimit = 5_000;

  if (parsed.ftsTerms.length) {
    const ftsStmt = store.db.prepare(
      `SELECT f.*, r.name AS record_name, r.aliases AS record_aliases
       FROM memory_facts_fts
       JOIN memory_facts f ON f.rowid = memory_facts_fts.rowid
       JOIN memory_records r ON r.path = f.record_path
       WHERE memory_facts_fts MATCH ? ${extraWhere}
       ORDER BY bm25(memory_facts_fts, 2.0, 2.0, 1.5, 1.0), f.valid_from DESC, f.id ASC
       LIMIT ?`,
    );

    const ftsAndTerms = parsed.ftsTerms.slice(0, 8).map(t => `"${t.replaceAll('"', '""')}"`);
    const ftsOrTerms = parsed.ftsTerms.slice(0, 24).map(t => `"${t.replaceAll('"', '""')}"`);
    const andExpr = ftsAndTerms.join(' AND ');
    const matchExpr = ftsOrTerms.join(' OR ');

    // Dedicated high-specificity exact-token FTS pools so exact metadata+fact matches are never
    // crowded out by thousands of newer substring-metadata or fact-only distractors (#23).
    const metaAndExpr = `{record_path record_name record_aliases} : (${andExpr})`;
    const factAndExpr = `fact : (${andExpr})`;
    addRows(ftsStmt.all(`(${metaAndExpr}) AND (${factAndExpr})`, ...values, ftsAndLimit) as FactWithRecordMeta[]);
    addRows(ftsStmt.all(metaAndExpr, ...values, ftsAndLimit) as FactWithRecordMeta[]);
    if (parsed.ftsTerms.length >= 2) {
      addRows(
        ftsStmt.all(`{record_path record_name record_aliases} : (${matchExpr})`, ...values, ftsPerTermLimit) as FactWithRecordMeta[],
      );
      addRows(ftsStmt.all(andExpr, ...values, ftsAndLimit) as FactWithRecordMeta[]);
    }
    addRows(ftsStmt.all(matchExpr, ...values, ftsLimit) as FactWithRecordMeta[]);

    // Also fetch top candidates specifically for the rarest active-eligible terms so a high-frequency
    // generic term or historical-dominated BM25 can never crowd out a rare distinctive match (#26).
    if (parsed.ftsTerms.length > 1) {
      const rarestFts = [...parsed.ftsTerms]
        .sort((a, b) => (dfByTerm.get(a) ?? Number.MAX_SAFE_INTEGER) - (dfByTerm.get(b) ?? Number.MAX_SAFE_INTEGER))
        .slice(0, 4);
      for (const term of rarestFts) {
        const expr = `"${term.replaceAll('"', '""')}"`;
        addRows(ftsStmt.all(`{record_path record_name record_aliases} : ${expr}`, ...values, ftsPerTermLimit) as FactWithRecordMeta[]);
        addRows(ftsStmt.all(expr, ...values, ftsPerTermLimit) as FactWithRecordMeta[]);
      }
    }
  }

  if (parsed.biTerms.length) {
    const biStmt = store.db.prepare(
      `SELECT f.*, r.name AS record_name, r.aliases AS record_aliases
       FROM memory_facts_bi
       JOIN memory_facts f ON f.rowid = memory_facts_bi.rowid
       JOIN memory_records r ON r.path = f.record_path
       WHERE memory_facts_bi MATCH ? ${extraWhere}
       ORDER BY bm25(memory_facts_bi, 2.0, 1.0), f.valid_from DESC, f.id ASC
       LIMIT ?`,
    );
    const biAndTerms = parsed.biTerms.slice(0, 8).map(t => `"${t.replaceAll('"', '""')}"`);
    const biOrTerms = parsed.biTerms.slice(0, 24).map(t => `"${t.replaceAll('"', '""')}"`);
    const biAndExpr = biAndTerms.join(' AND ');
    const matchExpr = biOrTerms.join(' OR ');
    addRows(
      biStmt.all(`(record_meta : (${biAndExpr})) AND (fact_bi : (${biAndExpr}))`, ...values, ftsAndLimit) as FactWithRecordMeta[],
    );
    addRows(biStmt.all(`record_meta : (${biAndExpr})`, ...values, ftsAndLimit) as FactWithRecordMeta[]);
    addRows(biStmt.all(matchExpr, ...values, ftsLimit) as FactWithRecordMeta[]);

    if (parsed.biTerms.length > 1) {
      const rarestBi = [...parsed.biTerms]
        .sort((a, b) => (dfByTerm.get(a) ?? Number.MAX_SAFE_INTEGER) - (dfByTerm.get(b) ?? Number.MAX_SAFE_INTEGER))
        .slice(0, 4);
      for (const term of rarestBi) {
        const expr = `"${term.replaceAll('"', '""')}"`;
        addRows(biStmt.all(`record_meta : ${expr}`, ...values, ftsPerTermLimit) as FactWithRecordMeta[]);
        addRows(biStmt.all(expr, ...values, ftsPerTermLimit) as FactWithRecordMeta[]);
      }
    }
  }

  // Case-insensitive substring fallback whenever short/ID/abbrev terms are present, FTS pool is small,
  // or any query term had zero exact FTS hits (e.g. lowercase `cto` inside `PlatformCTO`) (#19, #25).
  const hasZeroFtsTerm = parsed.ftsTerms.some(t => {
    const escaped = `"${t.replaceAll('"', '""')}"`;
    const n = Number(
      store.db
        .prepare('SELECT count(DISTINCT rowid) AS n FROM memory_facts_fts WHERE memory_facts_fts MATCH ?')
        .get(escaped)?.n ?? 0,
    );
    return n === 0;
  });

  if (parsed.needsSubstringFallback || candidateById.size < 100 || hasZeroFtsTerm) {
    // Retrieve substring candidates PER DISTINCTIVE TERM (rarest active-eligible terms first) so high-frequency
    // generic terms never crowd out older rare substring matches before scoring (#21).
    const fallbackTerms = [...new Set([...parsed.rawIdTerms, ...parsed.wordTokens, ...parsed.biTerms])]
      .sort((a, b) => (dfByTerm.get(a) ?? Number.MAX_SAFE_INTEGER) - (dfByTerm.get(b) ?? Number.MAX_SAFE_INTEGER))
      .slice(0, 16);
    if (fallbackTerms.length) {
      const metaHaystack = "lower(r.path || ' ' || r.name || ' ' || r.aliases)";
      const factHaystack = 'lower(f.fact)';
      const delimMeta =
        `' ' || replace(replace(replace(replace(replace(replace(${metaHaystack}, '/', ' '), '-', ' '), '_', ' '), '"', ' '), '[', ' '), ']', ' ') || ' '`;
      const delimFact =
        `' ' || replace(replace(replace(replace(${factHaystack}, '.', ' '), ',', ' '), ':', ' '), ';', ' ') || ' '`;
      const haystack = "lower(r.path || ' ' || r.name || ' ' || r.aliases || ' ' || f.fact)";
      const perTermLimit = 10_000;

      // #19, #20 & #23: Rank conjunctive (AND) substring candidates by exact-boundary + metadata+fact
      // match richness BEFORE recency, so exact matches are never crowded out by newer substring distractors.
      if (fallbackTerms.length >= 2) {
        const conjTerms = fallbackTerms.slice(0, 6);
        const allConjConds = conjTerms.map(() => `instr(${haystack}, lower(?)) > 0`).join(' AND ');
        const allConjWhere = where.length ? `WHERE ${allConjConds} AND ${where.join(' AND ')}` : `WHERE ${allConjConds}`;
        const richnessExpr = conjTerms
          .map(
            () =>
              `(CASE WHEN instr(${delimMeta}, ' ' || lower(?) || ' ') > 0 THEN 8 WHEN instr(${metaHaystack}, lower(?)) > 0 THEN 2 ELSE 0 END + ` +
              `CASE WHEN instr(${delimFact}, ' ' || lower(?) || ' ') > 0 THEN 6 WHEN instr(${factHaystack}, lower(?)) > 0 THEN 1 ELSE 0 END)`,
          )
          .join(' + ');
        const richnessParams = conjTerms.flatMap(t => [t, t, t, t]);
        const allConjRows = store.db
          .prepare(
            `SELECT f.*, r.name AS record_name, r.aliases AS record_aliases
             FROM memory_facts f
             JOIN memory_records r ON r.path = f.record_path
             ${allConjWhere}
             ORDER BY (${richnessExpr}) DESC, f.valid_from DESC, f.id ASC
             LIMIT ?`,
          )
          .all(...conjTerms, ...values, ...richnessParams, perTermLimit) as FactWithRecordMeta[];
        addRows(allConjRows);

        if (conjTerms.length >= 3 && allConjRows.length < 100) {
          const pairWhere = where.length
            ? `WHERE instr(${haystack}, lower(?)) > 0 AND instr(${haystack}, lower(?)) > 0 AND ${where.join(' AND ')}`
            : `WHERE instr(${haystack}, lower(?)) > 0 AND instr(${haystack}, lower(?)) > 0`;
          const pairRichness =
            `(CASE WHEN instr(${metaHaystack}, lower(?)) > 0 THEN 2 ELSE 0 END + CASE WHEN instr(${factHaystack}, lower(?)) > 0 THEN 1 ELSE 0 END + ` +
            `CASE WHEN instr(${metaHaystack}, lower(?)) > 0 THEN 2 ELSE 0 END + CASE WHEN instr(${factHaystack}, lower(?)) > 0 THEN 1 ELSE 0 END)`;
          const pairStmt = store.db.prepare(
            `SELECT f.*, r.name AS record_name, r.aliases AS record_aliases
             FROM memory_facts f
             JOIN memory_records r ON r.path = f.record_path
             ${pairWhere}
             ORDER BY (${pairRichness}) DESC, f.valid_from DESC, f.id ASC
             LIMIT ?`,
          );
          let pairsRun = 0;
          for (let i = 0; i < conjTerms.length && pairsRun < 6; i++) {
            for (let j = i + 1; j < conjTerms.length && pairsRun < 6; j++) {
              const t1 = conjTerms[i]!;
              const t2 = conjTerms[j]!;
              addRows(pairStmt.all(t1, t2, ...values, t1, t1, t2, t2, perTermLimit) as FactWithRecordMeta[]);
              pairsRun++;
            }
          }
        }
      }

      const perTermWhere = where.length
        ? `WHERE instr(${haystack}, lower(?)) > 0 AND ${where.join(' AND ')}`
        : `WHERE instr(${haystack}, lower(?)) > 0`;
      const subStmt = store.db.prepare(
        `SELECT f.*, r.name AS record_name, r.aliases AS record_aliases
         FROM memory_facts f
         JOIN memory_records r ON r.path = f.record_path
         ${perTermWhere}
         ORDER BY f.valid_from DESC, f.id ASC
         LIMIT ?`,
      );
      for (const term of fallbackTerms) {
        addRows(subStmt.all(term, ...values, perTermLimit) as FactWithRecordMeta[]);
      }
    }
  }

  const hits = scoreAndSortCandidates([...candidateById.values()], parsed, idfMap, limit);
  return { record: null, hits };
}

/** Render the always-on `typed_memory` system prompt section under strict token/char budgets (ADR-0034 Section 5). */
export function renderTypedMemoryPrompt(
  store: MemoryStore,
  options?: { isChild?: boolean | undefined },
): string | undefined {
  const isChild = Boolean(options?.isChild);

  const behaviorRows = store.db
    .prepare(
      "SELECT fact_date, fact FROM memory_facts WHERE type='behavior' AND status='active' ORDER BY valid_from DESC, id ASC",
    )
    .all() as { fact_date: string; fact: string }[];

  const profileRows = isChild
    ? []
    : (store.db
        .prepare(
          "SELECT fact_date, fact FROM memory_facts WHERE type='user_profile' AND status='active' ORDER BY valid_from DESC, id ASC",
        )
        .all() as { fact_date: string; fact: string }[]);

  const workstreamPaths = (
    store.db
      .prepare(
        `SELECT r.path FROM memory_records r
         WHERE r.type='workstream'
           AND r.lifecycle_status IN ('active','paused')
           AND (
             (r.goal IS NOT NULL AND length(trim(r.goal)) > 0)
             OR EXISTS (SELECT 1 FROM memory_facts f WHERE f.record_path = r.path AND f.status = 'active')
           )
         ORDER BY r.updated_at DESC, r.path ASC`,
      )
      .all() as { path: string }[]
  ).map(r => r.path);

  const worldPaths = isChild
    ? []
    : (
        store.db
          .prepare(
            `SELECT r.path FROM memory_records r
             WHERE r.type='world'
               AND r.lifecycle_status = 'active'
               AND EXISTS (SELECT 1 FROM memory_facts f WHERE f.record_path = r.path AND f.status = 'active')
             ORDER BY r.updated_at DESC, r.path ASC`,
          )
          .all() as { path: string }[]
      ).map(r => r.path);

  if (!behaviorRows.length && !profileRows.length && !workstreamPaths.length && !worldPaths.length) {
    return undefined;
  }

  const header =
    'Durable typed memory. Open indexed records on demand with `memory_recall({ path })` or search with `memory_recall({ query })`. Persist durable facts with `memory_write` and correct outdated facts via `memory_forget` + `memory_write`. Never store secrets, credentials, payment cards, phone numbers, email addresses, or street addresses in memory.';

  const parts: string[] = [header];
  let totalTokens = estimateTokens(header);
  let totalChars = header.length;

  const appendBlock = (
    title: string,
    rows: readonly { fact_date: string; fact: string }[],
    sectionBudget: number,
    moreLabel: string,
    morePath: string,
  ) => {
    if (!rows.length) return;
    const blockLines: string[] = [title];
    let blockTokens = estimateTokens(title);
    let blockChars = title.length;
    let omitted = 0;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      const line = `- [${row.fact_date}] ${row.fact}`;
      const lineTokens = estimateTokens('\n' + line);
      const remaining = rows.length - (i + 1);
      const potentialOmitted = omitted + remaining;
      const overflowReserve =
        potentialOmitted > 0
          ? estimateTokens(`\n... (+${potentialOmitted} more ${moreLabel}; use memory_recall({ path: "${morePath}" }))`)
          : 0;
      const reserveChars = potentialOmitted > 0 ? 96 : 0;

      if (
        blockTokens + lineTokens + overflowReserve > sectionBudget ||
        totalTokens + blockTokens + lineTokens + overflowReserve > TYPED_MEMORY_TOKEN_BUDGET ||
        totalChars + blockChars + line.length + 1 + 2 + reserveChars > MAX_TYPED_MEMORY_CHARS
      ) {
        // Skip oversized lines instead of breaking so smaller subsequent rules still render (#13).
        omitted++;
        continue;
      }
      blockLines.push(line);
      blockTokens += lineTokens;
      blockChars += line.length + 1;
    }

    if (omitted > 0) {
      const notice = `... (+${omitted} more ${moreLabel}; use memory_recall({ path: "${morePath}" }))`;
      if (
        totalTokens + blockTokens + estimateTokens('\n' + notice) <= TYPED_MEMORY_TOKEN_BUDGET &&
        totalChars + blockChars + notice.length + 1 + 2 <= MAX_TYPED_MEMORY_CHARS
      ) {
        blockLines.push(notice);
      }
    }

    if (blockLines.length > 1) {
      const text = blockLines.join('\n');
      parts.push(text);
      totalTokens += estimateTokens('\n\n' + text);
      totalChars += text.length + 2;
    }
  };

  // Priority 1: behavior facts (up to 600 tokens)
  appendBlock('Behavior rules (behavior/rules):', behaviorRows, BEHAVIOR_TOKEN_BUDGET, 'behavior rules', 'behavior/rules');

  // Priority 2: user_profile facts (up to 500 tokens; omitted for child subagents)
  if (!isChild) {
    appendBlock('Owner profile (user_profile/owner):', profileRows, PROFILE_TOKEN_BUDGET, 'profile facts', 'user_profile/owner');
  }

  // Priority 3: Compact path-only index of workstream and world records (#32: reserve space for world overflow notice).
  const fitsTotalWithReserve = (addition: string, reserveTokens: number, reserveChars: number): boolean => {
    const addTokens = estimateTokens('\n' + addition);
    return (
      totalTokens + addTokens + reserveTokens <= TYPED_MEMORY_TOKEN_BUDGET &&
      totalChars + addition.length + 1 + reserveChars <= MAX_TYPED_MEMORY_CHARS
    );
  };

  const appendPathIndex = (
    label: string,
    paths: readonly string[],
    reserveTokens = 0,
    reserveChars = 0,
  ) => {
    if (!paths.length) return;
    const prefix = `${label}: `;
    const shown: string[] = [];
    for (let i = 0; i < paths.length; i++) {
      const candidate = [...shown, paths[i]!].join(', ');
      const remaining = paths.length - (i + 1);
      const overflowSuffix = remaining > 0 ? `, ... (+${remaining} more; use memory_recall)` : '';
      const fullLine = prefix + candidate + overflowSuffix;
      if (!fitsTotalWithReserve('\n' + fullLine, reserveTokens, reserveChars)) {
        break;
      }
      shown.push(paths[i]!);
    }
    const omitted = paths.length - shown.length;
    if (shown.length > 0) {
      const line =
        omitted > 0
          ? `${prefix}${shown.join(', ')}, ... (+${omitted} more; use memory_recall)`
          : `${prefix}${shown.join(', ')}`;
      if (fitsTotalWithReserve('\n' + line, reserveTokens, reserveChars)) {
        parts.push(line);
        totalTokens += estimateTokens('\n\n' + line);
        totalChars += line.length + 2;
      }
    } else if (omitted > 0) {
      const notice = `${prefix}... (+${omitted} more; use memory_recall)`;
      if (fitsTotalWithReserve('\n' + notice, reserveTokens, reserveChars)) {
        parts.push(notice);
        totalTokens += estimateTokens('\n\n' + notice);
        totalChars += notice.length + 2;
      }
    }
  };

  let worldReserveTokens = 0;
  let worldReserveChars = 0;
  if (!isChild && worldPaths.length > 0) {
    const worldNotice = `World entities index (paths only): ... (+${worldPaths.length} more; use memory_recall)`;
    worldReserveTokens = estimateTokens('\n\n' + worldNotice);
    worldReserveChars = worldNotice.length + 2;
  }

  appendPathIndex('Workstreams index (paths only)', workstreamPaths, worldReserveTokens, worldReserveChars);
  if (!isChild) {
    appendPathIndex('World entities index (paths only)', worldPaths, 0, 0);
  }

  return parts.join('\n\n');
}
