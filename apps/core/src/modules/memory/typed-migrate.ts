import { createHash, randomUUID } from 'node:crypto';
import { localDay } from '../../runtime/local-day.js';
import type { MindValue, Op } from '../../runtime/mind.js';
import type { StandingOrder } from '../automations/schema.js';
import { countSubstantiveRemainingTokens, detectSecrets, flattenStandingOrderClause, guardStandingOrderFields, redactTierBSpans, sanitizeRowSecrets } from './secrets.js';
import { memoryOp, memoryTables, type MemoryStore } from './store.js';
import {
  extractCanonicalTokens,
  MAX_FACT_CHARS,
  normalizeFact,
  validateSingleSentenceFact,
} from './typed-normalize.js';
import {
  buildEvidenceRow,
  collapseAndOrderTypedOps,
  createTypedBatchState,
  isTurnBlocked,
  planTypedWrite,
  resolveOrCreateRecord,
  type TypedBatchState,
  type TypedFactRow,
  type TypedLegacyRefRow,
  type TypedMemoryType,
  type TypedVerifiedEvidence,
  type TypedWriteMeta,
} from './typed.js';
import {
  findFactById,
  findFactByLegacyRef,
  formatStandingOrderFact,
  getLegacyRef,
  groupOps,
  isActiveLegacyRef,
  listLegacyRefsForFact,
  parseOrderTs,
  pushSummaryInvalidationOps,
  reconcilePreviousStandingOrderFact,
  resolveCanonicalFact,
  standingOrderSourceVersion,
} from './typed-migrate-helpers.js';

export { formatStandingOrderFact };

function hasStandingOrderEvidence(
  store: MemoryStore,
  factId: string,
  legacyRef: string,
  batchState?: TypedBatchState,
): boolean {
  const pending = batchState?.evidenceRows?.get(factId);
  if (pending?.some(e => e.conversation_id === 'standing_order' && e.request_id === legacyRef)) {
    return true;
  }
  try {
    const row = store.db
      .prepare("SELECT 1 FROM memory_fact_evidence WHERE fact_id=? AND conversation_id='standing_order' AND request_id=? LIMIT 1")
      .get(factId, legacyRef);
    return Boolean(row);
  } catch {
    return false;
  }
}

function resolveScopedWorkstreamMeta(
  store: MemoryStore,
  scope: string,
  date: string,
  batchState?: TypedBatchState,
): { initial: TypedWriteMeta; fallbacks: TypedWriteMeta[] } {
  const parts = scope.replace(/[/\\]+$/, '').split(/[/\\]/).filter(Boolean);
  const baseName = parts.at(-1) || 'project';

  // First check if a workstream record already holds an active/existing fact with this exact scope (#21).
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
  const parentDir = parts.length >= 2 ? parts.at(-2)! : '';
  const fallbacks: TypedWriteMeta[] = [];
  if (parentDir) {
    fallbacks.push({ name: `${baseName} (${parentDir})`, scope, date });
  }
  fallbacks.push({ name: `${baseName} (${scopeHash})`, scope, date });
  fallbacks.push({ name: `project-${scopeHash}`, scope, date });
  return { initial: { name: baseName, scope, date }, fallbacks };
}

