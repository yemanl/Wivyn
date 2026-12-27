import { createHash } from 'node:crypto';
import type { MindValue, Op } from '../../runtime/mind.js';
import type { StandingOrder } from '../automations/schema.js';
import { memoryOp, type MemoryStore } from './store.js';
import { MAX_FACT_CHARS } from './typed-normalize.js';
import type {
  TypedBatchState,
  TypedFactRow,
  TypedLegacyRefRow,
  TypedRecordEvidenceRow,
  TypedRecordRow,
} from './typed.js';

export function parseOrderTs(value: string, fallback: number): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Semantic version of a StandingOrder excluding `updatedAt` so timestamp-only no-op saves
 * preserve explicit user suppression (`memory_forget`), while content edits or explicit
 * enablement transitions (`enabled: false -> true`) produce a new version (#10).
 */
export function standingOrderSourceVersion(order: StandingOrder): string {
  const semanticPayload = JSON.stringify({
    title: order.title.trim(),
    scope: (order.scope ?? '').trim(),
    instructions: order.instructions.trim(),
    boundaries: (order.boundaries ?? '').trim(),
  });
  const semanticHash = createHash('sha256').update(semanticPayload).digest('hex').slice(0, 32);
  return `${order.enabled ? '1' : '0'}:${semanticHash}`;
}

function flattenSingleClause(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/([.!?]+)\s+(?=\S)/g, '; ')
    .replace(/([。！？]+)(?=\S)/gu, '；')
    .replace(/[.!?。！？]+$/gu, '')
    .trim();
}

/**
 * Format a StandingOrder into a bounded single-sentence behavior fact matching ADR-0034 §8.2.
 * Preserves `(Boundaries: ...)` operational constraints when truncating long instructions (#26).
 */
export function formatStandingOrderFact(order: StandingOrder): string {
  const title = flattenSingleClause(order.title) || 'Standing order';
  const scope = order.scope ? flattenSingleClause(order.scope) : '';
  const instructions = flattenSingleClause(order.instructions);
  const boundaries = order.boundaries ? flattenSingleClause(order.boundaries) : '';

  const scopePart = scope ? ` [${scope}]` : '';
  const prefix = `${title}${scopePart}: `;
  const fullBoundaryPart = boundaries ? ` (Boundaries: ${boundaries})` : '';

  const full = `${prefix}${instructions}${fullBoundaryPart}.`.trim();
  if (full.length <= MAX_FACT_CHARS) {
    return full;
  }

  // Reserve budget for prefix and boundaries so operational constraints are never stripped (#26).
  let boundaryPart = fullBoundaryPart;
  const maxBoundaryChars = Math.min(320, Math.max(80, Math.floor(MAX_FACT_CHARS * 0.35)));
  if (boundaryPart.length > maxBoundaryChars) {
    const innerBudget = Math.max(16, maxBoundaryChars - ' (Boundaries: ...)'.length);
    boundaryPart = ` (Boundaries: ${boundaries.slice(0, innerBudget).trimEnd()}...)`;
  }

  let effectivePrefix = prefix;
  const minInstructionBudget = 40;
  const maxPrefixChars = Math.max(40, MAX_FACT_CHARS - boundaryPart.length - minInstructionBudget - 1);
  if (effectivePrefix.length > maxPrefixChars) {
    effectivePrefix = `${effectivePrefix.slice(0, Math.max(12, maxPrefixChars - 5)).trimEnd()}...: `;
  }

  const instrBudget = MAX_FACT_CHARS - effectivePrefix.length - boundaryPart.length - 1;
  const boundedInstr =
    instructions.length > instrBudget
      ? `${instructions.slice(0, Math.max(1, instrBudget - 3)).trimEnd()}...`
      : instructions;
  return `${effectivePrefix}${boundedInstr}${boundaryPart}.`.slice(0, MAX_FACT_CHARS);
}

