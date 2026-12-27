import { createHash } from 'node:crypto';
import type { MindValue, Op } from '../../runtime/mind.js';
import type { StandingOrder } from '../automations/schema.js';
import { renderStandingOrderBounded } from './secrets.js';
import { memoryOp, type MemoryStore } from './store.js';
import { MAX_FACT_CHARS, MAX_RECORD_NAME_CHARS, normalizeName, slugifyRecordName } from './typed-normalize.js';
import type {
  TypedBatchState,
  TypedFactRow,
  TypedLegacyRefRow,
  TypedRecordEvidenceRow,
  TypedRecordRow,
  TypedWriteMeta,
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

/**
 * Format a StandingOrder into a single-sentence behavior fact matching ADR-0034 §8.2.
 * Uses the exact same renderer as `guardStandingOrderFields` and preserves complete `(Boundaries: ...)` (#10, #18).
 */
export function formatStandingOrderFact(order: StandingOrder): string {
  return renderStandingOrderBounded(order, MAX_FACT_CHARS);
}

/**
 * Determine whether a `memory_legacy_refs` row represents a currently active (enabled, non-suppressed) source (#9, #15).
 */
export function isActiveLegacyRef(
  store: MemoryStore,
  refRow: TypedLegacyRefRow,
  _batchState?: TypedBatchState,
): boolean {
  if (refRow.suppressed === 1) return false;
  if (refRow.legacy_ref.startsWith('standing_order:')) {
    // source_version format is `${enabled ? '1' : '0'}:${sha256}` — `'0:...'` means disabled!
    if (refRow.source_version?.startsWith('0:')) return false;
    return true;
  }
  if (refRow.legacy_ref.startsWith('node:')) {
    const nid = refRow.legacy_ref.slice('node:'.length);
    // Routine 90-day graph archival (`status='archived'`) must not invalidate durable migrated typed rules (#16).
    const n = store.db.prepare("SELECT 1 FROM nodes WHERE id=? AND status IN ('active','archived') AND rewound=0").get(nid);
    return Boolean(n);
  }
  return true;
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
 * shared with other standing orders (via write-time dedup or sleep merge, #9, #15, #17).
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
  const otherActiveRefs = allRefs.filter(
    r => r.legacy_ref !== legacyRef && isActiveLegacyRef(store, r, batchState),
  );
  const predecessors = listSupersededPredecessors(store, canonicalFact.id, batchState);

  const isSurvivingEvidenceRow = (ev: { conversation_id: string; request_id: string }): boolean => {
    const conv = ev.conversation_id;
    const req = ev.request_id;
    if (conv === 'standing_order') {
      if (req === legacyRef) return false;
      const otherRef = getLegacyRef(store, req, batchState);
      if (!otherRef) return false;
      return isActiveLegacyRef(store, otherRef, batchState);
    }
    if (conv === 'legacy_node' && req.startsWith('node:')) {
      const otherRef = getLegacyRef(store, req, batchState);
      if (otherRef && !isActiveLegacyRef(store, otherRef, batchState)) return false;
      const nid = req.slice('node:'.length);
      return Boolean(store.db.prepare("SELECT 1 FROM nodes WHERE id=? AND status IN ('active','archived') AND rewound=0").get(nid));
    }
    // Independent owner-RPC writes (`conversation_id = 'owner'`) ARE durable surviving owner support (#15).
    if (conv === 'migration' || conv === 'sleep') return false;
    return true;
  };

  const canonicalEvRows = store.db
    .prepare('SELECT * FROM memory_fact_evidence WHERE fact_id=?')
    .all(canonicalFact.id) as { conversation_id: string; request_id: string }[];
  const hasOtherSurvivingEvidence = canonicalEvRows.some(isSurvivingEvidenceRow);

  // Helper to reconstruct surviving predecessors of a merged fact (#9):
  // A predecessor that was shared with another enabled order (e.g. identical orders A and B deduplicated
  // onto predLint, then sleep-merged with C; now A is disabled) MUST be restored for B, removing only A's evidence!
  const restoreSurvivingPredecessors = (
    mergedFactId: string,
    survivingRefsPool: readonly TypedLegacyRefRow[],
    visited: Set<string>,
  ) => {
    const preds = listSupersededPredecessors(store, mergedFactId, batchState);
    for (const pred of preds) {
      if (visited.has(pred.id)) continue;
      visited.add(pred.id);
      const predEvRows = store.db
        .prepare('SELECT * FROM memory_fact_evidence WHERE fact_id=?')
        .all(pred.id) as Record<string, MindValue>[];

      const matchingSurvivingRefs = survivingRefsPool.filter(
        otherRef =>
          pred.legacy_ref === otherRef.legacy_ref ||
          predEvRows.some(
            e => String(e.conversation_id) === 'standing_order' && String(e.request_id) === otherRef.legacy_ref,
          ),
      );
      const predHasOtherSurvivingEv = predEvRows.some(e =>
        isSurvivingEvidenceRow({
          conversation_id: String(e.conversation_id ?? ''),
          request_id: String(e.request_id ?? ''),
        }),
      );
      const predHasThisOrder =
        pred.legacy_ref === legacyRef ||
        predEvRows.some(e => String(e.conversation_id) === 'standing_order' && String(e.request_id) === legacyRef);
      const predSubPredecessors = listSupersededPredecessors(store, pred.id, batchState);

      // If this predecessor itself was a nested sleep merge that included this order, recurse!
      if (predHasThisOrder && predSubPredecessors.length > 0 && (matchingSurvivingRefs.length > 0 || predHasOtherSurvivingEv)) {
        if (detachLegacyRef && pred.legacy_ref === legacyRef) {
          const detachedPred: TypedFactRow = { ...pred, legacy_ref: null, updated_at: now };
          batchState?.facts.set(detachedPred.id, detachedPred);
          ops.push(memoryOp('memory_facts', detachedPred as unknown as MindValue, pred as unknown as MindValue));
        }
        restoreSurvivingPredecessors(pred.id, survivingRefsPool, visited);
        continue;
      }

      // If no surviving order/node/turn backs this predecessor, it belonged solely to this disabled/edited order.
      if (matchingSurvivingRefs.length === 0 && !predHasOtherSurvivingEv) {
        if (detachLegacyRef && pred.legacy_ref === legacyRef) {
          const detachedPred: TypedFactRow = { ...pred, legacy_ref: null, updated_at: now };
          batchState?.facts.set(detachedPred.id, detachedPred);
          ops.push(memoryOp('memory_facts', detachedPred as unknown as MindValue, pred as unknown as MindValue));
        }
        continue;
      }

      // Surviving support exists on this predecessor (either an unrelated order OR a deduplicated sibling order B)!
      // Strip only this disabled/edited order's standing_order evidence from pred and restore pred to active.
      for (const evRow of predEvRows) {
        if (String(evRow.conversation_id) === 'standing_order' && String(evRow.request_id) === legacyRef) {
          ops.push(memoryOp('memory_fact_evidence', null, evRow as unknown as MindValue));
        }
      }
      const nextPredLegacyRef =
        pred.legacy_ref === legacyRef ? (matchingSurvivingRefs[0]?.legacy_ref ?? null) : pred.legacy_ref;
      const restoredPred: TypedFactRow = {
        ...pred,
        status: 'active',
        valid_until: null,
        superseded_by: null,
        legacy_ref: nextPredLegacyRef,
        updated_at: now,
      };
      batchState?.facts.set(restoredPred.id, restoredPred);
      ops.push(memoryOp('memory_facts', restoredPred as unknown as MindValue, pred as unknown as MindValue));

      for (const otherRef of matchingSurvivingRefs) {
        if (otherRef.fact_id !== pred.id) {
          const repointed: TypedLegacyRefRow = { ...otherRef, fact_id: pred.id, updated_at: now };
          batchState?.legacyRefs?.set(otherRef.legacy_ref, repointed);
          ops.push(
            memoryOp('memory_legacy_refs', repointed as unknown as MindValue, otherRef as unknown as MindValue),
          );
        }
      }
    }
  };

  // Collect surviving active refs attached anywhere in the predecessor lineage (not just canonicalFact.id),
  // because ordinary refinement leaves the predecessor's memory_legacy_refs pointing to the predecessor (#17).
  const lineageRefsByKey = new Map<string, TypedLegacyRefRow>(otherActiveRefs.map(r => [r.legacy_ref, r]));
  {
    const q: TypedFactRow[] = [...predecessors];
    const seenIds = new Set<string>([canonicalFact.id, ...predecessors.map(p => p.id)]);
    while (q.length > 0) {
      const p = q.shift()!;
      for (const r of listLegacyRefsForFact(store, p.id, batchState)) {
        if (r.legacy_ref !== legacyRef && isActiveLegacyRef(store, r, batchState)) {
          lineageRefsByKey.set(r.legacy_ref, r);
        }
      }
      for (const sub of listSupersededPredecessors(store, p.id, batchState)) {
        if (!seenIds.has(sub.id)) {
          seenIds.add(sub.id);
          q.push(sub);
        }
      }
    }
  }
  const allLineageActiveRefs = [...lineageRefsByKey.values()];

  // Determine whether disabling/editing `legacyRef` removes the sole refining author of a single-predecessor
  // refined fact (e.g. order B refined order A with an extra constraint; disabling B must forget B's refinement
  // and restore A's predecessor #17).
  let shouldUnwindRefinement = false;
  if (predecessors.length === 1) {
    const pred = predecessors[0]!;
    const predEvRows = store.db
      .prepare('SELECT conversation_id, request_id FROM memory_fact_evidence WHERE fact_id=?')
      .all(pred.id) as { conversation_id: string; request_id: string }[];
    const predEvKeys = new Set(predEvRows.map(e => JSON.stringify([e.conversation_id, e.request_id])));
    const thisRefOnPred =
      pred.legacy_ref === legacyRef || predEvKeys.has(JSON.stringify(['standing_order', legacyRef]));
    const hasIndependentSurvivingAuthorOnCanonical = canonicalEvRows.some(
      e => !predEvKeys.has(JSON.stringify([e.conversation_id, e.request_id])) && isSurvivingEvidenceRow(e),
    );
    if (!thisRefOnPred && !hasIndependentSurvivingAuthorOnCanonical) {
      shouldUnwindRefinement = true;
    }
  }

  // Case 1: Multi-source sleep merge OR single-predecessor refinement authored solely by this disabled/edited order (#9, #17).
  // Forget the merged/refined row and reconstruct every surviving predecessor's independent rule and legacy_ref mapping.
  if (predecessors.length > 1 || shouldUnwindRefinement) {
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

    restoreSurvivingPredecessors(canonicalFact.id, allLineageActiveRefs, new Set([canonicalFact.id]));
    return;
  }

  // Case 2: Identical-text dedup shared with another ACTIVE standing order, active legacy node, or real owner turn (#15).
  // Keep the shared fact active for the surviving sources, transfer canonical legacy_ref if needed,
  // and remove only this order's standing_order evidence row.
  if (otherActiveRefs.length > 0 || hasOtherSurvivingEvidence) {
    const lineageFactIds = new Set<string>([canonicalFact.id, ...predecessors.map(p => p.id)]);
    for (const fid of lineageFactIds) {
      const thisEvRows = store.db
        .prepare("SELECT * FROM memory_fact_evidence WHERE fact_id=? AND conversation_id='standing_order' AND request_id=?")
        .all(fid, legacyRef);
      for (const evRow of thisEvRows) {
        ops.push(memoryOp('memory_fact_evidence', null, evRow as unknown as MindValue));
      }
    }
    if (canonicalFact.legacy_ref === legacyRef) {
      const nextCanonicalRef = otherActiveRefs[0]?.legacy_ref ?? null;
      const transferred: TypedFactRow = { ...canonicalFact, legacy_ref: nextCanonicalRef, updated_at: now };
      batchState?.facts.set(transferred.id, transferred);
      ops.push(memoryOp('memory_facts', transferred as unknown as MindValue, canonicalFact as unknown as MindValue));
    }
    return;
  }

  // Case 3: Fact has zero remaining active sources -> forget it (and detach legacy_ref if editing) (#15).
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

function clampScopedRecordName(base: string, suffix?: string): string {
  const trimmed = base.trim();
  if (!suffix) {
    return trimmed.slice(0, MAX_RECORD_NAME_CHARS).trim();
  }
  const tail = ` (${suffix.trim()})`;
  const maxBase = Math.max(1, MAX_RECORD_NAME_CHARS - tail.length);
  const head = trimmed.slice(0, maxBase).trim();
  return `${head}${tail}`.slice(0, MAX_RECORD_NAME_CHARS).trim();
}

function recordBelongsToDifferentScope(
  store: MemoryStore,
  recordPath: string,
  scope: string,
  batchState?: TypedBatchState,
): boolean {
  if (batchState?.facts) {
    for (const f of batchState.facts.values()) {
      if (f.record_path === recordPath && f.scope && f.scope !== scope) {
        return true;
      }
    }
  }
  const other = store.db
    .prepare('SELECT 1 FROM memory_facts WHERE record_path=? AND scope IS NOT NULL AND scope<>? LIMIT 1')
    .get(recordPath, scope);
  return Boolean(other);
}

function workstreamCandidateTakenByOtherScope(
  store: MemoryStore,
  candidateName: string,
  scope: string,
  batchState?: TypedBatchState,
): boolean {
  const slug = slugifyRecordName(candidateName);
  if (!slug) return true;
  const path = `workstream/${slug}`;
  const norm = normalizeName(candidateName);
  const allRecs = new Map<string, { path: string; name: string; aliases: string }>();
  for (const r of store.db
    .prepare("SELECT path, name, aliases FROM memory_records WHERE type='workstream'")
    .all() as { path: string; name: string; aliases: string }[]) {
    allRecs.set(r.path, r);
  }
  if (batchState?.records) {
    for (const r of batchState.records.values()) {
      if (r.type === 'workstream') {
        allRecs.set(r.path, { path: r.path, name: r.name, aliases: r.aliases });
      }
    }
  }
  for (const r of allRecs.values()) {
    let matches = r.path === path || normalizeName(r.name) === norm;
    if (!matches) {
      try {
        const aliases = JSON.parse(r.aliases) as unknown[];
        matches = Array.isArray(aliases) && aliases.some(a => typeof a === 'string' && normalizeName(a) === norm);
      } catch {
        // ignore malformed JSON
      }
    }
    if (matches) {
      // Never conflate two distinct project scopes (or collide on slug with a different project) (#20).
      if (r.path === path && normalizeName(r.name) !== norm) return true;
      if (recordBelongsToDifferentScope(store, r.path, scope, batchState)) return true;
      // Also check if record exists with NO scope-matching fact yet (e.g. a user-created workstream with same name).
      const hasSameScope =
        Boolean(
          store.db
            .prepare('SELECT 1 FROM memory_facts WHERE record_path=? AND scope=? LIMIT 1')
            .get(r.path, scope),
        ) ||
        Boolean(
          batchState?.facts &&
            [...batchState.facts.values()].some(f => f.record_path === r.path && f.scope === scope),
        );
      if (!hasSameScope && r.path === path) {
        // Allow reusing an unscoped workstream ONLY if it has no other scope; if it has any fact with another scope, blocked above.
        return false;
      }
    }
  }
  return false;
}

export function resolveScopedWorkstreamMeta(
  store: MemoryStore,
  scope: string,
  date: string,
  batchState?: TypedBatchState,
): { initial: TypedWriteMeta; fallbacks: TypedWriteMeta[] } {
  const parts = scope.replace(/[/\\]+$/, '').split(/[/\\]/).filter(Boolean);
  const rawBaseName = parts.at(-1) || 'project';
  const baseName = clampScopedRecordName(rawBaseName) || 'project';

  // First check if a workstream record already holds an active/existing fact with this exact scope (#20).
  if (batchState?.facts) {
    for (const f of batchState.facts.values()) {
      if (f.type === 'workstream' && f.scope === scope) {
        return { initial: { path: f.record_path, scope, date }, fallbacks: [] };
      }
    }
  }
  const existingScoped = store.db
    .prepare("SELECT record_path FROM memory_facts WHERE type='workstream' AND scope=? ORDER BY created_at ASC LIMIT 1")
    .get(scope) as { record_path?: string } | undefined;
  if (existingScoped?.record_path) {
    return { initial: { path: existingScoped.record_path, scope, date }, fallbacks: [] };
  }

  const scopeHash = createHash('sha256').update(scope).digest('hex').slice(0, 8);
  const parentDir = parts.length >= 2 ? parts.at(-2)!.slice(0, 60) : '';
  const rawNames: string[] = [];
  if (slugifyRecordName(baseName)) {
    rawNames.push(baseName);
  }
  if (parentDir) {
    const withParent = slugifyRecordName(baseName)
      ? clampScopedRecordName(baseName, parentDir)
      : clampScopedRecordName(`${parentDir}-${scopeHash}`);
    if (slugifyRecordName(withParent)) rawNames.push(withParent);
  }
  if (slugifyRecordName(baseName)) {
    rawNames.push(clampScopedRecordName(baseName, scopeHash));
  }
  rawNames.push(`project-${scopeHash}`);

  const uniqueNames = [...new Set(rawNames)];
  const ordered = [
    ...uniqueNames.filter(n => !workstreamCandidateTakenByOtherScope(store, n, scope, batchState)),
    ...uniqueNames.filter(n => workstreamCandidateTakenByOtherScope(store, n, scope, batchState)),
  ];
  const metas: TypedWriteMeta[] = ordered.map(name => ({ name, scope, date }));
  return { initial: metas[0]!, fallbacks: metas.slice(1) };
}