/** Plan idempotent sync of one StandingOrder (upsert or delete) into `behavior/rules`. */
export function planStandingOrderSync(
  store: MemoryStore,
  event: { kind: 'upsert'; order: StandingOrder } | { kind: 'delete'; id: string },
  now: number,
  batchState?: TypedBatchState,
): readonly Op[] {
  const rawId = event.kind === 'upsert' ? event.order.id : event.id;
  const legacyRef = `standing_order:${rawId}`;
  const groupId = `standing_order:${rawId}`;

  const existingRef = getLegacyRef(store, legacyRef, batchState);
  const directFact =
    findFactById(store, existingRef?.fact_id, batchState) ??
    findFactByLegacyRef(store, legacyRef, batchState);
  const existing = resolveCanonicalFact(store, directFact, batchState);

  if (event.kind === 'delete') {
    const ops: Op[] = [];
    reconcilePreviousStandingOrderFact(
      store,
      ops,
      legacyRef,
      existing,
      'standing_order_deleted',
      false,
      now,
      batchState,
    );
    if (existingRef && existingRef.suppressed !== 1) {
      const nextRef: TypedLegacyRefRow = { ...existingRef, suppressed: 1, updated_at: now };
      batchState?.legacyRefs?.set(legacyRef, nextRef);
      ops.push(
        memoryOp('memory_legacy_refs', nextRef as unknown as MindValue, existingRef as unknown as MindValue),
      );
    } else if (!existingRef && existing) {
      const nextRef: TypedLegacyRefRow = {
        legacy_ref: legacyRef,
        fact_id: existing.id,
        source_version: null,
        suppressed: 1,
        updated_at: now,
      };
      batchState?.legacyRefs?.set(legacyRef, nextRef);
      ops.push(memoryOp('memory_legacy_refs', nextRef as unknown as MindValue));
    }
    return groupOps(ops, groupId);
  }

  // Guard COMPLETE standing order (including id, scope, title, instructions, boundaries, and assembled sentence, #6, #10).
  const guarded = guardStandingOrderFields(event.order);
  if (guarded.blocked) {
    const ops: Op[] = [];
    reconcilePreviousStandingOrderFact(
      store,
      ops,
      legacyRef,
      existing,
      'secret_blocked',
      false,
      now,
      batchState,
    );
    if (existingRef && existingRef.suppressed !== 1) {
      const nextRef: TypedLegacyRefRow = { ...existingRef, suppressed: 1, updated_at: now };
      batchState?.legacyRefs?.set(legacyRef, nextRef);
      ops.push(
        memoryOp('memory_legacy_refs', nextRef as unknown as MindValue, existingRef as unknown as MindValue),
      );
    }
    return groupOps(ops, groupId);
  }

  const order = guarded.order;
  const sourceVersion = standingOrderSourceVersion(order);
  const factText = formatStandingOrderFact(order);
  const finalSentenceSpans = detectSecrets(factText);
  if (finalSentenceSpans.length > 0) {
    // Defense-in-depth (#6): never persist an assembled sentence that triggers secret/PII detection.
    const ops: Op[] = [];
    reconcilePreviousStandingOrderFact(
      store,
      ops,
      legacyRef,
      existing,
      'secret_blocked',
      false,
      now,
      batchState,
    );
    if (existingRef && existingRef.suppressed !== 1) {
      const nextRef: TypedLegacyRefRow = { ...existingRef, suppressed: 1, updated_at: now };
      batchState?.legacyRefs?.set(legacyRef, nextRef);
      ops.push(
        memoryOp('memory_legacy_refs', nextRef as unknown as MindValue, existingRef as unknown as MindValue),
      );
    }
    return groupOps(ops, groupId);
  }

  // Enforce strict wire-contract fact length limit (MAX_FACT_CHARS = 1,000, #13).
  const sentenceCheck = validateSingleSentenceFact(factText, MAX_FACT_CHARS);
  const sanitizedScope = order.scope || null;

  // Source-version & suppression check (#10, #8, #25):
  // Semantic content + enabled state determine version (excluding updatedAt).
  // No-op saves with identical logical content preserve user suppression (`memory_forget`).
  if (existingRef && existingRef.source_version === sourceVersion) {
    if (existingRef.suppressed === 1) {
      return [];
    }
    if (
      order.enabled &&
      existing &&
      existing.status === 'active' &&
      hasStandingOrderEvidence(store, existing.id, legacyRef, batchState)
    ) {
      return [];
    }
    if (!order.enabled) {
      if (!existing || existing.status !== 'active') {
        return [];
      }
      // Disabled shared order whose canonical fact is retained by another active source is already reconciled (#25).
      const stillAttached =
        existing.legacy_ref === legacyRef || hasStandingOrderEvidence(store, existing.id, legacyRef, batchState);
      if (!stillAttached) {
        return [];
      }
    }
  }

  // Always allow disabling an order even if its updated disabled text would fail active-fact validation (#10).
  if (!order.enabled) {
    const ops: Op[] = [];
    if (!existing) {
      if (!sentenceCheck.ok) {
        const nextRef: TypedLegacyRefRow = {
          legacy_ref: legacyRef,
          fact_id: null,
          source_version: sourceVersion,
          suppressed: 0,
          updated_at: now,
        };
        batchState?.legacyRefs?.set(legacyRef, nextRef);
        ops.push(
          memoryOp('memory_legacy_refs', nextRef as unknown as MindValue, (existingRef ?? null) as unknown as MindValue),
        );
        return groupOps(ops, groupId);
      }
      const validatedFact = sentenceCheck.fact;
      const normalized = normalizeFact(validatedFact);
      const resolved = resolveOrCreateRecord(store, 'behavior', undefined, now, batchState?.records);
      if (!resolved.ok) return [];
      if (resolved.resolved.changed) {
        ops.push(
          memoryOp(
            'memory_records',
            resolved.resolved.record as unknown as MindValue,
            (resolved.resolved.before ?? null) as unknown as MindValue,
          ),
        );
        batchState?.records.set(resolved.resolved.record.path, resolved.resolved.record);
      }
      const factId = randomUUID();
      const row: TypedFactRow = {
        id: factId,
        record_path: 'behavior/rules',
        type: 'behavior',
        fact: validatedFact,
        normalized_fact: normalized,
        tokens_json: JSON.stringify(extractCanonicalTokens(validatedFact)),
        fact_date: localDay(parseOrderTs(order.createdAt, now)).date,
        valid_from: parseOrderTs(order.createdAt, now),
        valid_until: parseOrderTs(order.updatedAt, now),
        status: 'forgotten',
        superseded_by: null,
        provenance_origin: 'migration',
        source: 'migrated',
        confidence: 1.0,
        scope: sanitizedScope,
        legacy_ref: legacyRef,
        created_at: parseOrderTs(order.createdAt, now),
        updated_at: parseOrderTs(order.updatedAt, now),
        forgotten_at: parseOrderTs(order.updatedAt, now),
        forget_reason: 'standing_order_disabled',
      };
      ops.push(memoryOp('memory_facts', row as unknown as MindValue));
      ops.push(
        memoryOp(
          'memory_fact_evidence',
          buildEvidenceRow(
            factId,
            'migration',
            now,
            { conversationId: 'standing_order', requestId: legacyRef },
            '',
            0,
            0,
            'system',
          ) as unknown as MindValue,
        ),
      );
      batchState?.facts.set(row.id, row);
      const nextRef: TypedLegacyRefRow = {
        legacy_ref: legacyRef,
        fact_id: factId,
        source_version: sourceVersion,
        suppressed: 0,
        updated_at: now,
      };
      batchState?.legacyRefs?.set(legacyRef, nextRef);
      ops.push(
        memoryOp('memory_legacy_refs', nextRef as unknown as MindValue, (existingRef ?? null) as unknown as MindValue),
      );
      return groupOps(ops, groupId);
    }

    reconcilePreviousStandingOrderFact(
      store,
      ops,
      legacyRef,
      existing,
      'standing_order_disabled',
      false,
      now,
      batchState,
    );
    const nextRef: TypedLegacyRefRow = {
      legacy_ref: legacyRef,
      fact_id: existing.id,
      source_version: sourceVersion,
      suppressed: 0,
      updated_at: now,
    };
    batchState?.legacyRefs?.set(legacyRef, nextRef);
    ops.push(
      memoryOp('memory_legacy_refs', nextRef as unknown as MindValue, (existingRef ?? null) as unknown as MindValue),
    );
    return groupOps(ops, groupId);
  }

  // Enabled order
  if (!sentenceCheck.ok) {
    return [];
  }
  const validatedFact = sentenceCheck.fact;
  const normalized = normalizeFact(validatedFact);
  if (existing && existing.status === 'active' && existing.normalized_fact === normalized && existing.scope === sanitizedScope) {
    const fastOps: Op[] = [];
    const needsRefUpdate =
      !existingRef ||
      existingRef.fact_id !== existing.id ||
      existingRef.source_version !== sourceVersion ||
      existingRef.suppressed !== 0;
    const needsEvidenceRestore = !hasStandingOrderEvidence(store, existing.id, legacyRef, batchState);
    if (needsEvidenceRestore) {
      const evRow = buildEvidenceRow(
        existing.id,
        'migration',
        now,
        { conversationId: 'standing_order', requestId: legacyRef },
        '',
        0,
        0,
        'system',
      );
      if (batchState?.evidenceRows) {
        const list = batchState.evidenceRows.get(existing.id) ?? [];
        list.push(evRow);
        batchState.evidenceRows.set(existing.id, list);
      }
      fastOps.push(memoryOp('memory_fact_evidence', evRow as unknown as MindValue));
    }
    if (needsRefUpdate) {
      const nextRef: TypedLegacyRefRow = {
        legacy_ref: legacyRef,
        fact_id: existing.id,
        source_version: sourceVersion,
        suppressed: 0,
        updated_at: now,
      };
      batchState?.legacyRefs?.set(legacyRef, nextRef);
      fastOps.push(
        memoryOp('memory_legacy_refs', nextRef as unknown as MindValue, (existingRef ?? null) as unknown as MindValue),
      );
    }
    return fastOps.length ? groupOps(fastOps, groupId) : [];
  }

  // Reconcile any prior active/sleep-merged fact for this standing order before projecting the new sentence (#17).
  const ops: Op[] = [];
  const effectiveBatch = batchState ?? createTypedBatchState();
  reconcilePreviousStandingOrderFact(
    store,
    ops,
    legacyRef,
    existing,
    'standing_order_updated',
    true,
    now,
    effectiveBatch,
  );

  // Route enabled standing-order projection through the shared typed planner so write-time dedup,
  // sentence validation, secret scanning, and summary invalidation apply uniformly (#26).
  const plan = planTypedWrite(
    store,
    {
      type: 'behavior',
      fact: validatedFact,
      meta: {
        date: localDay(now).date,
        ...(sanitizedScope ? { scope: sanitizedScope } : {}),
      },
    },
    {
      provenance: 'owner',
      source: 'migrated',
      confidence: 1.0,
      now,
      scope: sanitizedScope,
      legacyRef,
      legacySourceVersion: sourceVersion,
      allowLegacyRefUpdate: true,
      evidenceList: [
        {
          turn: { conversationId: 'standing_order', requestId: legacyRef },
          provenanceOrigin: 'migration',
          role: 'system',
          quote: '',
          start: 0,
          end: 0,
        },
      ],
    },
    effectiveBatch,
  );

  if (
    plan.action === 'written' ||
    plan.action === 'dedup_exact' ||
    plan.action === 'dedup_near_merged' ||
    plan.action === 'dedup_near_refined'
  ) {
    ops.push(...plan.ops);
  }
  return groupOps(ops, groupId);
}

