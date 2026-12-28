import { randomUUID } from 'node:crypto';
import type { ForgetTarget } from './types.js';
import type { MindValue, Op } from '../../runtime/mind.js';
import { canonical } from '../../runtime/mind-store.js';
import { memoryOp, type MemoryStore } from './store.js';
import { defaultSourceForProvenance, type TypedFactProvenance, type TypedFactSource } from './typed.js';
import { appendSlugSuffix, slugifyRecordName } from './typed-normalize.js';

export const NEUTRAL_IDENTITY_CONVERSATION_ID = 'system:neutral';
export const NEUTRAL_IDENTITY_REQUEST_ID = 'neutral';

function parseStringArray(raw: unknown): string[] {
  try {
    const parsed = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

const SLUG_CORROBORATION_STOPWORDS = new Set([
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

export function factCorroboratesSlug(factText: string, slug: string): boolean {
  const cleanSlug = slug.trim().toLocaleLowerCase('en');
  if (!cleanSlug || [...cleanSlug].length < 2 || SLUG_CORROBORATION_STOPWORDS.has(cleanSlug)) return false;
  const slugifiedFact = factText
    .normalize('NFKC')
    .toLocaleLowerCase('en')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  if (!slugifiedFact) return false;
  return `-${slugifiedFact}-`.includes(`-${cleanSlug}-`);
}

function isProtectedType(type: unknown): boolean {
  return type === 'user_profile' || type === 'behavior';
}

function hasSurvivingOwnerSupport(remainingEv: readonly Record<string, unknown>[]): boolean {
  return remainingEv.some(
    ev => String(ev.provenance_origin ?? '') === 'owner' && String(ev.role ?? '') === 'owner',
  );
}

export function deriveSurvivingFactProvenance(
  factRow: { provenance_origin?: unknown; source?: unknown },
  remainingEv: readonly Record<string, unknown>[],
): { provenance_origin: TypedFactProvenance; source: TypedFactSource } {
  const direct = remainingEv.filter(ev => String(ev.attestation ?? 'direct') === 'direct');
  const support =
    direct.find(ev => String(ev.provenance_origin ?? '') === 'owner' && String(ev.role ?? '') === 'owner') ??
    direct.find(ev => String(ev.provenance_origin ?? '') === String(factRow.provenance_origin ?? '')) ??
    direct[0]!;
  const origin = String(support.provenance_origin) as TypedFactProvenance;
  const source: TypedFactSource =
    origin === 'owner' && String(support.role ?? '') !== 'owner'
      ? 'observed'
      : defaultSourceForProvenance(origin);
  return { provenance_origin: origin, source };
}

export function latestRecordFieldEvidence(
  evidence: readonly Record<string, unknown>[],
  field: 'lifecycle' | 'goal' | 'name' | 'alias',
): Record<string, unknown> | undefined {
  const matching = evidence.filter(r => String(r.field ?? '') === field);
  if (!matching.length) return undefined;
  matching.sort((a, b) => {
    const timeDiff = Number(b.created_at ?? 0) - Number(a.created_at ?? 0);
    if (timeDiff !== 0) return timeDiff;
    const convDiff = String(b.conversation_id ?? '').localeCompare(String(a.conversation_id ?? ''));
    if (convDiff !== 0) return convDiff;
    const reqDiff = String(b.request_id ?? '').localeCompare(String(a.request_id ?? ''));
    if (reqDiff !== 0) return reqDiff;
    return String(b.value ?? '').localeCompare(String(a.value ?? ''));
  });
  return matching[0];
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

      const affectedRecordPaths = new Set<string>();
      for (const factId of affectedFactIds) {
        const factRow = store.db.prepare('SELECT * FROM memory_facts WHERE id=?').get(factId);
        if (!factRow) continue;
        affectedRecordPaths.add(String(factRow.record_path));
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

        // Universal direct-support invariant (regardless of predecessor count):
        // Every surviving fact must retain at least one surviving direct attestation.
        // Inherited refinement lineage alone never preserves a refined wording after its
        // direct authoring/reassertion turns are erased.
        const remainingHasDirectAttestation = remainingEv.some(
          r => String(r.attestation ?? 'direct') === 'direct',
        );
        if (!remainingHasDirectAttestation) {
          markFactDeleted(factRow, remainingEv);
          continue;
        }
        if (
          isProtectedType(factRow.type) &&
          !remainingEv.some(
            r =>
              String(r.provenance_origin ?? '') === 'owner' &&
              String(r.role ?? '') === 'owner' &&
              String(r.attestation ?? 'direct') === 'direct',
          )
        ) {
          markFactDeleted(factRow, remainingEv);
          continue;
        }

        const { provenance_origin: origin, source } = deriveSurvivingFactProvenance(factRow, remainingEv);
        if (origin !== factRow.provenance_origin || source !== factRow.source) {
          factUpdates.set(factId, {
            before: factRow,
            after: { ...factRow, provenance_origin: origin, source, updated_at: now },
          });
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
          .prepare('SELECT id, fact, status FROM memory_facts WHERE record_path=?')
          .all(recordPath) as { id: string; fact: string; status: string }[];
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

        const currentSlug = String(recordRow.slug);
        const survivingActiveFactTexts: string[] = [];
        for (const f of allRecordFacts) {
          const fid = String(f.id);
          if (deletedFactIds.has(fid)) continue;
          const updatedOp = ops.find(op => op.op === 'memory_facts' && op.id === JSON.stringify([fid]));
          const effStatus =
            updatedOp && updatedOp.after && typeof updatedOp.after === 'object'
              ? String((updatedOp.after as Record<string, unknown>).status ?? f.status)
              : String(f.status);
          if (effStatus === 'active') {
            survivingActiveFactTexts.push(String(f.fact));
          }
        }
        const slugCorroboratedByFacts =
          (recordType === 'world' || recordType === 'workstream') &&
          survivingActiveFactTexts.some(text => factCorroboratesSlug(text, currentSlug));

        let nextName = String(recordRow.name);
        let erasedCanonicalIdentity = false;
        let neutralSlugOverride: string | null = null;
        if (recordType === 'world' || recordType === 'workstream') {
          const remainingCurrentName = remainingForRecord.some(
            r => r.field === 'name' && String(r.value) === nextName,
          );
          if (!remainingCurrentName) {
            const fallbackName =
              latestRecordFieldEvidence(remainingForRecord, 'name') ??
              latestRecordFieldEvidence(remainingForRecord, 'alias');
            if (fallbackName) {
              nextName = String(fallbackName.value);
              const slugStillSupported = remainingForRecord.some(
                r =>
                  (r.field === 'name' || r.field === 'alias') &&
                  slugifyRecordName(String(r.value)) === currentSlug,
              );
              if (!slugStillSupported) {
                erasedCanonicalIdentity = true;
              }
            } else if (slugCorroboratedByFacts) {
              // Surviving active fact text directly corroborates the slug (exact token-bounded match);
              // drop any uncorroborated display formatting from the erased turn while keeping the path.
              nextName = currentSlug;
            } else {
              // Canonical identity evidence vanished with no replacement name/alias or fact corroboration:
              // assign a neutral, collision-safe identity independent of the erased slug.
              let neutralToken = randomUUID().replace(/-/g, '').slice(0, 8);
              while (`record-${neutralToken}` === currentSlug) {
                neutralToken = randomUUID().replace(/-/g, '').slice(0, 8);
              }
              neutralSlugOverride = `record-${neutralToken}`;
              nextName = `Record ${neutralToken}`;
              erasedCanonicalIdentity = true;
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

        if (!erasedCanonicalIdentity && (recordType === 'world' || recordType === 'workstream') &&
            !slugCorroboratedByFacts && remainingForRecord.some(r => r.field === 'name' || r.field === 'alias') &&
            !remainingForRecord.some(r => (r.field === 'name' || r.field === 'alias') &&
              slugifyRecordName(String(r.value)) === currentSlug)) {
          erasedCanonicalIdentity = true;
        }

        let nextGoal = recordRow.goal === null ? null : String(recordRow.goal);
        const goalErased = erasedForRecord.some(r => r.field === 'goal');
        const remainingCurrentGoal =
          nextGoal !== null &&
          remainingForRecord.some(r => r.field === 'goal' && String(r.value) === nextGoal);
        if (goalErased || (nextGoal !== null && !remainingCurrentGoal)) {
          const latestGoal = latestRecordFieldEvidence(remainingForRecord, 'goal');
          nextGoal = latestGoal ? String(latestGoal.value) : null;
        }

        let nextLifecycle = String(recordRow.lifecycle_status);
        if (recordType === 'workstream') {
          const lifecycleErased = erasedForRecord.some(r => r.field === 'lifecycle');
          const remainingCurrentLifecycle = remainingForRecord.some(
            r => r.field === 'lifecycle' && String(r.value) === nextLifecycle,
          );
          if (
            lifecycleErased ||
            (nextLifecycle !== 'active' && !remainingCurrentLifecycle) ||
            (nextLifecycle === 'active' &&
              !remainingCurrentLifecycle &&
              remainingForRecord.some(r => r.field === 'lifecycle'))
          ) {
            const latestLifecycle = latestRecordFieldEvidence(remainingForRecord, 'lifecycle');
            nextLifecycle = latestLifecycle ? String(latestLifecycle.value) : 'active';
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
          const baseSlug = neutralSlugOverride ?? slugifyRecordName(nextName) ?? 'record';
          const prefix =
            recordType === 'world'
              ? `world/${String(recordRow.entity_kind)}/`
              : 'workstream/';
          let candidateSlug = baseSlug;
          let candidatePath = `${prefix}${candidateSlug}`;
          let suffix = 2;
          while (
            (neutralSlugOverride !== null && candidatePath === recordPath) ||
            (candidatePath !== recordPath &&
              (Boolean(store.db.prepare('SELECT 1 FROM memory_records WHERE path=?').get(candidatePath)) ||
                ops.some(op => op.op === 'memory_records' && op.id === JSON.stringify([candidatePath]) && op.after !== null)))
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

            if (neutralSlugOverride !== null) {
              ops.push(
                memoryOp(
                  'memory_record_evidence',
                  {
                    record_path: candidatePath,
                    field: 'name',
                    value: nextName,
                    conversation_id: NEUTRAL_IDENTITY_CONVERSATION_ID,
                    request_id: NEUTRAL_IDENTITY_REQUEST_ID,
                    created_at: now,
                  } as MindValue,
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