export function getLegacyRef(
  store: MemoryStore,
  legacyRef: string,
  batchState?: TypedBatchState,
): TypedLegacyRefRow | undefined {
  const pending = batchState?.legacyRefs?.get(legacyRef);
  if (pending) return pending;
  try {
    return store.db
      .prepare('SELECT * FROM memory_legacy_refs WHERE legacy_ref=?')
      .get(legacyRef) as TypedLegacyRefRow | undefined;
  } catch {
    return undefined;
  }
}

export function listLegacyRefsForFact(
  store: MemoryStore,
  factId: string,
  batchState?: TypedBatchState,
): TypedLegacyRefRow[] {
  const byRef = new Map<string, TypedLegacyRefRow>();
  try {
    for (const row of store.db
      .prepare('SELECT * FROM memory_legacy_refs WHERE fact_id=?')
      .all(factId) as TypedLegacyRefRow[]) {
      byRef.set(row.legacy_ref, row);
    }
  } catch {
    // Table may not exist in older synthetic DBs.
  }
  if (batchState?.legacyRefs) {
    for (const row of batchState.legacyRefs.values()) {
      if (row.fact_id === factId) byRef.set(row.legacy_ref, row);
      else byRef.delete(row.legacy_ref);
    }
  }
  return [...byRef.values()];
}

export function findFactById(
  store: MemoryStore,
  factId: string | null | undefined,
  batchState?: TypedBatchState,
): TypedFactRow | undefined {
  if (!factId) return undefined;
  const pending = batchState?.facts.get(factId);
  if (pending) return pending;
  return store.db.prepare('SELECT * FROM memory_facts WHERE id=?').get(factId) as TypedFactRow | undefined;
}

export function resolveCanonicalFact(
  store: MemoryStore,
  startFact: TypedFactRow | undefined,
  batchState?: TypedBatchState,
): TypedFactRow | undefined {
  let cur = startFact;
  const seen = new Set<string>();
  while (cur && cur.status === 'superseded' && cur.superseded_by && !seen.has(cur.id)) {
    seen.add(cur.id);
    const next = findFactById(store, cur.superseded_by, batchState);
    if (!next) break;
    cur = next;
  }
  return cur;
}

export function findFactByLegacyRef(
  store: MemoryStore,
  legacyRef: string,
  batchState?: TypedBatchState,
): TypedFactRow | undefined {
  if (batchState) {
    for (const f of batchState.facts.values()) {
      if (f.legacy_ref === legacyRef) return f;
    }
  }
  return store.db.prepare('SELECT * FROM memory_facts WHERE legacy_ref=?').get(legacyRef) as
    | TypedFactRow
    | undefined;
}

function listSupersededPredecessors(
  store: MemoryStore,
  factId: string,
  batchState?: TypedBatchState,
): TypedFactRow[] {
  const byId = new Map<string, TypedFactRow>();
  for (const row of store.db
    .prepare('SELECT * FROM memory_facts WHERE superseded_by=?')
    .all(factId) as TypedFactRow[]) {
    byId.set(row.id, row);
  }
  if (batchState?.facts) {
    for (const row of batchState.facts.values()) {
      if (row.superseded_by === factId) byId.set(row.id, row);
      else byId.delete(row.id);
    }
  }
  return [...byId.values()];
}

export function pushSummaryInvalidationOps(
  store: MemoryStore,
  ops: Op[],
  recordPath: string,
  now: number,
  batchState?: TypedBatchState,
) {
  const rec =
    batchState?.records.get(recordPath) ??
    (store.db.prepare('SELECT * FROM memory_records WHERE path=?').get(recordPath) as TypedRecordRow | undefined);
  if (!rec || rec.summary === null) return;
  const updated: TypedRecordRow = { ...rec, summary: null, updated_at: now };
  batchState?.records.set(recordPath, updated);
  ops.push(memoryOp('memory_records', updated as unknown as MindValue, rec as unknown as MindValue));
  try {
    const sumEv = store.db
      .prepare("SELECT * FROM memory_record_evidence WHERE record_path=? AND field='summary'")
      .all(recordPath) as TypedRecordEvidenceRow[];
    for (const row of sumEv) {
      ops.push(memoryOp('memory_record_evidence', null, row as unknown as MindValue));
    }
  } catch {
    // Ignore if table absent.
  }
}