/**
 * Reconcile a superseded/rewound legacy graph node with its typed projection (#29).
 * Invalidates the superseded node's typed projection if no other active source supports it,
 * and optionally projects the replacement procedure node in the same changeset.
 */
function flattenLegacyProcedureText(rawText: string): string {
  const cleaned = rawText
    .split(/\r?\n/)
    .map(line => line.trim().replace(/^(?:[-*•]\s+|\d+[.)]\s+)/u, '').trim())
    .filter(Boolean)
    .join('; ');
  return flattenStandingOrderClause(cleaned);
}

function prepareLegacyProcedureFact(
  rawContent: string,
  rawTitle: string,
  scope: string | null,
  quotes: readonly string[],
): { ok: true; fact: string } | { ok: false; reason: string } {
  const rawText = rawContent.trim() || rawTitle.trim();
  const flattened = flattenLegacyProcedureText(rawText);
  const collapsed = flattened ? `${flattened}.` : '';
  if (!collapsed) return { ok: false, reason: 'fact_empty' };

  // Scan FULL untruncated text/title/scope/quotes BEFORE bounding to MAX_FACT_CHARS (#11).
  const fullChecks = [rawContent, rawTitle, rawText, collapsed, ...(scope ? [scope] : []), ...quotes];
  for (const field of fullChecks) {
    if (!field) continue;
    const spans = detectSecrets(field);
    if (spans.some(s => s.tier === 'tier_a')) {
      return { ok: false, reason: 'secret_or_pii_blocked' };
    }
  }
  if (scope && detectSecrets(scope).length > 0) {
    return { ok: false, reason: 'secret_or_pii_blocked' };
  }

  let effective = collapsed;
  const collapsedSpans = detectSecrets(collapsed);
  if (collapsedSpans.length > 0) {
    effective = redactTierBSpans(collapsed, collapsedSpans);
    if (countSubstantiveRemainingTokens(effective) < 4) {
      return { ok: false, reason: 'secret_or_pii_blocked' };
    }
  }
  const bounded =
    effective.length > MAX_FACT_CHARS ? `${effective.slice(0, MAX_FACT_CHARS - 3).trimEnd()}...` : effective;
  return { ok: true, fact: bounded };
}

