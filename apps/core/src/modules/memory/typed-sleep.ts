import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { localDay } from '../../runtime/local-day.js';
import type { MindValue, Op, Rejection } from '../../runtime/mind.js';
import { detectSecrets, scanTypedWriteSecrets } from './secrets.js';
import { memoryOp, type MemoryStore } from './store.js';
import { selectLegacyConsolidationBatch } from './typed-sleep-legacy.js';
import {
  isFactDemonstrablyElapsed,
  lexicalGroundingStats,
  trimTypedCandidatesToBudget,
  validateSleepSemanticPreservation,
  type TypedSleepFactCursor,
} from './typed-sleep-helpers.js';
export { isFactDemonstrablyElapsed, trimTypedCandidatesToBudget, type TypedSleepFactCursor };
import {
  compareFactsForDedup,
  extractCanonicalTokens,
  extractCriticalValues,
  normalizeFact,
  validateSingleSentenceFact,
} from './typed-normalize.js';
import {
  collapseAndOrderTypedOps,
  createTypedBatchState,
  isTurnBlocked,
  mergeAliases,
  planTypedWrite,
  type TypedFactRow,
  type TypedLegacyRefRow,
  type TypedMemoryType,
  type TypedRecordEvidenceRow,
  type TypedRecordRow,
  type TypedVerifiedEvidence,
  WORLD_ENTITY_KINDS,
  TYPED_MEMORY_TYPES,
} from './typed.js';

const DAY_MS = 86_400_000;
const NINETY_DAYS_MS = 90 * DAY_MS;
const THIRTY_DAYS_MS = 30 * DAY_MS;

export const TypedSleepOutputSchema = z.strictObject({
  merges: z
    .array(
      z.strictObject({
        recordPath: z.string().min(1).max(200),
        sourceFactIds: z.array(z.string().min(1).max(200)).min(2).max(12),
        mergedFact: z.string().min(1).max(1_000),
      }),
    )
    .max(12)
    .default([]),
  expirations: z
    .array(
      z.strictObject({
        factId: z.string().min(1).max(200),
        reason: z.string().min(1).max(200).optional(),
      }),
    )
    .max(16)
    .default([]),
  summaries: z
    .array(
      z.strictObject({
        recordPath: z.string().min(1).max(200),
        summary: z.string().min(1).max(300),
      }),
    )
    .max(8)
    .default([]),
  promotions: z
    .array(
      z.strictObject({
        legacyNodeId: z.string().min(1).max(200),
        type: z.enum(TYPED_MEMORY_TYPES),
        fact: z.string().min(1).max(1_000),
        meta: z
          .strictObject({
            path: z.string().min(1).max(200).optional(),
            kind: z.enum(WORLD_ENTITY_KINDS).optional(),
            name: z.string().min(1).max(200).optional(),
            aliases: z.array(z.string().min(1).max(200)).max(16).optional(),
            goal: z.string().max(500).optional(),
          })
          .optional(),
      }),
    )
    .max(8)
    .default([]),
});

