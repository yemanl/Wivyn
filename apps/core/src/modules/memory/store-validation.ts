import type { DatabaseSync } from 'node:sqlite';
import type { MindParticipant, MindValue, Op } from '../../runtime/mind.js';

export function attachMemoryValidation(
  db: DatabaseSync,
  participant: MindParticipant,
): void {
  const conflicts = participant.conflicts;
  const validate = participant.validate;
  const loadTombstonedTurns = (): Set<string> => {
    const out = new Set<string>();
    for (const row of db.prepare("SELECT spans FROM tombstones WHERE scope<>'reflection'").all()) {
      try {
        const spans = JSON.parse(String(row.spans)) as [string, string][];
        for (const [c, r] of spans) out.add(JSON.stringify([c, r]));
      } catch {
        // Ignore malformed span rows.
      }
    }
    return out;
  };
  participant.conflicts = record => {
    const filtered = record.ops.filter(op => op.op !== 'cue_embeddings');
    const baseConflicts = conflicts({ ...record, ops: filtered });
    const tombstonedTurns = loadTombstonedTurns();
    const extra: { op: Op; reason: string }[] = [];
    const seen = new Set(baseConflicts.map(r => `${r.op.module}:${r.op.op}:${r.op.id}:${r.reason}`));
    const pushConflict = (op: Op, reason: string) => {
      const k = `${op.module}:${op.op}:${op.id}:${reason}`;
      if (!seen.has(k)) {
        seen.add(k);
        extra.push({ op, reason });
      }
    };

    const isTombstonedRow = (row: Record<string, MindValue> | null): boolean => {
      if (!row) return false;
      return tombstonedTurns.has(JSON.stringify([String(row.conversation_id ?? ''), String(row.request_id ?? '')]));
    };

    // #8: Hard-erasure changesets (`forget`, `rewind`, or any changeset with a non-reflection tombstone
    // touching typed memory) are IRREVERSIBLE across ALL their memory ops — never resurrect erased facts,
    // erased metadata (`goal`, `name`, `aliases`, `summary`), erased legacy procedures, or undo supersession repairs!
    const hasNonReflectionTombstone = filtered.some(
      op =>
        op.module === 'memory' &&
        op.op === 'tombstones' &&
        op.after !== null &&
        op.before === null &&
        typeof op.after === 'object' &&
        !Array.isArray(op.after) &&
        String((op.after as Record<string, MindValue>).scope ?? '') !== 'reflection',
    );
    const touchesTypedMemory = filtered.some(
      op =>
        op.module === 'memory' &&
        (op.op === 'memory_facts' ||
          op.op === 'memory_fact_evidence' ||
          op.op === 'memory_records' ||
          op.op === 'memory_record_evidence' ||
          op.op === 'memory_legacy_refs'),
    );
    const isIrreversibleErasure =
      record.kind === 'forget' ||
      record.origin === 'rewind' ||
      (hasNonReflectionTombstone && touchesTypedMemory);

    if (isIrreversibleErasure) {
      for (const op of filtered) {
        if (op.module !== 'memory') continue;
        pushConflict(op, op.op === 'tombstones' ? 'tombstone_irreversible' : 'forgotten_evidence');
      }
      return extra.length ? [...baseConflicts, ...extra] : baseConflicts;
    }

    // If no non-reflection tombstones exist at all, no evidence has been hard-erased -> skip erasure-resurrection barrier (#14).
    if (tombstonedTurns.size === 0) {
      return baseConflicts;
    }

    // Track non-tombstoned evidence rows (BOTH fact evidence AND record metadata evidence #14)
    // being restored in this revert candidate so rolling back ordinary writes/forgets that invalidated
    // a summary succeeds cleanly when the summary's evidence is restored in the same compensation.
    const restoredFactEvidence = new Map<string, Record<string, MindValue>[]>();
    const restoredRecordEvidence = new Map<string, Record<string, MindValue>[]>();
    const tombstonedFactEvidenceIds = new Set<string>();
    const tombstonedRecordMeta = new Map<string, Set<string>>();
    for (const op of filtered) {
      if (op.module !== 'memory') continue;
      if (
        (op.op === 'memory_fact_evidence' || op.op === 'memory_record_evidence' || op.op === 'evidence') &&
        op.before !== null &&
        typeof op.before === 'object' &&
        !Array.isArray(op.before)
      ) {
        const row = op.before as Record<string, MindValue>;
        if (isTombstonedRow(row)) {
          pushConflict(op, 'forgotten_evidence');
          if (op.op === 'memory_fact_evidence') {
            tombstonedFactEvidenceIds.add(String(row.fact_id ?? ''));
          } else if (op.op === 'memory_record_evidence') {
            const rp = String(row.record_path ?? '');
            const set = tombstonedRecordMeta.get(rp) ?? new Set<string>();
            set.add(`${String(row.field ?? '')}:${String(row.value ?? '')}`);
            tombstonedRecordMeta.set(rp, set);
          }
        } else if (op.op === 'memory_fact_evidence') {
          const fid = String(row.fact_id ?? '');
          const list = restoredFactEvidence.get(fid) ?? [];
          list.push(row);
          restoredFactEvidence.set(fid, list);
        } else if (op.op === 'memory_record_evidence') {
          const rp = String(row.record_path ?? '');
          const list = restoredRecordEvidence.get(rp) ?? [];
          list.push(row);
          restoredRecordEvidence.set(rp, list);
        }
      }
    }

    // Prevent reverting a fact deletion/update (or compensation changeset) if the fact would be resurrected
    // without non-tombstoned non-inherited support, or with tombstoned evidence/legacy source (#8, #14).
    const resurrectedRecordPaths = new Set<string>();
    const blockedFactIds = new Set<string>();
    for (const op of filtered) {
      if (op.module !== 'memory') continue;
      if (
        op.op === 'memory_facts' &&
        op.before !== null &&
        op.after === null &&
        typeof op.before === 'object' &&
        !Array.isArray(op.before)
      ) {
        const beforeRow = op.before as Record<string, MindValue>;
        const fid = String(beforeRow.id ?? '');
        const fType = String(beforeRow.type ?? '');
        const dbEv = db
          .prepare('SELECT conversation_id, request_id, provenance_origin, role FROM memory_fact_evidence WHERE fact_id=?')
          .all(fid) as Record<string, MindValue>[];
        const allValidEv = [
          ...dbEv.filter(ev => !isTombstonedRow(ev)),
          ...(restoredFactEvidence.get(fid) ?? []),
        ].filter(ev => {
          // Evidence-free migrated legacy_node marker is invalid if that legacy node is tombstoned or gone (#8).
          if (String(ev.conversation_id) === 'legacy_node' && String(ev.request_id).startsWith('node:')) {
            const nid = String(ev.request_id).slice('node:'.length);
            if (tombstonedTurns.has(JSON.stringify(['legacy_node', String(ev.request_id)]))) return false;
            const nodeAlive = Boolean(
              db.prepare("SELECT 1 FROM nodes WHERE id=? AND status IN ('active','archived') AND rewound=0").get(nid),
            );
            if (!nodeAlive) return false;
          }
          return true;
        });

        const isProtected = fType === 'user_profile' || fType === 'behavior';
        let hasValidSupport = isProtected
          ? allValidEv.some(
              ev =>
                (String(ev.provenance_origin) === 'owner' && String(ev.role) === 'owner') ||
                (String(ev.conversation_id) === 'standing_order' &&
                  (String(ev.provenance_origin) === 'owner' || String(ev.provenance_origin) === 'migration')) ||
                (String(ev.provenance_origin) === 'migration' &&
                  (String(ev.role) === 'owner' || String(ev.role) === 'system')),
            )
          : allValidEv.length > 0;

        // #8: Distinguish inherited evidence from refining-turn evidence!
        // If this fact superseded a predecessor in this same changeset or in DB, and ALL remaining valid
        // evidence turns belong to that predecessor (i.e. refining-turn evidence is tombstoned), block resurrection!
        if (hasValidSupport) {
          const predIds = new Set<string>(
            (
              db.prepare('SELECT id FROM memory_facts WHERE superseded_by=?').all(fid) as { id: string }[]
            ).map(r => r.id),
          );
          for (const other of filtered) {
            if (
              other.module === 'memory' &&
              other.op === 'memory_facts' &&
              other.before !== null &&
              typeof other.before === 'object' &&
              !Array.isArray(other.before) &&
              String((other.before as Record<string, MindValue>).superseded_by ?? '') === fid
            ) {
              predIds.add(String((other.before as Record<string, MindValue>).id ?? ''));
            }
          }
          if (predIds.size > 0) {
            const predTurnSet = new Set<string>();
            for (const pid of predIds) {
              for (const ev of db
                .prepare('SELECT conversation_id, request_id FROM memory_fact_evidence WHERE fact_id=?')
                .all(pid) as { conversation_id: string; request_id: string }[]) {
                predTurnSet.add(JSON.stringify([ev.conversation_id, ev.request_id]));
              }
            }
            const hasNonInheritedEv = allValidEv.some(
              ev => !predTurnSet.has(JSON.stringify([String(ev.conversation_id ?? ''), String(ev.request_id ?? '')])),
            );
            if (!hasNonInheritedEv && (tombstonedFactEvidenceIds.has(fid) || predIds.size === 1)) {
              hasValidSupport = false;
            }
          }
        }

        if (!hasValidSupport) {
          blockedFactIds.add(fid);
          pushConflict(op, 'forgotten_evidence');
        } else {
          resurrectedRecordPaths.add(String(beforeRow.record_path ?? ''));
        }
      } else if (
        op.op === 'nodes' &&
        op.before !== null &&
        op.after === null &&
        typeof op.before === 'object' &&
        !Array.isArray(op.before)
      ) {
        const nodeId = String((op.before as Record<string, MindValue>).id ?? '');
        const hadTombstonedEv =
          tombstonedTurns.has(JSON.stringify(['legacy_node', `node:${nodeId}`])) ||
          filtered.some(
            evOp =>
              evOp.module === 'memory' &&
              evOp.op === 'evidence' &&
              evOp.before !== null &&
              typeof evOp.before === 'object' &&
              !Array.isArray(evOp.before) &&
              String((evOp.before as Record<string, MindValue>).node_id) === nodeId &&
              isTombstonedRow(evOp.before as Record<string, MindValue>),
          );
        if (hadTombstonedEv) {
          pushConflict(op, 'forgotten_evidence');
        }
      }
    }

    // #8: Validate restored memory_facts UPDATES (e.g. re-superseding an active fact back onto a blocked/deleted refinement)
    // and restored memory_records UPDATES/DELETES (e.g. restoring an erased private goal/name/alias/summary).
    for (const op of filtered) {
      if (op.module !== 'memory') continue;
      if (
        op.op === 'memory_facts' &&
        op.before !== null &&
        op.after !== null &&
        typeof op.before === 'object' &&
        !Array.isArray(op.before)
      ) {
        const beforeRow = op.before as Record<string, MindValue>;
        const supBy = typeof beforeRow.superseded_by === 'string' ? beforeRow.superseded_by : null;
        if (supBy && blockedFactIds.has(supBy)) {
          pushConflict(op, 'forgotten_evidence');
        } else if (
          typeof beforeRow.legacy_ref === 'string' &&
          beforeRow.legacy_ref.startsWith('node:') &&
          tombstonedTurns.has(JSON.stringify(['legacy_node', beforeRow.legacy_ref]))
        ) {
          pushConflict(op, 'forgotten_evidence');
        }
      } else if (
        op.op === 'memory_records' &&
        op.before !== null &&
        typeof op.before === 'object' &&
        !Array.isArray(op.before)
      ) {
        const beforeRec = op.before as Record<string, MindValue>;
        const recPath = String(beforeRec.path ?? '');
        const hasSurvivingFieldEvidence = (field: string, val: string): boolean => {
          const rows = db
            .prepare(
              'SELECT conversation_id, request_id FROM memory_record_evidence WHERE record_path=? AND field=? AND value=?',
            )
            .all(recPath, field, val) as Record<string, MindValue>[];
          if (rows.some(r => !isTombstonedRow(r))) return true;
          const restored = restoredRecordEvidence.get(recPath) ?? [];
          return restored.some(
            r => String(r.field ?? '') === field && String(r.value ?? '') === val && !isTombstonedRow(r),
          );
        };
        if (op.after === null) {
          const hadTombstonedRecEv = tombstonedRecordMeta.has(recPath);
          const hasSurvivingFacts =
            resurrectedRecordPaths.has(recPath) ||
            Boolean(db.prepare('SELECT 1 FROM memory_facts WHERE record_path=? LIMIT 1').get(recPath));
          if (hadTombstonedRecEv && !hasSurvivingFacts) {
            pushConflict(op, 'forgotten_evidence');
          }
        } else if (typeof op.after === 'object' && !Array.isArray(op.after)) {
          const afterRec = op.after as Record<string, MindValue>;
          const tombSet = tombstonedRecordMeta.get(recPath);
          const checks: [string, unknown, unknown][] = [
            ['name', beforeRec.name, afterRec.name],
            ['goal', beforeRec.goal, afterRec.goal],
            ['lifecycle', beforeRec.lifecycle_status, afterRec.lifecycle_status],
            ['summary', beforeRec.summary, afterRec.summary],
          ];
          let metaConflict = false;
          for (const [field, bVal, aVal] of checks) {
            if (bVal !== aVal && typeof bVal === 'string' && bVal.length > 0) {
              const wasTombstoned = tombSet?.has(`${field}:${bVal}`) ?? false;
              // System/default lifecycle transitions ('archived' from deterministic sleep archival, and default 'active')
              // do not create user memory_record_evidence rows; only block them if explicitly tombstoned (#10).
              if (field === 'lifecycle' && (bVal === 'archived' || bVal === 'active') && !wasTombstoned) {
                continue;
              }
              if (wasTombstoned || !hasSurvivingFieldEvidence(field, bVal)) {
                if (
                  wasTombstoned ||
                  Boolean(
                    db
                      .prepare('SELECT 1 FROM memory_record_evidence WHERE record_path=? LIMIT 1')
                      .get(recPath),
                  )
                ) {
                  metaConflict = true;
                  break;
                }
              }
            }
          }
          if (!metaConflict && beforeRec.aliases !== afterRec.aliases) {
            try {
              const bAliases = JSON.parse(String(beforeRec.aliases ?? '[]')) as string[];
              const aAliases = new Set(JSON.parse(String(afterRec.aliases ?? '[]')) as string[]);
              for (const alias of bAliases) {
                if (!aAliases.has(alias)) {
                  const wasTombstoned = tombSet?.has(`alias:${alias}`) ?? false;
                  if (wasTombstoned || !hasSurvivingFieldEvidence('alias', alias)) {
                    metaConflict = true;
                    break;
                  }
                }
              }
            } catch {
              // Ignore malformed alias JSON.
            }
          }
          if (metaConflict) {
            pushConflict(op, 'forgotten_evidence');
          }
        }
      }
    }

    return extra.length ? [...baseConflicts, ...extra] : baseConflicts;
  };
  participant.validate = (ops, context) => {
    const provenanceRejected: { op: Op; reason: string }[] = [];
    const ownerProvenance = new Set(['owner', 'migration']);
    const protectedTypes = new Set(['user_profile', 'behavior']);
    const isErasureChangeset = ops.some(
      op =>
        op.module === 'memory' &&
        op.op === 'tombstones' &&
        op.after !== null &&
        typeof op.after === 'object' &&
        !Array.isArray(op.after) &&
        String((op.after as Record<string, MindValue>).scope ?? '') !== 'reflection',
    );
    const tombstonedTurns = loadTombstonedTurns();
    for (const op of ops) {
      if (
        (op.op === 'memory_fact_evidence' || op.op === 'memory_record_evidence') &&
        op.after !== null &&
        typeof op.after === 'object' &&
        !Array.isArray(op.after)
      ) {
        const row = op.after as Record<string, MindValue>;
        if (
          tombstonedTurns.has(
            JSON.stringify([String(row.conversation_id ?? ''), String(row.request_id ?? '')]),
          )
        ) {
          provenanceRejected.push({ op, reason: 'forgotten_evidence' });
        }
      }
    }
    const supersededOwnerTargets = new Set<string>();
    for (const op of ops) {
      if (op.op !== 'memory_facts' || op.before === null || op.after === null) continue;
      const before = op.before as Record<string, MindValue>;
      const after = op.after as Record<string, MindValue>;
      if (
        protectedTypes.has(String(before.type)) &&
        ownerProvenance.has(String(before.provenance_origin)) &&
        after.status === 'superseded' &&
        typeof after.superseded_by === 'string'
      ) {
        supersededOwnerTargets.add(after.superseded_by);
      }
    }
    for (const op of ops) {
      if (op.op !== 'memory_facts' || op.after === null || typeof op.after !== 'object' || Array.isArray(op.after))
        continue;
      const after = op.after as Record<string, MindValue>;
      const before =
        op.before !== null && typeof op.before === 'object' && !Array.isArray(op.before)
          ? (op.before as Record<string, MindValue>)
          : null;
      const type = String(after.type ?? '');
      const origin = String(after.provenance_origin ?? '');
      if (protectedTypes.has(type)) {
        if (context.origin === 'explore') {
          provenanceRejected.push({ op, reason: 'provenance_owner_required' });
          continue;
        }
        if (!ownerProvenance.has(origin)) {
          provenanceRejected.push({ op, reason: 'provenance_owner_required' });
          continue;
        }
        if (before !== null && ownerProvenance.has(String(before.provenance_origin ?? '')) && origin !== String(before.provenance_origin)) {
          provenanceRejected.push({ op, reason: 'provenance_downgrade_forbidden' });
          continue;
        }
        // #12: A turn-originated (introspection) changeset cannot forget or supersede an active protected
        // fact unless the same changeset carries verified owner evidence!
        if (
          context.origin === 'turn' &&
          !isErasureChangeset &&
          before !== null &&
          String(before.status) === 'active' &&
          (String(after.status) === 'forgotten' || String(after.status) === 'superseded')
        ) {
          const hasOwnerEvInBatch = ops.some(
            evOp =>
              evOp.after !== null &&
              typeof evOp.after === 'object' &&
              !Array.isArray(evOp.after) &&
              ((evOp.op === 'evidence' && (evOp.after as Record<string, MindValue>).role === 'owner') ||
                (evOp.op === 'memory_fact_evidence' &&
                  (evOp.after as Record<string, MindValue>).role === 'owner' &&
                  (evOp.after as Record<string, MindValue>).provenance_origin === 'owner')),
          );
          if (!hasOwnerEvInBatch) {
            provenanceRejected.push({ op, reason: 'provenance_owner_required' });
            continue;
          }
        }
        if (context.origin === 'sleep' && before === null && !supersededOwnerTargets.has(String(after.id ?? ''))) {
          // Allow sleep conservative promotion only when backed by an existing owner-evidenced legacy node.
          const legacyRef = typeof after.legacy_ref === 'string' ? after.legacy_ref : null;
          let ownerLegacy = false;
          if (legacyRef?.startsWith('node:')) {
            const nodeId = legacyRef.slice('node:'.length);
            const legacyNode = db
              .prepare("SELECT id FROM nodes WHERE id=? AND status='active' AND rewound=0")
              .get(nodeId);
            const evRows = legacyNode
              ? (db.prepare('SELECT conversation_id, request_id, role FROM evidence WHERE node_id=?').all(nodeId) as {
                  conversation_id: string;
                  request_id: string;
                  role: string;
                }[])
              : [];
            const hasOwnerEv = evRows.some(e => e.role === 'owner');
            const anyTombstoned =
              hasOwnerEv &&
              db
                .prepare("SELECT spans FROM tombstones WHERE scope<>'reflection'")
                .all()
                .some(row => {
                  const spans = JSON.parse(String(row.spans)) as [string, string][];
                  return evRows.some(ev =>
                    spans.some(([c, r]) => c === ev.conversation_id && r === ev.request_id),
                  );
                });
            ownerLegacy = hasOwnerEv && !anyTombstoned;
          }
          if (!ownerLegacy) {
            provenanceRejected.push({ op, reason: 'provenance_owner_required' });
            continue;
          }
        }
      } else {
        if (
          before !== null &&
          ownerProvenance.has(String(before.provenance_origin ?? '')) &&
          context.origin === 'explore'
        ) {
          provenanceRejected.push({ op, reason: 'provenance_owner_required' });
          continue;
        }
        if (!isErasureChangeset && before !== null && String(before.provenance_origin ?? '') === 'owner' && origin !== 'owner') {
          provenanceRejected.push({ op, reason: 'provenance_downgrade_forbidden' });
          continue;
        }
      }
    }
    const baseRejected = validate(ops, context);
    if (!provenanceRejected.length) return baseRejected;
    const seen = new Set(baseRejected.map(r => `${r.op.op}:${r.op.id}:${r.reason}`));
    const merged = [...baseRejected];
    for (const r of provenanceRejected) {
      const key = `${r.op.op}:${r.op.id}:${r.reason}`;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(r);
      }
    }
    return merged;
  };
}