export function planLegacyNodeSupersessionSync(
  store: MemoryStore,
  supersededNodeId: string,
  replacementNode:
    | {
        id: string;
        kind: string;
        source: string;
        title: string;
        content: string;
        scope: string | null;
        confidence: number;
        created_at: number;
        valid_from: number | null;
        evidence: readonly {
          conversation_id: string;
          request_id: string;
          role: 'owner' | 'wivyn';
          quote: string;
          start: number;
          end: number;
        }[];
      }
    | undefined,
  now: number,
  batchState?: TypedBatchState,
  options?: { ownerOrigin?: boolean | undefined },
): { ops: readonly Op[]; rejectedReason?: string | undefined } {
  const ops: Op[] = [];
  const effectiveBatch = batchState ?? createTypedBatchState();
  const oldRef = `node:${supersededNodeId}`;
  const existingRef = getLegacyRef(store, oldRef, effectiveBatch);
  const directFact =
    findFactById(store, existingRef?.fact_id, effectiveBatch) ??
    findFactByLegacyRef(store, oldRef, effectiveBatch);
  const canonicalFact = resolveCanonicalFact(store, directFact, effectiveBatch);

  const isProtectedCanonical =
    canonicalFact !== undefined &&
    (canonicalFact.type === 'behavior' || canonicalFact.type === 'user_profile');

  const isOwnerRpc = Boolean(options?.ownerOrigin);

  // #12 & #24: Never let a non-owner-evidenced introspection replacement invalidate a protected typed
  // projection (behavior / user_profile), while permitting direct owner RPC (`memory.revise`) on
  // evidence-free migrated procedures.
  if (isProtectedCanonical && replacementNode && !isOwnerRpc) {
    const hasOwnerEv = replacementNode.evidence.some(ev => ev.role === 'owner');
    if (!hasOwnerEv) {
      return { ops: [], rejectedReason: 'provenance_owner_required' };
    }
  }

  // Validate replacement projection BEFORE forgetting the old projection so failure is atomic (#11).
  if (replacementNode && replacementNode.kind === 'procedure') {
    const scope = replacementNode.scope ? replacementNode.scope.trim() || null : null;
    const eligible = scope !== null || replacementNode.source === 'told';
    if (eligible) {
      const hasOwnerEvidence = replacementNode.evidence.some(ev => ev.role === 'owner');
      if (!scope && !isOwnerRpc && replacementNode.evidence.length > 0 && !hasOwnerEvidence) {
        return { ops: [], rejectedReason: 'provenance_owner_required' };
      }
      if (
        replacementNode.evidence.some(ev =>
          isTurnBlocked(store, { conversationId: ev.conversation_id, requestId: ev.request_id }),
        )
      ) {
        return { ops: [], rejectedReason: 'forgotten_evidence' };
      }
    }
  }

  if (canonicalFact && canonicalFact.status === 'active') {
    const otherRefs = listLegacyRefsForFact(store, canonicalFact.id, effectiveBatch).filter(
      r => r.legacy_ref !== oldRef && isActiveLegacyRef(store, r, effectiveBatch),
    );
    // Check independent typed evidence (e.g. owner RPC `conversation_id = 'owner'` or independent real turns)
    // not originating solely from `supersededNodeId` (#15).
    const supersededNodeEvTurns = new Set<string>([JSON.stringify(['legacy_node', oldRef])]);
    for (const row of store.db
      .prepare('SELECT conversation_id, request_id FROM evidence WHERE node_id=?')
      .all(supersededNodeId) as { conversation_id: string; request_id: string }[]) {
      supersededNodeEvTurns.add(JSON.stringify([row.conversation_id, row.request_id]));
    }
    const factEvRows = store.db
      .prepare('SELECT * FROM memory_fact_evidence WHERE fact_id=?')
      .all(canonicalFact.id) as { conversation_id: string; request_id: string }[];
    const hasIndependentTypedEvidence = factEvRows.some(ev => {
      const key = JSON.stringify([ev.conversation_id, ev.request_id]);
      if (supersededNodeEvTurns.has(key)) return false;
      if (ev.conversation_id === 'migration' || ev.conversation_id === 'sleep') return false;
      if (ev.conversation_id === 'standing_order') {
        const ref = getLegacyRef(store, ev.request_id, effectiveBatch);
        return Boolean(ref && isActiveLegacyRef(store, ref, effectiveBatch));
      }
      if (ev.conversation_id === 'legacy_node' && ev.request_id.startsWith('node:')) {
        if (ev.request_id === oldRef) return false;
        const ref = getLegacyRef(store, ev.request_id, effectiveBatch);
        if (ref && !isActiveLegacyRef(store, ref, effectiveBatch)) return false;
        const nid = ev.request_id.slice('node:'.length);
        return Boolean(
          store.db.prepare("SELECT 1 FROM nodes WHERE id=? AND status IN ('active','archived') AND rewound=0").get(nid),
        );
      }
      // Real conversation turns AND independent owner RPC (`conversation_id = 'owner'`) survive!
      return true;
    });
    const hasOtherActiveSource = otherRefs.length > 0 || hasIndependentTypedEvidence;
    if (!hasOtherActiveSource) {
      const forgotten: TypedFactRow = {
        ...canonicalFact,
        status: 'forgotten',
        valid_until: now,
        updated_at: now,
        forgotten_at: now,
        forget_reason: 'legacy_node_superseded',
      };
      effectiveBatch.facts.set(forgotten.id, forgotten);
      ops.push(memoryOp('memory_facts', sanitizeRowSecrets(forgotten, memoryTables.memory_facts.keys) as unknown as MindValue, sanitizeRowSecrets(canonicalFact, memoryTables.memory_facts.keys) as unknown as MindValue));
      pushSummaryInvalidationOps(store, ops, canonicalFact.record_path, now, effectiveBatch);
    } else {
      // Preserve independent support: detach only the superseded legacy node's synthetic evidence/ref (#15).
      const syntheticEvRows = store.db
        .prepare("SELECT * FROM memory_fact_evidence WHERE fact_id=? AND conversation_id='legacy_node' AND request_id=?")
        .all(canonicalFact.id, oldRef);
      for (const evRow of syntheticEvRows) {
        ops.push(memoryOp('memory_fact_evidence', null, evRow as unknown as MindValue));
      }
      if (canonicalFact.legacy_ref === oldRef) {
        const transferred: TypedFactRow = {
          ...canonicalFact,
          legacy_ref: otherRefs[0]?.legacy_ref ?? null,
          updated_at: now,
        };
        effectiveBatch.facts.set(transferred.id, transferred);
        ops.push(
          memoryOp(
            'memory_facts',
            sanitizeRowSecrets(transferred, memoryTables.memory_facts.keys) as unknown as MindValue,
            sanitizeRowSecrets(canonicalFact, memoryTables.memory_facts.keys) as unknown as MindValue,
          ),
        );
      }
    }
  }

  if (existingRef && existingRef.suppressed !== 1) {
    const nextRef: TypedLegacyRefRow = { ...existingRef, suppressed: 1, updated_at: now };
    effectiveBatch.legacyRefs?.set(oldRef, nextRef);
    ops.push(memoryOp('memory_legacy_refs', nextRef as unknown as MindValue, existingRef as unknown as MindValue));
  }

  if (replacementNode && replacementNode.kind === 'procedure') {
    const scope = replacementNode.scope ? replacementNode.scope.trim() || null : null;
    const eligible = scope !== null || replacementNode.source === 'told';
    if (eligible) {
      const prepared = prepareLegacyProcedureFact(
        replacementNode.content,
        replacementNode.title,
        scope,
        replacementNode.evidence.map(e => e.quote),
      );
      if (!prepared.ok) {
        return { ops: [], rejectedReason: prepared.reason };
      }
      const bounded = prepared.fact;
      const type: TypedMemoryType = scope ? 'workstream' : 'behavior';
      const dateStr = localDay(replacementNode.created_at).date;
      const metaCandidates: TypedWriteMeta[] = scope
        ? (() => {
            const resolvedMeta = resolveScopedWorkstreamMeta(store, scope, dateStr, effectiveBatch);
            return [resolvedMeta.initial, ...resolvedMeta.fallbacks];
          })()
        : [{ date: dateStr }];
      const newLegacyRef = `node:${replacementNode.id}`;
      const evidenceList: TypedVerifiedEvidence[] | undefined = replacementNode.evidence.length
        ? replacementNode.evidence.map(ev => ({
            turn: { conversationId: ev.conversation_id, requestId: ev.request_id },
            provenanceOrigin: ev.role === 'owner' ? 'owner' : 'migration',
            role: ev.role,
            quote: ev.quote,
            start: ev.start,
            end: ev.end,
          }))
        : isOwnerRpc
          ? undefined
          : [
              {
                turn: { conversationId: 'legacy_node', requestId: newLegacyRef },
                provenanceOrigin: 'migration',
                role: 'system',
                quote: '',
                start: 0,
                end: 0,
              },
            ];
      const rawConf = Number(replacementNode.confidence ?? 0.9);
      const normalizedConf = Number.isFinite(rawConf)
        ? rawConf > 1
          ? ([0.6, 0.75, 0.9][Math.min(3, Math.max(1, Math.round(rawConf))) - 1] ?? 0.9)
          : Math.min(1, Math.max(0, rawConf))
        : 0.9;
      let plan = planTypedWrite(
        store,
        { type, fact: bounded, meta: metaCandidates[0]! },
        {
          provenance: isOwnerRpc ? 'owner' : 'migration',
          source: isOwnerRpc ? 'told' : 'migrated',
          confidence: normalizedConf,
          now,
          validFrom: replacementNode.valid_from ?? replacementNode.created_at,
          scope,
          legacyRef: newLegacyRef,
          evidenceList,
        },
        effectiveBatch,
      );
      for (let i = 1; i < metaCandidates.length && plan.action === 'rejected' && plan.reason === 'record_slug_collision'; i++) {
        plan = planTypedWrite(
          store,
          { type, fact: bounded, meta: metaCandidates[i]! },
          {
            provenance: isOwnerRpc ? 'owner' : 'migration',
            source: isOwnerRpc ? 'told' : 'migrated',
            confidence: normalizedConf,
            now,
            validFrom: replacementNode.valid_from ?? replacementNode.created_at,
            scope,
            legacyRef: newLegacyRef,
            evidenceList,
          },
          effectiveBatch,
        );
      }
      if (
        plan.action === 'written' ||
        plan.action === 'dedup_exact' ||
        plan.action === 'dedup_near_merged' ||
        plan.action === 'dedup_near_refined'
      ) {
        ops.push(...plan.ops);
      } else {
        // Atomic refusal (#11): never forget the old projection without a valid replacement!
        return {
          ops: [],
          rejectedReason: plan.action === 'blocked_secret' ? 'secret_or_pii_blocked' : plan.action === 'rejected' ? plan.reason : 'migration_rejected',
        };
      }
    }
  }

  return { ops };
}

