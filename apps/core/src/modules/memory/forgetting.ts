import { randomUUID } from 'node:crypto';
import type { ForgetTarget } from './types.js';
import type { MindValue, Op } from '../../runtime/mind.js';
import { canonical } from '../../runtime/mind-store.js';
import { memoryOp, type MemoryStore } from './store.js';
import { appendSlugSuffix, slugifyRecordName } from './typed-normalize.js';

function parseStringArray(raw: unknown): string[] {
  try {
    const parsed = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function isProtectedType(type: unknown): boolean {
  return type === 'user_profile' || type === 'behavior';
}

function hasSurvivingOwnerSupport(remainingEv: readonly Record<string, unknown>[]): boolean {
  return remainingEv.some(
    ev => String(ev.provenance_origin ?? '') === 'owner' && String(ev.role ?? '') === 'owner',
  );
}

export function forgetting(store: MemoryStore) {
  return (target: ForgetTarget, now: number): { ops: readonly Op[] } => {
    if (!target.turns.length) throw new Error('empty_forget_turns');
    const positions = [...new Map(target.turns.map(turn => [canonical(turn), turn])).values()];
    const tombstoneSpans: [string, string][] = positions.map(turn => [turn.conversationId, turn.requestId]);
    const tombstones = [
      memoryOp('tombstones', {
        id: randomUUID(),
        scope: 'turns',
        spans: JSON.stringify(tombstoneSpans),
        created_at: now,
      }),
    ];
    const ops: Op[] = [...tombstones];
    const uniqueErasedRefs = positions;
    const erasedRefsJson = JSON.stringify(uniqueErasedRefs);

    // Typed memory hard erasure (#8, #9, #12, #15, #18, #28):
    // 1. Delete matching memory_fact_evidence and orphan/invariant-violating memory_facts.
    // 3. Revalidate protected evidence invariant after every evidence removal (#18).
    // 4. Distinguish inherited refinement lineage from newly-authored detail evidence (#28) and repair supersession chains (#9).
    // 5. Reconstruct unsupported record metadata (name, aliases, goal, lifecycle_status, summary) and delete empty records (#8).
    if (uniqueErasedRefs.length) {
      const matchedFactEvidence = uniqueErasedRefs.length
        ? store.db
            .prepare(
              "SELECT e.* FROM memory_fact_evidence e JOIN json_each(?) t ON e.conversation_id=json_extract(t.value,'$.conversationId') AND e.request_id=json_extract(t.value,'$.requestId')",
            )
            .all(erasedRefsJson)
        : [];
      const matchedEvByFact = new Map<string, Record<string, unknown>[]>();
      const affectedFactIds = new Set<string>();
      for (const row of matchedFactEvidence) {
        const fid = String(row.fact_id);
        affectedFactIds.add(fid);
        const list = matchedEvByFact.get(fid) ?? [];
        list.push(row);
        matchedEvByFact.set(fid, list);
      }

      const deletedFactIds = new Set<string>();
      const deletedFacts: Record<string, unknown>[] = [];
      const extraFactEvidenceDeletes: Record<string, unknown>[] = [];
      const factUpdates = new Map<string, { before: Record<string, unknown>; after: Record<string, unknown> }>();

      const markFactDeleted = (factRow: Record<string, unknown>, remainingEv: readonly Record<string, unknown>[]) => {
        const fid = String(factRow.id);
        if (deletedFactIds.has(fid)) return;
        deletedFactIds.add(fid);
        deletedFacts.push(factRow);
        factUpdates.delete(fid);
        for (const evRow of remainingEv) {
          extraFactEvidenceDeletes.push(evRow);
        }
      };

      for (const factId of affectedFactIds) {
        const factRow = store.db.prepare('SELECT * FROM memory_facts WHERE id=?').get(factId);
        if (!factRow) continue;
        const remainingEv = store.db
          .prepare(
            "SELECT e.* FROM memory_fact_evidence e WHERE e.fact_id=? AND NOT EXISTS (SELECT 1 FROM json_each(?) t WHERE e.conversation_id=json_extract(t.value,'$.conversationId') AND e.request_id=json_extract(t.value,'$.requestId'))",
          )
          .all(factId, erasedRefsJson);

        if (remainingEv.length === 0) {
          markFactDeleted(factRow, remainingEv);
          continue;
        }

        // #18: Revalidate protected evidence invariant after every evidence removal.
        if (isProtectedType(factRow.type) && !hasSurvivingOwnerSupport(remainingEv)) {
          markFactDeleted(factRow, remainingEv);
          continue;
        }

        // #13 & #28: Distinguish inherited lineage evidence (present on superseded predecessor(s)) from newly authored
        // or multi-source merged contributions.
        const removedEv = matchedEvByFact.get(factId) ?? [];
        if (removedEv.length > 0) {
          const predecessors = store.db
            .prepare('SELECT id FROM memory_facts WHERE superseded_by=?')
            .all(factId) as { id: string }[];
          if (predecessors.length === 1) {
            const predEvRows = store.db
              .prepare('SELECT conversation_id, request_id FROM memory_fact_evidence WHERE fact_id=?')
              .all(predecessors[0]!.id) as { conversation_id: string; request_id: string }[];
            const predTurns = new Set(predEvRows.map(r => JSON.stringify([r.conversation_id, r.request_id])));
            const removedHadDirectAttestation = removedEv.some(
              r => !predTurns.has(JSON.stringify([String(r.conversation_id), String(r.request_id)])),
            );
            const remainingHasDirectAttestation = remainingEv.some(
              r => !predTurns.has(JSON.stringify([String(r.conversation_id), String(r.request_id)])),
            );
            // Because strictly weaker duplicates never attach directly onto richer facts (#5),
            // ANY surviving non-inherited evidence row is a genuine direct attestation (including
            // later independent `dedup_exact` reassertions #6).
            if (removedHadDirectAttestation && !remainingHasDirectAttestation) {
              markFactDeleted(factRow, remainingEv);
              continue;
            }
          } else if (predecessors.length >= 2) {
            // #13: Multi-source sleep merge combines independent contributors into one sentence.
            // If ANY contributing predecessor loses all its non-erased evidence (or is erased),
            // the merged sentence still contains that erased contributor's instruction -> erase the merged fact
            // so surviving predecessors are cleanly restored back to active below!
            const erasedTurnSet = new Set(
              uniqueErasedRefs.map(r => JSON.stringify([r.conversationId, r.requestId])),
            );
            const anyContributorErased = predecessors.some(pred => {
              const predEvRows = store.db
                .prepare('SELECT conversation_id, request_id FROM memory_fact_evidence WHERE fact_id=?')
                .all(pred.id) as { conversation_id: string; request_id: string }[];
              if (!predEvRows.length) return false;
              const hadErased = predEvRows.some(r =>
                erasedTurnSet.has(JSON.stringify([r.conversation_id, r.request_id])),
              );
              const hasSurviving = predEvRows.some(
                r => !erasedTurnSet.has(JSON.stringify([r.conversation_id, r.request_id])),
              );
              return hadErased && !hasSurviving;
            });
            if (anyContributorErased) {
              markFactDeleted(factRow, remainingEv);
              continue;
            }
          }
        }

        let nextRow: Record<string, unknown> = factRow;
        let rowChanged = false;

        // #18: If a non-protected owner-stamped fact lost all owner evidence and retains only non-owner evidence,
        // recompute its provenance_origin from the surviving evidence so it never keeps a stale owner stamp.
        if (
          !isProtectedType(factRow.type) &&
          String(nextRow.provenance_origin) === 'owner' &&
          !remainingEv.some(ev => String(ev.provenance_origin) === 'owner')
        ) {
          const survivingOrigin = String(remainingEv[0]!.provenance_origin ?? 'pulse');
          nextRow = { ...nextRow, provenance_origin: survivingOrigin, updated_at: now };
          rowChanged = true;
        }

        if (rowChanged) {
          factUpdates.set(factId, { before: factRow, after: nextRow });
        }
      }

      // Fixed-point propagation for chained multi-source merges AND refinements built on top of erased merges (#6):
      // 1. If any predecessor of a multi-source merge was marked deleted, delete the merged fact.
      // 2. If a single-predecessor refinement supersedes a deleted fact (e.g. a deleted multi-source merge),
      //    delete the refinement too whenever it lost its authoring turn (ev.created_at === fact.created_at)
      //    or inherited the deleted contributor without an independent surviving authoring turn.
      let propagated = true;
      while (propagated) {
        propagated = false;
        // Gather all non-deleted successors of currently deleted facts PLUS affectedFactIds.
        const candidateIds = new Set<string>(affectedFactIds);
        for (const delRow of deletedFacts) {
          if (typeof delRow.superseded_by === 'string' && !deletedFactIds.has(delRow.superseded_by)) {
            candidateIds.add(delRow.superseded_by);
          }
        }
        for (const factId of candidateIds) {
          if (deletedFactIds.has(factId)) continue;
          const predecessors = store.db
            .prepare('SELECT id FROM memory_facts WHERE superseded_by=?')
            .all(factId) as { id: string }[];
          if (predecessors.length === 0) continue;
          const anyPredDeleted = predecessors.some(p => deletedFactIds.has(p.id));
          if (!anyPredDeleted) continue;

          const factRow = store.db.prepare('SELECT * FROM memory_facts WHERE id=?').get(factId);
          if (!factRow) continue;
          const remainingEv = store.db
            .prepare(
              "SELECT e.* FROM memory_fact_evidence e WHERE e.fact_id=? AND NOT EXISTS (SELECT 1 FROM json_each(?) t WHERE e.conversation_id=json_extract(t.value,'$.conversationId') AND e.request_id=json_extract(t.value,'$.requestId'))",
            )
            .all(factId, erasedRefsJson);

          const allEvRows = store.db
            .prepare('SELECT * FROM memory_fact_evidence WHERE fact_id=?')
            .all(factId) as Record<string, unknown>[];
          const factEvKeys = new Set(
            allEvRows.map(ev => JSON.stringify([String(ev.conversation_id), String(ev.request_id)])),
          );
          // Only predecessors whose evidence was actually carried/merged onto `factRow` (or sleep-merged
          // contributors) are true lineage dependencies; a later materialized weaker duplicate (#5) does not
          // taint an independently authored richer fact when the weaker duplicate is erased!
          const deletedInheritedPreds = predecessors.filter(p => {
            if (!deletedFactIds.has(p.id)) return false;
            if (String(factRow.source ?? '') === 'reflected') return true;
            const pEv = store.db
              .prepare('SELECT conversation_id, request_id FROM memory_fact_evidence WHERE fact_id=?')
              .all(p.id) as { conversation_id: string; request_id: string }[];
            return pEv.some(e => factEvKeys.has(JSON.stringify([e.conversation_id, e.request_id])));
          });
          if (deletedInheritedPreds.length === 0) continue;

          let shouldDelete = false;
          if (predecessors.length >= 2 && String(factRow.source ?? '') === 'reflected') {
            shouldDelete = true;
          } else {
            const predTurns = new Set<string>();
            for (const p of predecessors) {
              const predEvRows = store.db
                .prepare('SELECT conversation_id, request_id FROM memory_fact_evidence WHERE fact_id=?')
                .all(p.id) as { conversation_id: string; request_id: string }[];
              for (const r of predEvRows) predTurns.add(JSON.stringify([r.conversation_id, r.request_id]));
            }
            const survivingDirectEv = remainingEv.filter(
              ev => !predTurns.has(JSON.stringify([String(ev.conversation_id), String(ev.request_id)])),
            );
            // If no independent non-inherited direct attestation survives, delete this descendant so
            // surviving non-erased ancestors restore cleanly (#6).
            if (survivingDirectEv.length === 0) {
              shouldDelete = true;
            }
          }

          if (shouldDelete) {
            markFactDeleted(factRow, remainingEv);
            propagated = true;
          }
        }
      }

      // Emit memory_fact_evidence deletes first (FK child of memory_facts).
      const deletedEvKeys = new Set<string>();
      for (const row of [...matchedFactEvidence, ...extraFactEvidenceDeletes]) {
        const key = JSON.stringify([row.fact_id, row.conversation_id, row.request_id, row.role, row.start]);
        if (deletedEvKeys.has(key)) continue;
        deletedEvKeys.add(key);
        ops.push(memoryOp('memory_fact_evidence', null, row as never));
      }

      // Emit fact provenance / canonical-ownership updates for surviving facts.
      for (const { before, after } of factUpdates.values()) {
        ops.push(memoryOp('memory_facts', after as never, before as never));
      }


      // Repair supersession chains on surviving predecessors before deleting facts (#9).
      const affectedRecordPaths = new Set<string>(deletedFacts.map(f => String(f.record_path)));
      if (deletedFactIds.size) {
        const deletedById = new Map(deletedFacts.map(f => [String(f.id), f]));
        const resolveSurvivingSuccessor = (
          startId: string,
        ): { successorId: string | null; terminalStatus: string } => {
          let cur: string | null = startId;
          let lastStatus = 'active';
          const visited = new Set<string>();
          while (cur && !visited.has(cur)) {
            visited.add(cur);
            if (!deletedFactIds.has(cur)) {
              return { successorId: cur, terminalStatus: lastStatus };
            }
            const delRow = deletedById.get(cur);
            lastStatus = String(delRow?.status ?? lastStatus);
            cur = delRow?.superseded_by ? String(delRow.superseded_by) : null;
          }
          return { successorId: null, terminalStatus: lastStatus };
        };

        for (const row of store.db.prepare('SELECT * FROM memory_facts WHERE superseded_by IS NOT NULL').all()) {
          const rowId = String(row.id);
          const supId = String(row.superseded_by);
          if (!deletedFactIds.has(supId)) continue;
          if (deletedFactIds.has(rowId)) {
            continue;
          }
          const current = factUpdates.get(rowId)?.after ?? row;
          const { successorId, terminalStatus } = resolveSurvivingSuccessor(supId);
          let repaired: Record<string, unknown>;
          if (successorId) {
            repaired = { ...current, superseded_by: successorId, updated_at: now };
          } else if (String(current.status) === 'superseded' && terminalStatus !== 'forgotten') {
            // Earlier truth was superseded only by the now-erased refinement/merge: restore it to active (#9).
            repaired = {
              ...current,
              status: 'active',
              valid_until: null,
              superseded_by: null,
              updated_at: now,
            };
            affectedRecordPaths.add(String(current.record_path));
          } else {
            repaired = { ...current, superseded_by: null, updated_at: now };
          }
          const existingOp = ops.find(op => op.op === 'memory_facts' && op.id === JSON.stringify([rowId]));
          if (existingOp) existingOp.after = repaired as never;
          else ops.push(memoryOp('memory_facts', repaired as never, row as never));
        }
        // Delete facts in topological order: any deleted predecessor (whose superseded_by points to another
        // deleted fact) MUST be deleted BEFORE its deleted successor so self-FK superseded_by never fails (#6).
        const orderedDeletes: Record<string, unknown>[] = [];
        const delVisit = new Map<string, 'visiting' | 'visited'>();
        const predsInDeleted = new Map<string, Record<string, unknown>[]>();
        for (const factRow of deletedFacts) {
          const sup = typeof factRow.superseded_by === 'string' ? factRow.superseded_by : null;
          if (sup && deletedFactIds.has(sup)) {
            const list = predsInDeleted.get(sup) ?? [];
            list.push(factRow);
            predsInDeleted.set(sup, list);
          }
        }
        const emitDelete = (factRow: Record<string, unknown>) => {
          const fid = String(factRow.id);
          if (delVisit.has(fid)) return;
          delVisit.set(fid, 'visiting');
          for (const pred of predsInDeleted.get(fid) ?? []) {
            emitDelete(pred);
          }
          delVisit.set(fid, 'visited');
          orderedDeletes.push(factRow);
        };
        for (const factRow of deletedFacts) {
          emitDelete(factRow);
        }
        for (const factRow of orderedDeletes) {
          const prior = ops.find(op => op.op === 'memory_facts' && op.id === JSON.stringify([factRow.id]));
          if (prior) prior.after = null;
          else ops.push(memoryOp('memory_facts', null, factRow as never));
        }
      }

      // Metadata provenance and empty-record cleanup (#8, #13).
      let matchedRecordEvidence: Record<string, unknown>[] = [];
      try {
        matchedRecordEvidence = uniqueErasedRefs.length
          ? store.db
              .prepare(
                "SELECT e.* FROM memory_record_evidence e JOIN json_each(?) t ON e.conversation_id=json_extract(t.value,'$.conversationId') AND e.request_id=json_extract(t.value,'$.requestId')",
              )
              .all(erasedRefsJson)
          : [];
      } catch {
        matchedRecordEvidence = [];
      }
      for (const row of matchedRecordEvidence) {
        affectedRecordPaths.add(String(row.record_path));
      }

      const deletedRecEvKeys = new Set<string>();
      const pushRecEvDelete = (row: Record<string, unknown>) => {
        const key = JSON.stringify([
          row.record_path,
          row.field,
          row.value,
          row.conversation_id,
          row.request_id,
        ]);
        if (deletedRecEvKeys.has(key)) return;
        deletedRecEvKeys.add(key);
        ops.push(memoryOp('memory_record_evidence', null, row as never));
      };
      for (const row of matchedRecordEvidence) {
        pushRecEvDelete(row);
      }

      for (const recordPath of affectedRecordPaths) {
        const recordRow = store.db.prepare('SELECT * FROM memory_records WHERE path=?').get(recordPath);
        if (!recordRow) continue;

        const allRecordFacts = store.db
          .prepare('SELECT id FROM memory_facts WHERE record_path=?')
          .all(recordPath);
        const remainingFactCount = allRecordFacts.filter(f => !deletedFactIds.has(String(f.id))).length;
        const recordType = String(recordRow.type);

        // If a world or workstream record has zero remaining facts after erasure, remove it and its metadata completely!
        if (remainingFactCount === 0 && (recordType === 'world' || recordType === 'workstream')) {
          try {
            for (const row of store.db
              .prepare('SELECT * FROM memory_record_evidence WHERE record_path=?')
              .all(recordPath)) {
              pushRecEvDelete(row);
            }
          } catch {
            // Table may not exist in older synthetic DBs.
          }
          ops.push(memoryOp('memory_records', null, recordRow as never));
          continue;
        }

        // Surviving record: reconstruct name, aliases, goal, lifecycle_status, and summary from surviving provenance (#8).
        let allRecEv: Record<string, unknown>[] = [];
        try {
          allRecEv = store.db
            .prepare('SELECT * FROM memory_record_evidence WHERE record_path=?')
            .all(recordPath);
        } catch {
          allRecEv = [];
        }
        const erasedForRecord = matchedRecordEvidence.filter(r => String(r.record_path) === recordPath);
        const remainingForRecord = allRecEv.filter(
          r =>
            !deletedRecEvKeys.has(
              JSON.stringify([r.record_path, r.field, r.value, r.conversation_id, r.request_id]),
            ),
        );

        let nextName = String(recordRow.name);
        let erasedCanonicalIdentity = false;
        if (recordType === 'world' || recordType === 'workstream') {
          const erasedCurrentName = erasedForRecord.some(r => r.field === 'name' && String(r.value) === nextName);
          const remainingCurrentName = remainingForRecord.some(
            r => r.field === 'name' && String(r.value) === nextName,
          );
          if (erasedCurrentName && !remainingCurrentName) {
            const fallbackName =
              remainingForRecord
                .filter(r => r.field === 'name')
                .sort((a, b) => Number(b.created_at) - Number(a.created_at))[0] ??
              remainingForRecord
                .filter(r => r.field === 'alias')
                .sort((a, b) => Number(b.created_at) - Number(a.created_at))[0];
            if (fallbackName) {
              nextName = String(fallbackName.value);
              const currentSlug = String(recordRow.slug);
              const slugStillSupported = remainingForRecord.some(
                r =>
                  (r.field === 'name' || r.field === 'alias') &&
                  slugifyRecordName(String(r.value)) === currentSlug,
              );
              if (!slugStillSupported) {
                erasedCanonicalIdentity = true;
              }
            } else {
              nextName = String(recordRow.slug);
            }
          }
        }

        const erasedAliases = new Set(
          erasedForRecord.filter(r => r.field === 'alias').map(r => String(r.value)),
        );
        const remainingAliases = new Set(
          remainingForRecord.filter(r => r.field === 'alias').map(r => String(r.value)),
        );
        const currentAliases = parseStringArray(recordRow.aliases);
        const nextAliases = currentAliases.filter(a => !erasedAliases.has(a) || remainingAliases.has(a));
        const nextAliasesJson = JSON.stringify(nextAliases);

        // #3: Whenever ANY name or alias evidence is erased on a world/workstream record and surviving
        // identity evidence remains, verify that `recordRow.slug` is STILL supported by a surviving
        // name or alias; otherwise migrate the canonical path immediately (handles sequential erasures).
        if (!erasedCanonicalIdentity && (recordType === 'world' || recordType === 'workstream')) {
          const erasedAnyIdentity = erasedForRecord.some(r => r.field === 'name' || r.field === 'alias');
          const survivingIdentityValues = remainingForRecord
            .filter(r => r.field === 'name' || r.field === 'alias')
            .map(r => String(r.value));
          if (erasedAnyIdentity && survivingIdentityValues.length > 0) {
            const currentSlug = String(recordRow.slug);
            const slugStillSupported = survivingIdentityValues.some(v => {
              const base = slugifyRecordName(v);
              if (!base) return false;
              if (base === currentSlug) return true;
              const escapedBase = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              return new RegExp(`^${escapedBase}-\\d+$`).test(currentSlug);
            });
            if (!slugStillSupported) {
              erasedCanonicalIdentity = true;
            }
          }
        }

        let nextGoal = recordRow.goal === null ? null : String(recordRow.goal);
        if (nextGoal !== null) {
          const erasedCurrentGoal = erasedForRecord.some(r => r.field === 'goal' && String(r.value) === nextGoal);
          const remainingCurrentGoal = remainingForRecord.some(
            r => r.field === 'goal' && String(r.value) === nextGoal,
          );
          if (erasedCurrentGoal && !remainingCurrentGoal) {
            const fallbackGoal = remainingForRecord
              .filter(r => r.field === 'goal')
              .sort((a, b) => Number(b.created_at) - Number(a.created_at))[0];
            nextGoal = fallbackGoal ? String(fallbackGoal.value) : null;
          }
        }

        let nextLifecycle = String(recordRow.lifecycle_status);
        if (recordType === 'workstream') {
          const erasedCurrentLifecycle = erasedForRecord.some(
            r => r.field === 'lifecycle' && String(r.value) === nextLifecycle,
          );
          const remainingCurrentLifecycle = remainingForRecord.some(
            r => r.field === 'lifecycle' && String(r.value) === nextLifecycle,
          );
          if (erasedCurrentLifecycle && !remainingCurrentLifecycle) {
            const fallbackLifecycle = remainingForRecord
              .filter(r => r.field === 'lifecycle')
              .sort((a, b) => Number(b.created_at) - Number(a.created_at))[0];
            nextLifecycle = fallbackLifecycle ? String(fallbackLifecycle.value) : 'active';
          }
        }

        let nextSummary = recordRow.summary === null ? null : String(recordRow.summary);
        const factChangedInRecord = deletedFacts.some(f => String(f.record_path) === recordPath);
        const summaryErased = erasedForRecord.some(r => r.field === 'summary');
        if (nextSummary !== null && (factChangedInRecord || summaryErased)) {
          nextSummary = null;
          for (const row of remainingForRecord.filter(r => r.field === 'summary')) {
            pushRecEvDelete(row);
          }
        }

        let migratedPath: string | null = null;
        if (erasedCanonicalIdentity && (recordType === 'world' || recordType === 'workstream')) {
          const baseSlug = slugifyRecordName(nextName) ?? 'record';
          const prefix =
            recordType === 'world'
              ? `world/${String(recordRow.entity_kind)}/`
              : 'workstream/';
          let candidateSlug = baseSlug;
          let candidatePath = `${prefix}${candidateSlug}`;
          let suffix = 2;
          while (
            candidatePath !== recordPath &&
            (Boolean(store.db.prepare('SELECT 1 FROM memory_records WHERE path=?').get(candidatePath)) ||
              ops.some(op => op.op === 'memory_records' && op.id === JSON.stringify([candidatePath]) && op.after !== null))
          ) {
            candidateSlug = appendSlugSuffix(baseSlug, suffix++);
            candidatePath = `${prefix}${candidateSlug}`;
          }
          if (candidatePath !== recordPath) {
            migratedPath = candidatePath;
            const newRecordRow = {
              ...recordRow,
              path: candidatePath,
              slug: candidateSlug,
              name: nextName,
              aliases: nextAliasesJson,
              goal: nextGoal,
              lifecycle_status: nextLifecycle,
              summary: nextSummary,
              updated_at: now,
            };
            // Insert new record BEFORE any memory_facts / memory_record_evidence ops so FK is always satisfied (#3).
            ops.splice(tombstones.length, 0, memoryOp('memory_records', newRecordRow as MindValue, null));

            // Repoint ALL surviving facts (active, superseded, forgotten, archived) to the new canonical path.
            const allFactsForRec = store.db
              .prepare('SELECT * FROM memory_facts WHERE record_path=?')
              .all(recordPath) as Record<string, unknown>[];
            for (const fRow of allFactsForRec) {
              const fid = String(fRow.id);
              if (deletedFactIds.has(fid)) continue;
              const existingOp = ops.find(op => op.op === 'memory_facts' && op.id === JSON.stringify([fid]));
              if (existingOp && existingOp.after && typeof existingOp.after === 'object') {
                existingOp.after = {
                  ...(existingOp.after as Record<string, MindValue>),
                  record_path: candidatePath,
                  updated_at: now,
                };
              } else {
                ops.push(
                  memoryOp(
                    'memory_facts',
                    { ...fRow, record_path: candidatePath, updated_at: now } as MindValue,
                    fRow as MindValue,
                  ),
                );
              }
            }

            // Migrate surviving memory_record_evidence rows to the new canonical path.
            for (const recEvRow of remainingForRecord) {
              const evKey = JSON.stringify([
                recEvRow.record_path,
                recEvRow.field,
                recEvRow.value,
                recEvRow.conversation_id,
                recEvRow.request_id,
              ]);
              if (deletedRecEvKeys.has(evKey)) continue;
              pushRecEvDelete(recEvRow);
              ops.push(
                memoryOp(
                  'memory_record_evidence',
                  { ...recEvRow, record_path: candidatePath } as MindValue,
                  null,
                ),
              );
            }

            // Delete the erased canonical path record so private identity never appears in storage or prompts (#3).
            ops.push(memoryOp('memory_records', null, recordRow as MindValue));
          }
        }

        if (
          !migratedPath &&
          (nextName !== String(recordRow.name) ||
            nextAliasesJson !== String(recordRow.aliases) ||
            nextGoal !== (recordRow.goal === null ? null : String(recordRow.goal)) ||
            nextLifecycle !== String(recordRow.lifecycle_status) ||
            nextSummary !== (recordRow.summary === null ? null : String(recordRow.summary)))
        ) {
          ops.push(
            memoryOp(
              'memory_records',
              {
                ...recordRow,
                name: nextName,
                aliases: nextAliasesJson,
                goal: nextGoal,
                lifecycle_status: nextLifecycle,
                summary: nextSummary,
                updated_at: now,
              } as MindValue,
              recordRow as MindValue,
            ),
          );
        }
      }
    }

    return { ops };
  };
}
