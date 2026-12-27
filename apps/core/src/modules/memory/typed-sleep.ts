import type { MindValue, Op } from '../../runtime/mind.js';
import { memoryOp, type MemoryStore } from './store.js';
import { compareFactsForDedup, extractCanonicalTokens } from './typed-normalize.js';
import {
  collapseAndOrderTypedOps,
  mergeAliases,
  type TypedFactEvidenceRow,
  type TypedFactRow,
  type TypedRecordRow,
} from './typed.js';

const DAY_MS = 86_400_000;
const NINETY_DAYS_MS = 90 * DAY_MS;
const THIRTY_DAYS_MS = 30 * DAY_MS;

function parseJsonStrings(raw: unknown): string[] {
  try {
    const parsed = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Deterministic zero-LLM hygiene pass (ADR-0034 Section 9). */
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

export type TypedSleepConsolidationResult = {
  ops: readonly Op[];
  deduplicated: number;
  expired: number;
};

/**
 * Strictly deterministic typed-memory sleep consolidation (ADR-0034 Section 9).
 *
 * Performs ONLY:
 * 1. Expiring active facts whose `valid_until` has passed (`valid_until <= now`).
 * 2. Deduplicating exact and lossless near-duplicate active facts within the same record,
 *    keeping one existing fact row verbatim (preferring `'owner'` provenance, then richer wording
 *    and higher confidence) and carrying forward evidence rows without rewriting text, writing
 *    summaries, or promoting facts across memory types.
 */
export function consolidateTyped(store: MemoryStore, now: number): TypedSleepConsolidationResult {
  const ops: Op[] = [];
  let expired = 0;
  let deduplicated = 0;

  // 1. Expire active facts whose explicit valid_until has elapsed.
  const expiredRows = store.db
    .prepare(
      `SELECT * FROM memory_facts
       WHERE status = 'active' AND valid_until IS NOT NULL AND valid_until <= ?
       ORDER BY record_path ASC, valid_from ASC, id ASC`,
    )
    .all(now) as TypedFactRow[];

  const expiredIds = new Set<string>();
  for (const row of expiredRows) {
    expiredIds.add(row.id);
    const after: TypedFactRow = {
      ...row,
      status: 'forgotten',
      forgotten_at: now,
      forget_reason: 'sleep_expired',
      updated_at: now,
    };
    ops.push({
      ...memoryOp('memory_facts', after as unknown as MindValue, row as unknown as MindValue),
      group: `typed_sleep:expire:${row.id}`,
    });
    expired++;
  }

  // 2. Deduplicate exact and lossless near-duplicate active facts within each record_path.
  const activeRows = store.db
    .prepare(
      `SELECT * FROM memory_facts
       WHERE status = 'active'
       ORDER BY record_path ASC, id ASC`,
    )
    .all() as TypedFactRow[];

  const byRecord = new Map<string, TypedFactRow[]>();
  for (const row of activeRows) {
    if (expiredIds.has(row.id)) continue;
    const list = byRecord.get(row.record_path) ?? [];
    list.push(row);
    byRecord.set(row.record_path, list);
  }

  const carriedEvidenceKeys = new Set<string>();
  const evidenceForFactStmt = store.db.prepare('SELECT * FROM memory_fact_evidence WHERE fact_id = ?');
  const evidenceExistsStmt = store.db.prepare(
    `SELECT 1 FROM memory_fact_evidence
     WHERE fact_id = ? AND conversation_id = ? AND request_id = ? AND role = ? AND start = ?`,
  );

  for (const rows of byRecord.values()) {
    if (rows.length < 2) continue;

    const prepared = rows.map(row => {
      const storedTokens = parseJsonStrings(row.tokens_json);
      const tokens = storedTokens.length > 0 ? storedTokens : extractCanonicalTokens(row.fact);
      return { row, tokens, tokenSet: new Set(tokens) };
    });

    // Winner order: owner provenance first, then richer wording (more canonical tokens so no clause
    // or restriction is dropped), then higher confidence, then newer valid_from, then id.
    prepared.sort((a, b) => {
      const provDiff =
        (a.row.provenance_origin === 'owner' ? 0 : 1) - (b.row.provenance_origin === 'owner' ? 0 : 1);
      if (provDiff !== 0) return provDiff;
      const tokDiff = b.tokens.length - a.tokens.length;
      if (tokDiff !== 0) return tokDiff;
      const confDiff = b.row.confidence - a.row.confidence;
      if (confDiff !== 0) return confDiff;
      const vfDiff = b.row.valid_from - a.row.valid_from;
      if (vfDiff !== 0) return vfDiff;
      return a.row.id.localeCompare(b.row.id);
    });

    const keptList: typeof prepared = [];
    for (const candidate of prepared) {
      const matchedKept = keptList.find(kept => {
        const cmp = compareFactsForDedup(
          {
            fact: kept.row.fact,
            normalizedFact: kept.row.normalized_fact,
            tokens: kept.tokens,
            ...(kept.row.type === 'workstream' ? { factDate: kept.row.fact_date } : {}),
          },
          {
            fact: candidate.row.fact,
            normalizedFact: candidate.row.normalized_fact,
            tokens: candidate.tokens,
            ...(candidate.row.type === 'workstream' ? { factDate: candidate.row.fact_date } : {}),
          },
        );
        if (cmp.kind === 'exact') return true;
        if (cmp.kind === 'near_merged' || cmp.kind === 'near_refined') {
          // Lossless guard: only supersede `candidate` into `kept` when `kept` already contains
          // every substantive canonical token of `candidate` (never drop clauses or restrictions).
          return candidate.tokens.every(tok => kept.tokenSet.has(tok));
        }
        return false;
      });

      if (!matchedKept) {
        keptList.push(candidate);
        continue;
      }

      const dedupGroup = `typed_sleep:dedup:${matchedKept.row.id}`;
      const dupEvidence = evidenceForFactStmt.all(candidate.row.id) as TypedFactEvidenceRow[];
      for (const ev of dupEvidence) {
        const key = JSON.stringify([
          matchedKept.row.id,
          ev.conversation_id,
          ev.request_id,
          ev.role,
          ev.start,
        ]);
        if (carriedEvidenceKeys.has(key)) continue;
        const alreadyExists = evidenceExistsStmt.get(
          matchedKept.row.id,
          ev.conversation_id,
          ev.request_id,
          ev.role,
          ev.start,
        );
        if (!alreadyExists) {
          const carried: TypedFactEvidenceRow = {
            ...ev,
            fact_id: matchedKept.row.id,
          };
          ops.push({
            ...memoryOp('memory_fact_evidence', carried as unknown as MindValue),
            group: dedupGroup,
          });
          carriedEvidenceKeys.add(key);
        }
      }

      const supersededDup: TypedFactRow = {
        ...candidate.row,
        status: 'superseded',
        valid_until: now,
        superseded_by: matchedKept.row.id,
        updated_at: now,
      };
      ops.push({
        ...memoryOp('memory_facts', supersededDup as unknown as MindValue, candidate.row as unknown as MindValue),
        group: dedupGroup,
      });
      deduplicated++;
    }
  }

  return {
    ops: collapseAndOrderTypedOps(ops, 'sleep'),
    deduplicated,
    expired,
  };
}