/**
 * Plan idempotent startup migration of legacy `procedure` nodes (both global `source='told'` and
 * scoped procedures per ADR-0034 §8) and bidirectional `standing_orders` sync.
 * Pass `standingOrders = null | undefined` when automations storage is unavailable (#30).
 */
export function planLegacyMigration(
  store: MemoryStore,
  standingOrders: readonly StandingOrder[] | null | undefined,
  now: number,
): readonly Op[] {
  const ops: Op[] = [];
  const batchState = createTypedBatchState();

  // 0. Reconcile any previously migrated legacy graph nodes that have since been superseded/rewound (#29).
  const migratedNodeIds = new Set<string>();
  try {
    for (const row of store.db
      .prepare("SELECT legacy_ref FROM memory_legacy_refs WHERE legacy_ref LIKE 'node:%' AND suppressed=0")
      .all() as { legacy_ref: string }[]) {
      migratedNodeIds.add(row.legacy_ref.slice('node:'.length));
    }
  } catch {
    // Ignore if table absent.
  }
  for (const row of store.db
    .prepare("SELECT legacy_ref FROM memory_facts WHERE status='active' AND legacy_ref LIKE 'node:%'")
    .all() as { legacy_ref: string }[]) {
    migratedNodeIds.add(row.legacy_ref.slice('node:'.length));
  }
  for (const nodeId of migratedNodeIds) {
    const nodeRow = store.db.prepare('SELECT status, rewound FROM nodes WHERE id=?').get(nodeId) as
      | { status: string; rewound: number }
      | undefined;
    // Only superseded or rewound legacy nodes invalidate their typed projection; routine archival does not (#16).
    if (nodeRow && (nodeRow.status === 'superseded' || Number(nodeRow.rewound) !== 0)) {
      ops.push(...planLegacyNodeSupersessionSync(store, nodeId, undefined, now, batchState).ops);
    }
  }

  // 1. Migrate active, non-rewound `procedure` nodes per ADR-0034 §8 (#25):
  //    Branch A: global (`scope IS NULL`) procedures with `source = 'told'` -> `behavior/rules`
  //    Branch B: scoped (`scope IS NOT NULL`) procedures (any source) -> `workstream/<slug(basename(scope))>`
  const legacyProcedures = store.db
    .prepare(
      "SELECT * FROM nodes WHERE kind='procedure' AND status='active' AND rewound=0 AND ((source='told' AND scope IS NULL) OR scope IS NOT NULL) ORDER BY created_at ASC, id ASC",
    )
    .all() as Record<string, unknown>[];

  for (const node of legacyProcedures) {
    const nodeId = String(node.id);
    const legacyRef = `node:${nodeId}`;
    // Check BOTH memory_legacy_refs (including deduplicated/merged/forgotten sources) and memory_facts (#18).
    if (getLegacyRef(store, legacyRef, batchState)) continue;
    if (store.db.prepare('SELECT 1 FROM memory_facts WHERE legacy_ref=?').get(legacyRef)) continue;

    const scope = node.scope ? String(node.scope).trim() || null : null;
    const createdAt = Number(node.created_at ?? now);
    const validFrom = Number(node.valid_from ?? createdAt);

    // Load original legacy node evidence so turn erasure propagates cleanly (#12).
    const evidenceRows = store.db
      .prepare('SELECT * FROM evidence WHERE node_id=? ORDER BY start ASC')
      .all(nodeId) as {
      conversation_id: string;
      request_id: string;
      role: 'owner' | 'wivyn';
      quote: string;
      start: number;
      end: number;
    }[];

    const prepared = prepareLegacyProcedureFact(
      String(node.content ?? ''),
      String(node.title ?? ''),
      scope,
      evidenceRows.map(e => e.quote),
    );
    if (!prepared.ok) continue;
    const bounded = prepared.fact;

    if (
      evidenceRows.some(ev =>
        isTurnBlocked(store, { conversationId: ev.conversation_id, requestId: ev.request_id }),
      )
    ) {
      continue;
    }

    const hasOwnerEvidence = evidenceRows.some(ev => ev.role === 'owner');
    // Post-M5 or evidenced non-owner graph writes MUST NOT be promoted into behavior/rules (#5).
    if (!scope && evidenceRows.length > 0 && !hasOwnerEvidence) {
      continue;
    }

    const dateStr = localDay(createdAt).date;
    let type: TypedMemoryType = 'behavior';
    let metaCandidates: TypedWriteMeta[];
    if (scope) {
      type = 'workstream';
      const resolvedMeta = resolveScopedWorkstreamMeta(store, scope, dateStr, batchState);
      metaCandidates = [resolvedMeta.initial, ...resolvedMeta.fallbacks];
    } else {
      metaCandidates = [{ date: dateStr }];
    }

    const evidenceList: TypedVerifiedEvidence[] = evidenceRows.length
      ? evidenceRows.map(ev => ({
          turn: { conversationId: ev.conversation_id, requestId: ev.request_id },
          provenanceOrigin: ev.role === 'owner' ? 'owner' : 'migration',
          role: ev.role,
          quote: ev.quote,
          start: ev.start,
          end: ev.end,
        }))
      : [
          {
            turn: { conversationId: 'legacy_node', requestId: legacyRef },
            provenanceOrigin: 'migration',
            role: 'system',
            quote: '',
            start: 0,
            end: 0,
          },
        ];

    // Keep migration origin distinct from supporting evidence origin per ADR-0034 §8 (#25).
    // Disambiguate colliding scoped project basenames cleanly so mandatory migration never silently drops valid procedures (#21).
    let plan = planTypedWrite(
      store,
      { type, fact: bounded, meta: metaCandidates[0]! },
      {
        provenance: 'migration',
        source: 'migrated',
        confidence: Number(node.confidence ?? 0.9),
        now,
        validFrom,
        scope,
        legacyRef,
        evidenceList,
      },
      batchState,
    );
    for (let i = 1; i < metaCandidates.length && plan.action === 'rejected' && plan.reason === 'record_slug_collision'; i++) {
      plan = planTypedWrite(
        store,
        { type, fact: bounded, meta: metaCandidates[i]! },
        {
          provenance: 'migration',
          source: 'migrated',
          confidence: Number(node.confidence ?? 0.9),
          now,
          validFrom,
          scope,
          legacyRef,
          evidenceList,
        },
        batchState,
      );
    }
    if (
      plan.action === 'written' ||
      plan.action === 'dedup_exact' ||
      plan.action === 'dedup_near_merged' ||
      plan.action === 'dedup_near_refined'
    ) {
      ops.push(...plan.ops);
    }
  }

  // 2 & 3. Standing-order forward sync and reverse reconciliation ONLY when automations storage is available (#30).
  if (standingOrders !== null && standingOrders !== undefined) {
    const presentOrderRefs = new Set<string>();
    for (const order of standingOrders) {
      presentOrderRefs.add(`standing_order:${order.id}`);
      ops.push(...planStandingOrderSync(store, { kind: 'upsert', order }, now, batchState));
    }

    // Reverse reconciliation (#11): inspect ALL authoritative standing_order refs (including IDs containing `:prev:`).
    const orphanedOrderIds = new Set<string>();
    try {
      for (const row of store.db
        .prepare("SELECT legacy_ref FROM memory_legacy_refs WHERE legacy_ref LIKE 'standing_order:%' AND suppressed=0")
        .all() as { legacy_ref: string }[]) {
        if (!presentOrderRefs.has(row.legacy_ref)) {
          orphanedOrderIds.add(row.legacy_ref.slice('standing_order:'.length));
        }
      }
    } catch {
      // Ignore if table absent.
    }
    for (const row of store.db
      .prepare("SELECT legacy_ref FROM memory_facts WHERE status='active' AND legacy_ref LIKE 'standing_order:%'")
      .all() as { legacy_ref: string }[]) {
      if (!presentOrderRefs.has(row.legacy_ref)) {
        orphanedOrderIds.add(row.legacy_ref.slice('standing_order:'.length));
      }
    }
    for (const id of orphanedOrderIds) {
      ops.push(...planStandingOrderSync(store, { kind: 'delete', id }, now, batchState));
    }
  }

  // 4. Dependency-ordered collapse with unified atomic groups per dependent unit (#17).
  return collapseAndOrderTypedOps(ops, 'migrate');
}