export function groupOps(ops: readonly Op[], group: string): Op[] {
  return ops.map(op =>
    op.op === 'memory_records' || op.op === 'memory_record_evidence' ? op : { ...op, group },
  );
}

/**
 * Reconcile a standing order being edited, disabled, or deleted when its canonical fact may be
 * shared with other standing orders (via write-time dedup or sleep merge, #17).
 */
export function reconcilePreviousStandingOrderFact(
  store: MemoryStore,
  ops: Op[],
  legacyRef: string,
  canonicalFact: TypedFactRow | undefined,
  forgetReason: string,
  detachLegacyRef: boolean,
  now: number,
  batchState?: TypedBatchState,
) {
  if (!canonicalFact || canonicalFact.status !== 'active') {
    // Still detach stale legacy_ref from any historical row if we are about to project a new version.
    if (detachLegacyRef) {
      const staleRow = findFactByLegacyRef(store, legacyRef, batchState);
      if (staleRow && staleRow.legacy_ref === legacyRef) {
        const detached: TypedFactRow = { ...staleRow, legacy_ref: null, updated_at: now };
        batchState?.facts.set(detached.id, detached);
        ops.push(memoryOp('memory_facts', detached as unknown as MindValue, staleRow as unknown as MindValue));
      }
    }
    return;
  }

  const allRefs = listLegacyRefsForFact(store, canonicalFact.id, batchState);
  const otherActiveRefs = allRefs.filter(r => r.legacy_ref !== legacyRef && r.suppressed === 0);
  const predecessors = listSupersededPredecessors(store, canonicalFact.id, batchState);

  const nonThisOrderEvidence = store.db
    .prepare(
      "SELECT 1 FROM memory_fact_evidence WHERE fact_id=? AND NOT (conversation_id='standing_order' AND request_id=?) AND conversation_id NOT IN ('migration','sleep','owner') LIMIT 1",
    )
    .get(canonicalFact.id, legacyRef);
  const hasRealOwnerTurnEvidence = store.db
    .prepare(
      "SELECT 1 FROM memory_fact_evidence WHERE fact_id=? AND conversation_id NOT IN ('standing_order','migration','sleep','owner','legacy_node') LIMIT 1",
    )
    .get(canonicalFact.id);

  // Case 1: Sleep-merged (or refined) shared fact combining multiple distinct predecessors (#17).
  // The merged sentence contains this order's changed/disabled text, so expire the merged row and
  // reconstruct every surviving predecessor's independent rule and legacy_ref mapping.
  if (predecessors.length > 0 && (otherActiveRefs.length > 0 || predecessors.length > 1)) {
    const forgottenMerged: TypedFactRow = {
      ...canonicalFact,
      status: 'forgotten',
      valid_until: now,
      updated_at: now,
      forgotten_at: now,
      forget_reason: forgetReason,
      legacy_ref: detachLegacyRef && canonicalFact.legacy_ref === legacyRef ? null : canonicalFact.legacy_ref,
    };
    batchState?.facts.set(forgottenMerged.id, forgottenMerged);
    ops.push(
      memoryOp('memory_facts', forgottenMerged as unknown as MindValue, canonicalFact as unknown as MindValue),
    );
    pushSummaryInvalidationOps(store, ops, canonicalFact.record_path, now, batchState);

    for (const pred of predecessors) {
      const predEvRows = store.db
        .prepare('SELECT conversation_id, request_id FROM memory_fact_evidence WHERE fact_id=?')
        .all(pred.id) as { conversation_id: string; request_id: string }[];
      const belongsToThisOrder =
        pred.legacy_ref === legacyRef ||
        predEvRows.some(e => e.conversation_id === 'standing_order' && e.request_id === legacyRef);
      if (belongsToThisOrder) {
        if (detachLegacyRef && pred.legacy_ref === legacyRef) {
          const detachedPred: TypedFactRow = { ...pred, legacy_ref: null, updated_at: now };
          batchState?.facts.set(detachedPred.id, detachedPred);
          ops.push(memoryOp('memory_facts', detachedPred as unknown as MindValue, pred as unknown as MindValue));
        }
        continue;
      }

      // Restore surviving predecessor back to active!
      const restoredPred: TypedFactRow = {
        ...pred,
        status: 'active',
        valid_until: null,
        superseded_by: null,
        updated_at: now,
      };
      batchState?.facts.set(restoredPred.id, restoredPred);
      ops.push(memoryOp('memory_facts', restoredPred as unknown as MindValue, pred as unknown as MindValue));

      // Repoint any surviving otherActiveRefs that originated from this predecessor.
      for (const otherRef of otherActiveRefs) {
        const matchesPred =
          pred.legacy_ref === otherRef.legacy_ref ||
          predEvRows.some(e => e.conversation_id === 'standing_order' && e.request_id === otherRef.legacy_ref);
        if (matchesPred) {
          const repointed: TypedLegacyRefRow = { ...otherRef, fact_id: pred.id, updated_at: now };
          batchState?.legacyRefs?.set(otherRef.legacy_ref, repointed);
          ops.push(
            memoryOp('memory_legacy_refs', repointed as unknown as MindValue, otherRef as unknown as MindValue),
          );
        }
      }
    }
    return;
  }

  // Case 2: Identical-text dedup shared with another active standing order or real owner turn.
  // Keep the shared fact active for the surviving sources, transfer canonical legacy_ref if needed,
  // and remove only this order's standing_order evidence row.
  if (otherActiveRefs.length > 0 || nonThisOrderEvidence || hasRealOwnerTurnEvidence) {
    const thisEvRows = store.db
      .prepare("SELECT * FROM memory_fact_evidence WHERE fact_id=? AND conversation_id='standing_order' AND request_id=?")
      .all(canonicalFact.id, legacyRef);
    for (const evRow of thisEvRows) {
      ops.push(memoryOp('memory_fact_evidence', null, evRow as unknown as MindValue));
    }
    if (canonicalFact.legacy_ref === legacyRef) {
      const nextCanonicalRef = otherActiveRefs[0]?.legacy_ref ?? null;
      const transferred: TypedFactRow = { ...canonicalFact, legacy_ref: nextCanonicalRef, updated_at: now };
      batchState?.facts.set(transferred.id, transferred);
      ops.push(memoryOp('memory_facts', transferred as unknown as MindValue, canonicalFact as unknown as MindValue));
    }
    return;
  }

  // Case 3: Fact is solely backed by this standing order -> forget it (and detach legacy_ref if editing).
  const forgotten: TypedFactRow = {
    ...canonicalFact,
    status: 'forgotten',
    valid_until: now,
    updated_at: now,
    forgotten_at: now,
    forget_reason: forgetReason,
    ...(detachLegacyRef ? { legacy_ref: null } : {}),
  };
  batchState?.facts.set(forgotten.id, forgotten);
  ops.push(memoryOp('memory_facts', forgotten as unknown as MindValue, canonicalFact as unknown as MindValue));
  pushSummaryInvalidationOps(store, ops, canonicalFact.record_path, now, batchState);

  if (detachLegacyRef) {
    const staleRow = findFactByLegacyRef(store, legacyRef, batchState);
    if (staleRow && staleRow.id !== canonicalFact.id && staleRow.legacy_ref === legacyRef) {
      const detached: TypedFactRow = { ...staleRow, legacy_ref: null, updated_at: now };
      batchState?.facts.set(detached.id, detached);
      ops.push(memoryOp('memory_facts', detached as unknown as MindValue, staleRow as unknown as MindValue));
    }
  }
}