function parseJsonStrings(raw: unknown): string[] {
  try {
    const parsed = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Deterministic zero-LLM hygiene pass (ADR-0034 Section 9.1). */
export function typedConsolidationHygiene(store: MemoryStore, now: number): readonly Op[] {
  const ops: Op[] = [];
  const completedCutoff = now - NINETY_DAYS_MS;
  const emptyWorldCutoff = now - THIRTY_DAYS_MS;

  const records = store.db
    .prepare('SELECT * FROM memory_records ORDER BY path ASC')
    .all() as TypedRecordRow[];

  for (const row of records) {
    let nextStatus = row.lifecycle_status;
    if (
      row.type === 'workstream' &&
      row.lifecycle_status === 'completed' &&
      row.updated_at < completedCutoff
    ) {
      nextStatus = 'archived';
    } else if (
      row.type === 'world' &&
      row.lifecycle_status === 'active' &&
      row.updated_at < emptyWorldCutoff
    ) {
      const hasActive = store.db
        .prepare("SELECT 1 FROM memory_facts WHERE record_path=? AND status='active' LIMIT 1")
        .get(row.path);
      if (!hasActive) nextStatus = 'archived';
    }

    const cleanedAliases = JSON.stringify(mergeAliases([], parseJsonStrings(row.aliases)));
    if (nextStatus !== row.lifecycle_status || cleanedAliases !== row.aliases) {
      const after: TypedRecordRow = {
        ...row,
        lifecycle_status: nextStatus,
        aliases: cleanedAliases,
        updated_at: now,
      };
      ops.push(memoryOp('memory_records', after as unknown as MindValue, row as unknown as MindValue));
    }
  }
  return ops;
}

export type TypedConsolidationCandidateRecord = {
  path: string;
  type: TypedMemoryType;
  name: string;
  entityKind: string | null;
  aliases: string[];
  goal: string | null;
  lifecycleStatus: string;
  summary: string | null;
  facts: {
    id: string;
    date: string;
    validFrom: number;
    fact: string;
    provenanceOrigin: string;
    source: string;
  }[];
};

export type TypedLegacyArrivalCursor = {
  confidence: number;
  createdAt: number;
  id: string;
  maxCreatedAt: number;
};

export type TypedLegacyReviewCursor = {
  confidence: number;
  createdAt: number;
  id: string;
  sweepMaxCreatedAt?: number;
  arrivalWatermark?: number;
  arrivalCursor?: TypedLegacyArrivalCursor | null;
};

export type TypedConsolidationLegacyNode = {
  id: string;
  kind: string;
  title: string;
  content: string;
  source: string;
  confidence: number;
  createdAt?: number | undefined;
  hasOwnerEvidence: boolean;
};

/**
 * Select dirty/dense typed records (with fair priority for deferred & newer records so dense records
 * never starve newer records) and unmigrated legacy concept/belief nodes (#28).
 */
export function selectTypedConsolidationCandidates(
  store: MemoryStore,
  since: number,
  _now: number,
  options?: {
    priorityPaths?: readonly string[] | undefined;
    recentlyProcessedPaths?: readonly string[] | undefined;
    recentlyProcessedLegacyIds?: readonly string[] | undefined;
    legacyCursor?: TypedLegacyReviewCursor | null | undefined;
    factCursors?: Readonly<Record<string, TypedSleepFactCursor>> | undefined;
  },
): {
  records: TypedConsolidationCandidateRecord[];
  legacyNodes: TypedConsolidationLegacyNode[];
  overflowRecordPaths: string[];
  factHasMoreByPath: Record<string, boolean>;
  nextLegacyCursor?: TypedLegacyReviewCursor | null;
} {
  const factCursors = options?.factCursors ?? {};
  const prioritySet = new Set([...(options?.priorityPaths ?? []), ...Object.keys(factCursors)]);
  const recentSet = new Set(options?.recentlyProcessedPaths ?? []);

  const rows = store.db
    .prepare(
      `SELECT r.*, (SELECT count(*) FROM memory_facts f WHERE f.record_path = r.path AND f.status = 'active') AS active_count
       FROM memory_records r
       WHERE r.lifecycle_status <> 'archived'
         AND (
           r.updated_at > ?
           OR r.path IN (SELECT value FROM json_each(?))
           OR (r.type IN ('world','workstream') AND (SELECT count(*) FROM memory_facts f WHERE f.record_path = r.path AND f.status = 'active') > 12)
           OR (r.type IN ('user_profile','behavior') AND (SELECT count(*) FROM memory_facts f WHERE f.record_path = r.path AND f.status = 'active') > 15)
         )
       ORDER BY r.updated_at DESC, r.path ASC`,
    )
    .all(since, JSON.stringify([...prioritySet])) as (TypedRecordRow & { active_count: number })[];

  // Rank candidates so deferred records and newly updated records come before already-recently-processed dense records (#28).
  const rankedRows = [...rows].sort((a, b) => {
    const aPrio = prioritySet.has(a.path) ? 0 : 1;
    const bPrio = prioritySet.has(b.path) ? 0 : 1;
    if (aPrio !== bPrio) return aPrio - bPrio;
    const aRecent = recentSet.has(a.path) && a.updated_at <= since ? 1 : 0;
    const bRecent = recentSet.has(b.path) && b.updated_at <= since ? 1 : 0;
    if (aRecent !== bRecent) return aRecent - bRecent;
    const aDirty = a.updated_at > since ? 0 : 1;
    const bDirty = b.updated_at > since ? 0 : 1;
    if (aDirty !== bDirty) return aDirty - bDirty;
    return b.active_count - a.active_count || b.updated_at - a.updated_at || a.path.localeCompare(b.path);
  });

  const records: TypedConsolidationCandidateRecord[] = [];
  const overflowRecordPaths = rankedRows.slice(16).map(r => r.path);
  const factHasMoreByPath: Record<string, boolean> = {};
  for (const row of rankedRows.slice(0, 16)) {
    const cursor = factCursors[row.path];
    const fetched = (cursor
      ? store.db
          .prepare(
            "SELECT id, fact_date, valid_from, fact, provenance_origin, source FROM memory_facts WHERE record_path=? AND status='active' AND (valid_from < ? OR (valid_from = ? AND id > ?)) ORDER BY valid_from DESC, id ASC LIMIT 41",
          )
          .all(row.path, cursor.validFrom, cursor.validFrom, cursor.id)
      : store.db
          .prepare(
            "SELECT id, fact_date, valid_from, fact, provenance_origin, source FROM memory_facts WHERE record_path=? AND status='active' ORDER BY valid_from DESC, id ASC LIMIT 41",
          )
          .all(row.path)) as {
      id: string;
      fact_date: string;
      valid_from: number;
      fact: string;
      provenance_origin: string;
      source: string;
    }[];
    if (!fetched.length) continue;
    const hasMore = fetched.length > 40;
    const facts = hasMore ? fetched.slice(0, 40) : fetched;
    if (hasMore) factHasMoreByPath[row.path] = true;
    records.push({
      path: row.path,
      type: row.type,
      name: row.name,
      entityKind: row.entity_kind,
      aliases: parseJsonStrings(row.aliases),
      goal: row.goal,
      lifecycleStatus: row.lifecycle_status,
      summary: row.summary,
      facts: facts.map(f => ({
        id: f.id,
        date: f.fact_date,
        validFrom: Number(f.valid_from),
        fact: f.fact,
        provenanceOrigin: f.provenance_origin,
        source: f.source,
      })),
    });
  }

  const { legacyNodes, nextLegacyCursor } = selectLegacyConsolidationBatch(store, since, _now, options);
  return { records, legacyNodes, overflowRecordPaths, factHasMoreByPath, nextLegacyCursor };
}

/** Validate and translate model-proposed typed sleep consolidations into Mind journal Ops. */
export function planTypedSleepConsolidation(
  store: MemoryStore,
  raw: unknown,
  allowedRecordPaths: ReadonlySet<string>,
  allowedLegacyNodeIds: ReadonlySet<string>,
  now: number,
  priorOps: readonly Op[] = [],
): { ops: readonly Op[]; rejected: readonly Rejection[] } {
  const parsed = TypedSleepOutputSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ops: [],
      rejected: [
        {
          op: { module: 'memory', op: 'typed_sleep', id: 'output', before: null, after: null },
          reason: 'invalid_typed_sleep_output',
        },
      ],
    };
  }

  const data = parsed.data;
  const ops: Op[] = [];
  const rejected: Rejection[] = [];
  const touchedFacts = new Set<string>();
  const modifiedRecordPaths = new Set<string>();
  const expiredFactsByPath = new Map<string, TypedFactRow[]>();
  const carriedEvidenceByFactId = new Map<string, Record<string, MindValue>[]>();
  const batchState = createTypedBatchState();

  // Seed batchState with any record updates already planned by deterministic hygiene pass.
  for (const op of priorOps) {
    if (op.module === 'memory' && op.op === 'memory_records' && op.after) {
      const rec = op.after as unknown as TypedRecordRow;
      batchState.records.set(rec.path, rec);
    }
  }

  const reject = (id: string, reason: string) => {
    rejected.push({
      op: { module: 'memory', op: 'typed_sleep', id, before: null, after: null },
      reason,
    });
  };

  // 1. Semantic merges (#6, #15, #20)
  for (const [index, merge] of data.merges.entries()) {
    if (!allowedRecordPaths.has(merge.recordPath)) {
      reject(`merges[${index}]`, 'record_not_in_scope');
      continue;
    }
    const record =
      batchState.records.get(merge.recordPath) ??
      (store.db.prepare('SELECT * FROM memory_records WHERE path=?').get(merge.recordPath) as
        | TypedRecordRow
        | undefined);
    if (!record) {
      reject(`merges[${index}]`, 'unknown_record');
      continue;
    }

    const scan = scanTypedWriteSecrets({ fact: merge.mergedFact });
    if (scan.verdict === 'block') {
      reject(`merges[${index}]`, 'secret_or_pii_blocked');
      continue;
    }
    const candidateText = scan.verdict === 'redact' ? scan.fact : merge.mergedFact;
    const sentence = validateSingleSentenceFact(candidateText);
    if (!sentence.ok) {
      reject(`merges[${index}]`, sentence.reason);
      continue;
    }

    const uniqueIds = [...new Set(merge.sourceFactIds)];
    if (uniqueIds.length < 2) {
      reject(`merges[${index}]`, 'merge_requires_multiple_facts');
      continue;
    }
    if (uniqueIds.some(id => touchedFacts.has(id))) {
      reject(`merges[${index}]`, 'duplicate_fact_mutation');
      continue;
    }

    const sources: TypedFactRow[] = [];
    let validSources = true;
    for (const id of uniqueIds) {
      const row = store.db.prepare('SELECT * FROM memory_facts WHERE id=?').get(id) as
        | TypedFactRow
        | undefined;
      if (!row || row.status !== 'active' || row.record_path !== merge.recordPath) {
        validSources = false;
        break;
      }
      sources.push(row);
    }
    if (!validSources) {
      reject(`merges[${index}]`, 'invalid_merge_source');
      continue;
    }

    const isOwnerProtected = record.type === 'user_profile' || record.type === 'behavior';
    const hasFactOwnerAuthority = (src: TypedFactRow): boolean => {
      if (src.provenance_origin === 'owner') return true;
      if (src.provenance_origin !== 'migration') return false;
      const evRows = store.db
        .prepare('SELECT conversation_id, request_id, provenance_origin, role FROM memory_fact_evidence WHERE fact_id=?')
        .all(src.id) as { conversation_id: string; request_id: string; provenance_origin: string; role: string }[];
      if (evRows.some(e => e.role === 'owner' || e.provenance_origin === 'owner' || e.conversation_id === 'standing_order')) {
        return true;
      }
      // Evidence-free global told procedure migration (behavior) carries owner authority; Wivyn-only scoped migrations do NOT (#9).
      if (
        (src.type === 'behavior' || src.type === 'user_profile') &&
        evRows.length > 0 &&
        evRows.every(e => e.conversation_id === 'legacy_node' && e.role === 'system')
      ) {
        return true;
      }
      return false;
    };
    const allOwnerAuthorized = sources.every(s => hasFactOwnerAuthority(s));
    if (isOwnerProtected && !allOwnerAuthorized) {
      reject(`merges[${index}]`, 'provenance_owner_required');
      continue;
    }

    // Value, polarity, and lexical grounding validation (#6): prevent sleep from inventing unrelated facts
    // or silently flipping signs/negation across sources.
    let conflictingSources = false;
    for (let i = 0; i < sources.length && !conflictingSources; i++) {
      for (let j = i + 1; j < sources.length; j++) {
        const cmp = compareFactsForDedup(
          {
            fact: sources[i]!.fact,
            normalizedFact: sources[i]!.normalized_fact,
            tokens: parseJsonStrings(sources[i]!.tokens_json),
          },
          {
            fact: sources[j]!.fact,
            normalizedFact: sources[j]!.normalized_fact,
            tokens: parseJsonStrings(sources[j]!.tokens_json),
          },
        );
        if (cmp.kind === 'conflict') {
          conflictingSources = true;
          break;
        }
      }
    }
    if (conflictingSources) {
      reject(`merges[${index}]`, 'merge_conflicting_sources');
      continue;
    }

    const semanticCheck = validateSleepSemanticPreservation({
      candidateText: sentence.fact,
      sourceTexts: sources.map(s => s.fact),
      extraGroundingTexts: isOwnerProtected ? [] : [record.name],
      isOwnerProtected,
      requireAllSourceValues: true,
    });
    if (!semanticCheck.ok) {
      reject(`merges[${index}]`, `merge_${semanticCheck.reason}`);
      continue;
    }

    // Collect real supporting evidence from sources (#6 evidence-preserving merge).
    const carriedEvidence: Record<string, MindValue>[] = [];
    const carriedEvKeys = new Set<string>();
    for (const src of sources) {
      const evRows = store.db
        .prepare('SELECT * FROM memory_fact_evidence WHERE fact_id=?')
        .all(src.id) as Record<string, MindValue>[];
      for (const ev of evRows) {
        const key = JSON.stringify([ev.conversation_id, ev.request_id, ev.role, ev.start]);
        if (carriedEvKeys.has(key)) continue;
        carriedEvKeys.add(key);
        carriedEvidence.push(ev);
      }
    }
    if (isOwnerProtected && carriedEvidence.length === 0) {
      reject(`merges[${index}]`, 'merge_missing_evidence');
      continue;
    }

    const mergedId = randomUUID();
    const mergeGroup = `typed_sleep:merge:${mergedId}`;
    const mergedOrigin = isOwnerProtected || allOwnerAuthorized ? 'owner' : 'sleep';
    const maxConfidence = Math.max(...sources.map(s => s.confidence));
    const latestValidFrom = Math.max(...sources.map(s => s.valid_from));
    const latestDate = sources.map(s => s.fact_date).sort().at(-1) ?? localDay(now).date;
    const mergedRow: TypedFactRow = {
      id: mergedId,
      record_path: record.path,
      type: record.type,
      fact: sentence.fact,
      normalized_fact: normalizeFact(sentence.fact),
      tokens_json: JSON.stringify(extractCanonicalTokens(sentence.fact)),
      fact_date: latestDate,
      valid_from: latestValidFrom,
      valid_until: null,
      status: 'active',
      superseded_by: null,
      provenance_origin: mergedOrigin,
      source: 'reflected',
      confidence: maxConfidence,
      scope: sources.find(s => s.scope)?.scope ?? null,
      legacy_ref: null,
      created_at: now,
      updated_at: now,
      forgotten_at: null,
      forget_reason: null,
    };

    const mergeOps: Op[] = [memoryOp('memory_facts', mergedRow as unknown as MindValue)];
    batchState.facts.set(mergedId, mergedRow);

    for (const src of sources) {
      touchedFacts.add(src.id);
      const superseded: TypedFactRow = {
        ...src,
        status: 'superseded',
        valid_until: now,
        superseded_by: mergedId,
        updated_at: now,
      };
      mergeOps.push(memoryOp('memory_facts', superseded as unknown as MindValue, src as unknown as MindValue));
      batchState.facts.set(src.id, superseded);

      // Re-point any memory_legacy_refs (e.g. standing orders or migrated nodes) from src -> mergedId (#15, #18).
      try {
        const refRows = store.db
          .prepare('SELECT * FROM memory_legacy_refs WHERE fact_id=?')
          .all(src.id) as TypedLegacyRefRow[];
        for (const refRow of refRows) {
          const updatedRef: TypedLegacyRefRow = { ...refRow, fact_id: mergedId, updated_at: now };
          mergeOps.push(
            memoryOp('memory_legacy_refs', updatedRef as unknown as MindValue, refRow as unknown as MindValue),
          );
          batchState.legacyRefs?.set(refRow.legacy_ref, updatedRef);
        }
      } catch {
        // Ignore if table absent.
      }
    }

    carriedEvidenceByFactId.set(mergedId, carriedEvidence);
    for (const ev of carriedEvidence) {
      mergeOps.push(memoryOp('memory_fact_evidence', { ...ev, fact_id: mergedId } as MindValue));
    }
    if (carriedEvidence.length === 0) {
      mergeOps.push(
        memoryOp('memory_fact_evidence', {
          fact_id: mergedId,
          conversation_id: 'sleep',
          request_id: `sleep:${mergedId}`,
          provenance_origin: mergedOrigin,
          role: 'system',
          quote: '',
          start: 0,
          end: 0,
          created_at: now,
        }),
      );
    }

    modifiedRecordPaths.add(record.path);
    ops.push(...mergeOps.map(op => ({ ...op, group: mergeGroup })));
  }

  // 2. Temporal expirations (#6: strictly constrain to demonstrably elapsed time-bound facts!)
  for (const [index, exp] of data.expirations.entries()) {
    if (touchedFacts.has(exp.factId)) {
      reject(`expirations[${index}]`, 'duplicate_fact_mutation');
      continue;
    }
    const row = store.db.prepare('SELECT * FROM memory_facts WHERE id=?').get(exp.factId) as
      | TypedFactRow
      | undefined;
    if (!row || row.status !== 'active' || !allowedRecordPaths.has(row.record_path)) {
      reject(`expirations[${index}]`, 'invalid_expiration_target');
      continue;
    }
    if (!isFactDemonstrablyElapsed(row.fact, row.valid_from, now, row.type)) {
      reject(`expirations[${index}]`, 'expiration_not_time_bound');
      continue;
    }
    touchedFacts.add(row.id);
    const after: TypedFactRow = {
      ...row,
      status: 'forgotten',
      valid_until: now,
      updated_at: now,
      forgotten_at: now,
      forget_reason: 'sleep_expired',
    };
    const expireGroup = `typed_sleep:expire:${row.id}`;
    ops.push({
      ...memoryOp('memory_facts', after as unknown as MindValue, row as unknown as MindValue),
      group: expireGroup,
    });
    batchState.facts.set(row.id, after);
    // Mark associated memory_legacy_refs suppressed so restart migration never resurrects sleep-expired standing orders (#14).
    try {
      const refRows = store.db
        .prepare('SELECT * FROM memory_legacy_refs WHERE fact_id=? OR legacy_ref=?')
        .all(row.id, row.legacy_ref ?? '') as TypedLegacyRefRow[];
      const seenRefs = new Set<string>();
      for (const refRow of refRows) {
        if (seenRefs.has(refRow.legacy_ref)) continue;
        seenRefs.add(refRow.legacy_ref);
        const currentRef = batchState.legacyRefs?.get(refRow.legacy_ref) ?? refRow;
        if (currentRef.suppressed !== 1) {
          const updatedRef: TypedLegacyRefRow = { ...currentRef, suppressed: 1, updated_at: now };
          ops.push({
            ...memoryOp('memory_legacy_refs', updatedRef as unknown as MindValue, currentRef as unknown as MindValue),
            group: expireGroup,
          });
          batchState.legacyRefs?.set(refRow.legacy_ref, updatedRef);
        }
      }
    } catch {
      // Ignore if table absent.
    }
    modifiedRecordPaths.add(row.record_path);
    const expList = expiredFactsByPath.get(row.record_path) ?? [];
    expList.push(row);
    expiredFactsByPath.set(row.record_path, expList);
  }

  // 3. Concise summaries (world and workstream only) + record provenance tracking (#13, #20)
  const summarizedPaths = new Set<string>();
  for (const [index, sum] of data.summaries.entries()) {
    if (!allowedRecordPaths.has(sum.recordPath) || summarizedPaths.has(sum.recordPath)) {
      reject(`summaries[${index}]`, 'invalid_summary_target');
      continue;
    }
    const trimmed = sum.summary.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!trimmed || trimmed.length > 300) {
      reject(`summaries[${index}]`, 'invalid_summary_length');
      continue;
    }
    if (detectSecrets(trimmed).length > 0) {
      reject(`summaries[${index}]`, 'secret_or_pii_blocked');
      continue;
    }
    const current =
      batchState.records.get(sum.recordPath) ??
      (store.db.prepare('SELECT * FROM memory_records WHERE path=?').get(sum.recordPath) as
        | TypedRecordRow
        | undefined);
    if (!current || (current.type !== 'world' && current.type !== 'workstream')) {
      reject(`summaries[${index}]`, 'summary_type_not_allowed');
      continue;
    }

    // Compute final effective active facts AFTER same-batch merges and expirations (#19).
    const dbActiveRows = store.db
      .prepare("SELECT * FROM memory_facts WHERE record_path=? AND status='active'")
      .all(current.path) as TypedFactRow[];
    const effectiveActiveById = new Map<string, TypedFactRow>();
    for (const r of dbActiveRows) effectiveActiveById.set(r.id, r);
    for (const [fid, fRow] of batchState.facts) {
      if (fRow.record_path !== current.path) continue;
      if (fRow.status === 'active') effectiveActiveById.set(fid, fRow);
      else effectiveActiveById.delete(fid);
    }
    const effectiveActiveFacts = [...effectiveActiveById.values()];
    if (effectiveActiveFacts.length === 0) {
      reject(`summaries[${index}]`, 'summary_no_active_facts');
      continue;
    }

    const activeFactsOnly = effectiveActiveFacts.map(f => f.fact);
    const expiredForPath = expiredFactsByPath.get(current.path) ?? [];
    if (expiredForPath.length > 0) {
      const activeVals = new Set(activeFactsOnly.flatMap(t => extractCriticalValues(t)));
      const expiredVals = new Set(expiredForPath.flatMap(f => extractCriticalValues(f.fact)));
      const summaryVals = extractCriticalValues(trimmed);
      if (summaryVals.some(v => expiredVals.has(v) && !activeVals.has(v))) {
        reject(`summaries[${index}]`, 'summary_references_expired_fact');
        continue;
      }
      // Exclude record name/aliases when checking predicate survival, AND verify clause-level
      // single-fact grounding WITH subject/name tokens intact so another surviving scheduled event
      // (e.g. "Budget review is scheduled for 2030") can NEVER authorize a stale summary about an
      // expired event (e.g. "Kickoff is scheduled.") (#18).
      const nameTokenSet = new Set([
        ...extractCanonicalTokens(current.name),
        ...parseJsonStrings(current.aliases).flatMap(a => extractCanonicalTokens(a)),
      ]);
      const activeFactTokenSets = activeFactsOnly.map(t => new Set(extractCanonicalTokens(t)));
      const expiredFactTokenSets = expiredForPath.map(f => new Set(extractCanonicalTokens(f.fact)));
      const activeFactTokenSet = new Set(activeFactsOnly.flatMap(t => extractCanonicalTokens(t)));
      const expiredFactTokenSet = new Set(expiredForPath.flatMap(f => extractCanonicalTokens(f.fact)));
      const summaryPredicateTokens = extractCanonicalTokens(trimmed).filter(t => !nameTokenSet.has(t));
      const groundedPredicateInActive = summaryPredicateTokens.filter(t => activeFactTokenSet.has(t)).length;
      const staleExpiredOnlyTokens = summaryPredicateTokens.filter(
        t => expiredFactTokenSet.has(t) && !activeFactTokenSet.has(t),
      );
      if (
        staleExpiredOnlyTokens.length > 0 ||
        (summaryPredicateTokens.length > 0 && groundedPredicateInActive === 0)
      ) {
        reject(`summaries[${index}]`, 'summary_references_expired_fact');
        continue;
      }
      // Split summary into clauses and verify no clause matches an expired fact more closely than
      // every individual surviving fact (preserving subject-predicate association!).
      const clauses = trimmed
        .split(/(?:[.!?;。！？；]+|\s*,\s*and\s+|\s+and\s+)/iu)
        .map(c => c.trim())
        .filter(Boolean);
      let clauseMatchesExpiredBetter = false;
      for (const clause of clauses) {
        const clauseTokens = extractCanonicalTokens(clause);
        if (clauseTokens.length === 0) continue;
        const bestActiveOverlap = Math.max(
          0,
          ...activeFactTokenSets.map(set => clauseTokens.filter(t => set.has(t)).length),
        );
        const bestExpiredOverlap = Math.max(
          0,
          ...expiredFactTokenSets.map(set => clauseTokens.filter(t => set.has(t)).length),
        );
        if (bestExpiredOverlap > 0 && bestExpiredOverlap > bestActiveOverlap) {
          clauseMatchesExpiredBetter = true;
          break;
        }
        // When a clause overlaps an expired fact, verify its predicate tokens are grounded >= 50% in a single surviving fact.
        const clausePred = clauseTokens.filter(t => !nameTokenSet.has(t));
        if (bestExpiredOverlap > 0 && clausePred.length > 0) {
          const bestSinglePred = Math.max(
            0,
            ...activeFactTokenSets.map(set => clausePred.filter(t => set.has(t)).length),
          );
          if (bestSinglePred * 2 < clausePred.length) {
            clauseMatchesExpiredBetter = true;
            break;
          }
        }
      }
      if (clauseMatchesExpiredBetter) {
        reject(`summaries[${index}]`, 'summary_references_expired_fact');
        continue;
      }
      const activeGrounding = lexicalGroundingStats(trimmed, activeFactsOnly);
      const expiredOnlyGrounding = lexicalGroundingStats(
        trimmed,
        expiredForPath.map(f => f.fact),
      );
      if (
        activeGrounding.total === 0 ||
        activeGrounding.grounded === 0 ||
        (activeGrounding.ratio < 0.4 && expiredOnlyGrounding.ratio > activeGrounding.ratio)
      ) {
        reject(`summaries[${index}]`, 'summary_references_expired_fact');
        continue;
      }
    }

    summarizedPaths.add(sum.recordPath);
    const after: TypedRecordRow = {
      ...current,
      summary: trimmed,
      updated_at: now,
    };
    const sumGroup = `typed_sleep:summary:${current.path}`;
    ops.push({
      ...memoryOp('memory_records', after as unknown as MindValue, current as unknown as MindValue),
      group: sumGroup,
    });
    batchState.records.set(current.path, after);

    // Track summary provenance ONLY from the record's final effective active facts (#13, #19).
    const activeTurnMap = new Map<string, { conversation_id: string; request_id: string }>();
    for (const af of effectiveActiveFacts) {
      const carried = carriedEvidenceByFactId.get(af.id);
      if (carried) {
        for (const ev of carried) {
          const cid = String(ev.conversation_id ?? '');
          const rid = String(ev.request_id ?? '');
          if (cid && rid) activeTurnMap.set(JSON.stringify([cid, rid]), { conversation_id: cid, request_id: rid });
        }
      } else {
        const evs = store.db
          .prepare('SELECT DISTINCT conversation_id, request_id FROM memory_fact_evidence WHERE fact_id=?')
          .all(af.id) as { conversation_id: string; request_id: string }[];
        for (const ev of evs) {
          activeTurnMap.set(JSON.stringify([ev.conversation_id, ev.request_id]), ev);
        }
      }
    }
    const activeTurns = [...activeTurnMap.values()];
    for (const t of activeTurns) {
      const key = JSON.stringify([current.path, 'summary', trimmed, t.conversation_id, t.request_id]);
      if (batchState.recordEvidenceKeys?.has(key)) continue;
      const exists = store.db
        .prepare(
          "SELECT 1 FROM memory_record_evidence WHERE record_path=? AND field='summary' AND value=? AND conversation_id=? AND request_id=?",
        )
        .get(current.path, trimmed, t.conversation_id, t.request_id);
      if (!exists) {
        const recEv: TypedRecordEvidenceRow = {
          record_path: current.path,
          field: 'summary',
          value: trimmed,
          conversation_id: t.conversation_id,
          request_id: t.request_id,
          created_at: now,
        };
        ops.push({
          ...memoryOp('memory_record_evidence', recEv as unknown as MindValue),
          group: sumGroup,
        });
        batchState.recordEvidenceKeys?.add(key);
      }
    }
  }

  // Invalidate stale derived summaries on records whose active facts changed without a fresh summary (#19).
  for (const modPath of modifiedRecordPaths) {
    if (summarizedPaths.has(modPath)) continue;
    const rec =
      batchState.records.get(modPath) ??
      (store.db.prepare('SELECT * FROM memory_records WHERE path=?').get(modPath) as TypedRecordRow | undefined);
    if (!rec || rec.summary === null) continue;
    const cleared: TypedRecordRow = { ...rec, summary: null, updated_at: now };
    batchState.records.set(modPath, cleared);
    ops.push(memoryOp('memory_records', cleared as unknown as MindValue, rec as unknown as MindValue));
    try {
      const sumEvRows = store.db
        .prepare("SELECT * FROM memory_record_evidence WHERE record_path=? AND field='summary'")
        .all(modPath) as TypedRecordEvidenceRow[];
      for (const evRow of sumEvRows) {
        ops.push(memoryOp('memory_record_evidence', null, evRow as unknown as MindValue));
      }
    } catch {
      // Ignore if table absent.
    }
  }

  // 4. Conservative legacy node promotions (#6, #12, #18)
  for (const [index, promo] of data.promotions.entries()) {
    if (!allowedLegacyNodeIds.has(promo.legacyNodeId)) {
      reject(`promotions[${index}]`, 'legacy_node_not_in_scope');
      continue;
    }
    const legacyRef = `node:${promo.legacyNodeId}`;
    if (
      batchState.legacyRefs?.has(legacyRef) ||
      store.db.prepare('SELECT 1 FROM memory_facts WHERE legacy_ref=?').get(legacyRef) ||
      store.db.prepare('SELECT 1 FROM memory_legacy_refs WHERE legacy_ref=?').get(legacyRef)
    ) {
      continue;
    }
    const nodeRow = store.db.prepare('SELECT * FROM nodes WHERE id=?').get(promo.legacyNodeId) as
      | Record<string, unknown>
      | undefined;
    if (!nodeRow || nodeRow.status !== 'active' || Number(nodeRow.rewound) === 1) {
      reject(`promotions[${index}]`, 'invalid_legacy_node');
      continue;
    }

    const evidenceRows = store.db
      .prepare('SELECT * FROM evidence WHERE node_id=? ORDER BY start ASC')
      .all(promo.legacyNodeId) as {
      conversation_id: string;
      request_id: string;
      role: 'owner' | 'wivyn';
      quote: string;
      start: number;
      end: number;
    }[];

    // Honor tombstones on original node evidence (#12)!
    if (
      evidenceRows.some(ev =>
        isTurnBlocked(store, { conversationId: ev.conversation_id, requestId: ev.request_id }),
      )
    ) {
      reject(`promotions[${index}]`, 'forgotten_evidence');
      continue;
    }

    const ownerEvRows = evidenceRows.filter(e => e.role === 'owner');
    const isOwnerProtected = promo.type === 'user_profile' || promo.type === 'behavior';
    if (isOwnerProtected && ownerEvRows.length === 0) {
      reject(`promotions[${index}]`, 'provenance_owner_required');
      continue;
    }

    // Validate promoted fact conservatively (#3):
    // For protected user_profile/behavior promotions, ground DIRECTLY against owner evidence quotes ONLY
    // (never counting model-generated node title/content toward owner grounding).
    const sourceCorpus = isOwnerProtected
      ? ownerEvRows.map(e => e.quote)
      : [String(nodeRow.title ?? ''), String(nodeRow.content ?? ''), ...evidenceRows.map(e => e.quote)];
    const promoSemantic = validateSleepSemanticPreservation({
      candidateText: promo.fact,
      sourceTexts: sourceCorpus,
      isOwnerProtected,
      requireAllSourceValues: false,
    });
    if (!promoSemantic.ok) {
      reject(`promotions[${index}]`, `promotion_${promoSemantic.reason}`);
      continue;
    }

    // Carry forward real original evidence rows (or legacy_node marker when legacy node has no evidence rows) (#12).
    const evidenceList: TypedVerifiedEvidence[] = evidenceRows.length
      ? evidenceRows.map(ev => ({
          turn: { conversationId: ev.conversation_id, requestId: ev.request_id },
          provenanceOrigin: ev.role === 'owner' ? 'owner' : 'sleep',
          role: ev.role,
          quote: ev.quote,
          start: ev.start,
          end: ev.end,
        }))
      : [
          {
            turn: { conversationId: 'legacy_node', requestId: legacyRef },
            provenanceOrigin: 'sleep',
            role: 'system',
            quote: '',
            start: 0,
            end: 0,
          },
        ];

    const plan = planTypedWrite(
      store,
      { type: promo.type, fact: promo.fact, meta: promo.meta },
      {
        provenance: isOwnerProtected ? 'owner' : 'sleep',
        source: 'reflected',
        confidence: Number(nodeRow.confidence ?? 0.8),
        now,
        validFrom: Number(nodeRow.valid_from ?? nodeRow.created_at ?? now),
        scope: nodeRow.scope ? String(nodeRow.scope) : null,
        legacyRef,
        evidenceList,
      },
      batchState,
    );
    if (plan.action === 'blocked_secret') {
      reject(`promotions[${index}]`, 'secret_or_pii_blocked');
      continue;
    }
    if (plan.action === 'rejected') {
      reject(`promotions[${index}]`, plan.reason);
      continue;
    }
    ops.push(...plan.ops);
  }

  return { ops: collapseAndOrderTypedOps(ops, 'sleep'), rejected };
}
