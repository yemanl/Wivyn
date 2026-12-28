import type { DatabaseSync } from 'node:sqlite';
import type { MindParticipant, MindValue, Op } from '../../runtime/mind.js';
import { detectRecordPathSecrets, detectSecretsWithCanonical } from '../../runtime/mind-secrets.js';

function collectTombstonedTurns(db: DatabaseSync): Set<string> {
  const blocked = new Set<string>();
  const rows = db.prepare("SELECT spans FROM tombstones WHERE scope='turns'").all();
  for (const row of rows) {
    try {
      const spans = JSON.parse(String(row.spans)) as [string, string][];
      for (const [conversationId, requestId] of spans) {
        blocked.add(JSON.stringify([conversationId, requestId]));
      }
    } catch {
      // Ignore malformed legacy spans.
    }
  }
  return blocked;
}

export function attachMemoryValidation(db: DatabaseSync, participant: MindParticipant): void {
  const conflicts = participant.conflicts;
  const validate = participant.validate;

  participant.conflicts = record => {
    const baseConflicts = conflicts(record);
    const tombstonedTurns = collectTombstonedTurns(db);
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

    const hasTurnsTombstone = record.ops.some(
      op =>
        op.module === 'memory' &&
        op.op === 'tombstones' &&
        op.after !== null &&
        op.before === null &&
        typeof op.after === 'object' &&
        !Array.isArray(op.after) &&
        String((op.after as Record<string, MindValue>).scope ?? '') === 'turns',
    );
    const touchesTypedMemory = record.ops.some(
      op =>
        op.module === 'memory' &&
        (op.op === 'memory_facts' ||
          op.op === 'memory_fact_evidence' ||
          op.op === 'memory_records' ||
          op.op === 'memory_record_evidence'),
    );
    const isIrreversibleErasure =
      record.kind === 'forget' ||
      record.origin === 'rewind' ||
      (hasTurnsTombstone && touchesTypedMemory);

    if (isIrreversibleErasure) {
      for (const op of record.ops) {
        if (op.module !== 'memory') continue;
        pushConflict(op, op.op === 'tombstones' ? 'tombstone_irreversible' : 'forgotten_evidence');
      }
      return extra.length ? [...baseConflicts, ...extra] : baseConflicts;
    }

    if (tombstonedTurns.size === 0) {
      return baseConflicts;
    }

    const restoredFactEvidence = new Map<string, Record<string, MindValue>[]>();
    const restoredRecordEvidence = new Map<string, Record<string, MindValue>[]>();
    const tombstonedFactEvidenceIds = new Set<string>();
    const tombstonedRecordMeta = new Map<string, Set<string>>();
    for (const op of record.ops) {
      if (op.module !== 'memory') continue;
      if (
        (op.op === 'memory_fact_evidence' || op.op === 'memory_record_evidence') &&
        op.before !== null &&
        typeof op.before === 'object' &&
        !Array.isArray(op.before)
      ) {
        const row = op.before as Record<string, MindValue>;
        if (isTombstonedRow(row)) {
          pushConflict(op, 'forgotten_evidence');
          if (op.op === 'memory_fact_evidence') {
            tombstonedFactEvidenceIds.add(String(row.fact_id ?? ''));
          } else {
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
        } else {
          const rp = String(row.record_path ?? '');
          const list = restoredRecordEvidence.get(rp) ?? [];
          list.push(row);
          restoredRecordEvidence.set(rp, list);
        }
      }
    }

    const resurrectedRecordPaths = new Set<string>();
    const blockedFactIds = new Set<string>();
    for (const op of record.ops) {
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
          .prepare(
            'SELECT conversation_id, request_id, provenance_origin, role, attestation FROM memory_fact_evidence WHERE fact_id=?',
          )
          .all(fid) as Record<string, MindValue>[];
        const allValidEv = [
          ...dbEv.filter(ev => !isTombstonedRow(ev)),
          ...(restoredFactEvidence.get(fid) ?? []),
        ];

        const isProtected = fType === 'user_profile' || fType === 'behavior';
        let hasValidSupport = isProtected
          ? allValidEv.some(
              ev =>
                String(ev.provenance_origin) === 'owner' &&
                String(ev.role) === 'owner' &&
                String(ev.attestation ?? 'direct') === 'direct',
            )
          : allValidEv.some(ev => String(ev.attestation ?? 'direct') === 'direct');

        if (hasValidSupport) {
          const predIds = new Set<string>(
            (db.prepare('SELECT id FROM memory_facts WHERE superseded_by=?').all(fid) as { id: string }[]).map(
              r => r.id,
            ),
          );
          for (const other of record.ops) {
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
            const hasDirectEv = allValidEv.some(ev => String(ev.attestation ?? 'direct') === 'direct');
            if (!hasDirectEv) {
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
      }
    }

    for (const op of record.ops) {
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
    const protectedTypes = new Set(['user_profile', 'behavior']);
    const isErasureChangeset = context.forgetting === true || context.origin === 'rewind';
    const tombstonedTurns = collectTombstonedTurns(db);
    if (tombstonedTurns.size > 0 && !isErasureChangeset) {
      const hasTypedWrite = ops.some(
        op =>
          op.after !== null &&
          (op.op === 'memory_records' ||
            op.op === 'memory_facts' ||
            op.op === 'memory_fact_evidence' ||
            op.op === 'memory_record_evidence'),
      );
      if (hasTypedWrite) {
        const turnBlocked =
          context.turn &&
          tombstonedTurns.has(JSON.stringify([context.turn.conversationId, context.turn.requestId]));
        if (turnBlocked) {
          for (const op of ops) {
            if (op.after !== null) {
              provenanceRejected.push({ op, reason: 'tombstoned_evidence' });
            }
          }
        }
        const batchFactEvidence = new Map<string, Record<string, MindValue>[]>();
        const batchRecordEvidence = new Map<string, Record<string, MindValue>[]>();
        for (const op of ops) {
          if (
            (op.op === 'memory_fact_evidence' || op.op === 'memory_record_evidence') &&
            op.after !== null &&
            typeof op.after === 'object' &&
            !Array.isArray(op.after)
          ) {
            const ev = op.after as Record<string, MindValue>;
            const key = JSON.stringify([String(ev.conversation_id ?? ''), String(ev.request_id ?? '')]);
            if (tombstonedTurns.has(key)) {
              provenanceRejected.push({ op, reason: 'tombstoned_evidence' });
            } else if (op.op === 'memory_fact_evidence') {
              const fid = String(ev.fact_id ?? '');
              const list = batchFactEvidence.get(fid) ?? [];
              list.push(ev);
              batchFactEvidence.set(fid, list);
            } else if (op.op === 'memory_record_evidence') {
              const rp = String(ev.record_path ?? '');
              const list = batchRecordEvidence.get(rp) ?? [];
              list.push(ev);
              batchRecordEvidence.set(rp, list);
            }
          }
        }
        const batchBlockedFacts = new Set<string>();
        const batchBlockedRecords = new Set<string>();
        for (const r of provenanceRejected) {
          if (r.op.op === 'memory_fact_evidence' && r.op.after && typeof r.op.after === 'object') {
            batchBlockedFacts.add(String((r.op.after as Record<string, MindValue>).fact_id ?? ''));
          } else if (r.op.op === 'memory_record_evidence' && r.op.after && typeof r.op.after === 'object') {
            batchBlockedRecords.add(String((r.op.after as Record<string, MindValue>).record_path ?? ''));
          }
        }

        const isTombstonedFactOp = (op: Op): boolean => {
          if (op.op !== 'memory_facts' || op.after === null || typeof op.after !== 'object' || Array.isArray(op.after)) {
            return false;
          }
          const row = op.after as Record<string, MindValue>;
          const fid = String(row.id ?? '');
          if (batchBlockedFacts.has(fid)) return true;

          const survivingEv: Record<string, unknown>[] = [];
          const checkEv = (ev: Record<string, unknown>): boolean => {
            const conv = String(ev.conversation_id ?? '');
            const req = String(ev.request_id ?? '');
            if (tombstonedTurns.has(JSON.stringify([conv, req]))) return false;
            return true;
          };

          for (const ev of batchFactEvidence.get(fid) ?? []) {
            if (checkEv(ev)) survivingEv.push(ev);
          }
          const dbEvRows = db
            .prepare('SELECT conversation_id, request_id, provenance_origin, role FROM memory_fact_evidence WHERE fact_id=?')
            .all(fid) as Record<string, unknown>[];
          for (const ev of dbEvRows) {
            if (checkEv(ev)) survivingEv.push(ev);
          }

          const hasProtectedOwnerEv = (evs: readonly Record<string, unknown>[]) =>
            evs.some(ev => String(ev.provenance_origin) === 'owner' && String(ev.role) === 'owner');

          const isProtected = protectedTypes.has(String(row.type ?? ''));
          const isReinstate =
            op.before === null ||
            (typeof op.before === 'object' &&
              !Array.isArray(op.before) &&
              String((op.before as Record<string, MindValue>).status ?? '') !== 'active' &&
              String(row.status ?? '') === 'active');

          if (isReinstate) {
            if (isProtected && context.origin !== 'owner' && survivingEv.length === 0) {
              return true;
            }
            if (isProtected && survivingEv.length > 0 && !hasProtectedOwnerEv(survivingEv)) {
              return true;
            }
            if (survivingEv.length === 0 && context.origin !== 'owner' && context.origin !== 'tool') {
              return true;
            }
            const beforeRow =
              op.before && typeof op.before === 'object' && !Array.isArray(op.before)
                ? (op.before as Record<string, MindValue>)
                : null;
            if (beforeRow && String(beforeRow.status) === 'superseded' && typeof beforeRow.superseded_by === 'string') {
              const successorId = beforeRow.superseded_by;
              const successorInDb = db.prepare('SELECT 1 FROM memory_facts WHERE id=?').get(successorId);
              const successorInBatch = ops.some(
                o => o.op === 'memory_facts' && o.id === JSON.stringify([successorId]) && o.after !== null,
              );
              if (!successorInDb && !successorInBatch) {
                return true;
              }
            }
          }
          return false;
        };

        for (const op of ops) {
          if (isTombstonedFactOp(op)) {
            provenanceRejected.push({ op, reason: 'tombstoned_evidence' });
            continue;
          }
          if (op.op === 'memory_records' && op.after !== null && typeof op.after === 'object' && !Array.isArray(op.after)) {
            const rec = op.after as Record<string, MindValue>;
            const rp = String(rec.path ?? '');
            if (batchBlockedRecords.has(rp)) {
              provenanceRejected.push({ op, reason: 'tombstoned_evidence' });
              continue;
            }
            const beforeRec =
              op.before && typeof op.before === 'object' && !Array.isArray(op.before)
                ? (op.before as Record<string, MindValue>)
                : null;
            const fieldChangedToNonNull = (field: 'name' | 'goal' | 'summary', val: MindValue) =>
              typeof val === 'string' && val.length > 0 && (!beforeRec || beforeRec[field] !== val);
            const hasFieldSupport = (field: 'name' | 'goal' | 'summary', value: string): boolean => {
              const inBatch = (batchRecordEvidence.get(rp) ?? []).some(
                ev => String(ev.field) === field && String(ev.value) === value,
              );
              if (inBatch) return true;
              const rows = db
                .prepare('SELECT conversation_id, request_id FROM memory_record_evidence WHERE record_path=? AND field=? AND value=?')
                .all(rp, field, value) as { conversation_id: string; request_id: string }[];
              return rows.some(r => !tombstonedTurns.has(JSON.stringify([r.conversation_id, r.request_id])));
            };
            const isRevertLike =
              context.origin === 'owner' &&
              beforeRec !== null &&
              (batchRecordEvidence.get(rp)?.length ?? 0) === 0;
            if (isRevertLike) {
              const metaMissing =
                (fieldChangedToNonNull('goal', rec.goal ?? null) && !hasFieldSupport('goal', String(rec.goal))) ||
                (fieldChangedToNonNull('summary', rec.summary ?? null) && !hasFieldSupport('summary', String(rec.summary)));
              if (metaMissing) {
                provenanceRejected.push({ op, reason: 'tombstoned_evidence' });
                continue;
              }
            }
            if (op.before === null && (String(rec.type) === 'world' || String(rec.type) === 'workstream')) {
              const hasBatchFact = ops.some(
                o =>
                  o.op === 'memory_facts' &&
                  o.after !== null &&
                  typeof o.after === 'object' &&
                  !Array.isArray(o.after) &&
                  String((o.after as Record<string, MindValue>).record_path ?? '') === rp &&
                  !provenanceRejected.some(r => r.op === o),
              );
              const hasBatchRecEv = (batchRecordEvidence.get(rp)?.length ?? 0) > 0;
              const hasDbFact = Boolean(db.prepare('SELECT 1 FROM memory_facts WHERE record_path=? LIMIT 1').get(rp));
              const hasDbRecEv = Boolean(
                db.prepare('SELECT 1 FROM memory_record_evidence WHERE record_path=? LIMIT 1').get(rp),
              );
              if (!hasBatchFact && !hasBatchRecEv && !hasDbFact && !hasDbRecEv && context.origin !== 'owner') {
                provenanceRejected.push({ op, reason: 'tombstoned_evidence' });
              }
            }
          }
        }
      }
    }

    const hasSecretInField = (val: MindValue | undefined, isPathOrId = false): boolean => {
      if (typeof val !== 'string' || !val) return false;
      return isPathOrId
        ? detectRecordPathSecrets(val).length > 0
        : detectSecretsWithCanonical(val).allSpans.length > 0;
    };
    const isFieldNewOrChanged = (
      before: Record<string, MindValue> | null,
      after: Record<string, MindValue>,
      key: string,
    ): boolean => before === null || before[key] !== after[key];

    if (!isErasureChangeset) {
      for (const op of ops) {
        if (op.after === null || typeof op.after !== 'object' || Array.isArray(op.after)) continue;
        const after = op.after as Record<string, MindValue>;
        const before =
          op.before !== null && typeof op.before === 'object' && !Array.isArray(op.before)
            ? (op.before as Record<string, MindValue>)
            : null;
        if (op.op === 'memory_records') {
          if (
            (isFieldNewOrChanged(before, after, 'path') && hasSecretInField(after.path, true)) ||
            (isFieldNewOrChanged(before, after, 'slug') && hasSecretInField(after.slug, true)) ||
            (isFieldNewOrChanged(before, after, 'name') && hasSecretInField(after.name, true)) ||
            (isFieldNewOrChanged(before, after, 'aliases') && hasSecretInField(after.aliases, true)) ||
            (isFieldNewOrChanged(before, after, 'goal') && hasSecretInField(after.goal)) ||
            (isFieldNewOrChanged(before, after, 'summary') && hasSecretInField(after.summary))
          ) {
            provenanceRejected.push({ op, reason: 'secret_or_pii_blocked' });
          }
        } else if (op.op === 'memory_facts') {
          if (
            (isFieldNewOrChanged(before, after, 'record_path') && hasSecretInField(after.record_path, true)) ||
            (isFieldNewOrChanged(before, after, 'fact') && hasSecretInField(after.fact)) ||
            (isFieldNewOrChanged(before, after, 'normalized_fact') && hasSecretInField(after.normalized_fact)) ||
            (isFieldNewOrChanged(before, after, 'scope') && hasSecretInField(after.scope)) ||
            (isFieldNewOrChanged(before, after, 'forget_reason') && hasSecretInField(after.forget_reason))
          ) {
            provenanceRejected.push({ op, reason: 'secret_or_pii_blocked' });
          }
        } else if (op.op === 'memory_fact_evidence') {
          if (isFieldNewOrChanged(before, after, 'quote') && hasSecretInField(after.quote)) {
            provenanceRejected.push({ op, reason: 'secret_or_pii_blocked' });
          }
        } else if (op.op === 'memory_record_evidence') {
          if (
            (isFieldNewOrChanged(before, after, 'record_path') && hasSecretInField(after.record_path, true)) ||
            (isFieldNewOrChanged(before, after, 'value') &&
              hasSecretInField(
                after.value,
                String(after.field ?? '') === 'name' || String(after.field ?? '') === 'alias',
              ))
          ) {
            provenanceRejected.push({ op, reason: 'secret_or_pii_blocked' });
          }
        }
      }
    }

    const batchFactTypeById = new Map<string, string>();
    const batchFactEvByFactId = new Map<string, Record<string, MindValue>[]>();
    for (const op of ops) {
      if (op.op === 'memory_facts' && op.after !== null && typeof op.after === 'object' && !Array.isArray(op.after)) {
        const after = op.after as Record<string, MindValue>;
        batchFactTypeById.set(String(after.id ?? ''), String(after.type ?? ''));
      } else if (
        op.op === 'memory_fact_evidence' &&
        op.after !== null &&
        typeof op.after === 'object' &&
        !Array.isArray(op.after)
      ) {
        const ev = op.after as Record<string, MindValue>;
        const fid = String(ev.fact_id ?? '');
        const list = batchFactEvByFactId.get(fid) ?? [];
        list.push(ev);
        batchFactEvByFactId.set(fid, list);
      }
    }
    const resolveFactType = (factId: string): string => {
      const fromBatch = batchFactTypeById.get(factId);
      if (fromBatch !== undefined) return fromBatch;
      const row = db.prepare('SELECT type FROM memory_facts WHERE id=?').get(factId) as { type?: string } | undefined;
      return String(row?.type ?? '');
    };
    const isOwnerEvidenceRow = (ev: Record<string, unknown>): boolean =>
      String(ev.provenance_origin ?? '') === 'owner' && String(ev.role ?? '') === 'owner';

    for (const op of ops) {
      if (
        (op.op === 'memory_fact_evidence' || op.op === 'memory_record_evidence') &&
        op.after !== null &&
        typeof op.after === 'object' &&
        !Array.isArray(op.after)
      ) {
        const ev = op.after as Record<string, MindValue>;
        if (context.origin === 'explore' && String(ev.provenance_origin ?? '') === 'owner') {
          provenanceRejected.push({ op, reason: 'provenance_owner_required' });
          continue;
        }
        if (op.op === 'memory_fact_evidence' && !isErasureChangeset) {
          const targetType = resolveFactType(String(ev.fact_id ?? ''));
          if (protectedTypes.has(targetType) && !isOwnerEvidenceRow(ev)) {
            provenanceRejected.push({ op, reason: 'provenance_owner_required' });
            continue;
          }
        }
      }
      if (
        context.origin === 'sleep' &&
        op.op === 'memory_records' &&
        op.after !== null &&
        typeof op.after === 'object' &&
        !Array.isArray(op.after)
      ) {
        const afterRec = op.after as Record<string, MindValue>;
        const beforeRec =
          op.before !== null && typeof op.before === 'object' && !Array.isArray(op.before)
            ? (op.before as Record<string, MindValue>)
            : null;
        if (afterRec.summary !== null && afterRec.summary !== undefined && (beforeRec === null || afterRec.summary !== beforeRec.summary)) {
          provenanceRejected.push({ op, reason: 'sleep_summary_forbidden' });
          continue;
        }
      }
      if (op.op !== 'memory_facts') continue;
      if (op.after === null) {
        if (
          !isErasureChangeset &&
          op.before !== null &&
          typeof op.before === 'object' &&
          !Array.isArray(op.before)
        ) {
          const before = op.before as Record<string, MindValue>;
          if (
            (protectedTypes.has(String(before.type ?? '')) || String(before.provenance_origin ?? '') === 'owner') &&
            context.origin !== 'owner'
          ) {
            provenanceRejected.push({ op, reason: 'provenance_owner_required' });
          }
        }
        continue;
      }
      if (typeof op.after !== 'object' || Array.isArray(op.after)) continue;
      const after = op.after as Record<string, MindValue>;
      const before =
        op.before !== null && typeof op.before === 'object' && !Array.isArray(op.before)
          ? (op.before as Record<string, MindValue>)
          : null;
      if (context.origin === 'sleep') {
        if (before === null) {
          provenanceRejected.push({ op, reason: 'sleep_fact_creation_forbidden' });
          continue;
        }
        if (String(after.fact ?? '') !== String(before.fact ?? '') || String(after.type ?? '') !== String(before.type ?? '')) {
          provenanceRejected.push({ op, reason: 'sleep_fact_rewrite_forbidden' });
          continue;
        }
      }
      const type = String(after.type ?? '');
      const origin = String(after.provenance_origin ?? '');
      const fid = String(after.id ?? '');
      if (protectedTypes.has(type)) {
        if (context.origin === 'explore') {
          provenanceRejected.push({ op, reason: 'provenance_owner_required' });
          continue;
        }
        if (origin !== 'owner') {
          provenanceRejected.push({ op, reason: 'provenance_owner_required' });
          continue;
        }
        if (before !== null && String(before.provenance_origin ?? '') === 'owner' && origin !== 'owner') {
          provenanceRejected.push({ op, reason: 'provenance_downgrade_forbidden' });
          continue;
        }
        if (!isErasureChangeset) {
          const evsForFact = batchFactEvByFactId.get(fid) ?? [];
          if (evsForFact.some(ev => !isOwnerEvidenceRow(ev))) {
            provenanceRejected.push({ op, reason: 'provenance_owner_required' });
            continue;
          }
          if (context.origin === 'turn' && String(after.status ?? '') === 'active') {
            const hasOwnerEvInBatchForFact = evsForFact.some(isOwnerEvidenceRow);
            const hasOwnerEvInDb =
              before !== null &&
              Boolean(
                db
                  .prepare(
                    "SELECT 1 FROM memory_fact_evidence WHERE fact_id=? AND provenance_origin='owner' AND role='owner' LIMIT 1",
                  )
                  .get(fid),
              );
            if (!hasOwnerEvInBatchForFact && !hasOwnerEvInDb) {
              provenanceRejected.push({ op, reason: 'provenance_owner_required' });
              continue;
            }
          }
        }
        if (
          context.origin === 'turn' &&
          !isErasureChangeset &&
          before !== null &&
          String(before.status) === 'active' &&
          (String(after.status) === 'forgotten' || String(after.status) === 'superseded')
        ) {
          const successorId = typeof after.superseded_by === 'string' ? after.superseded_by : null;
          const relevantEv = successorId
            ? (batchFactEvByFactId.get(successorId) ?? [])
            : ops
                .filter(
                  evOp =>
                    evOp.op === 'memory_fact_evidence' &&
                    evOp.after !== null &&
                    typeof evOp.after === 'object' &&
                    !Array.isArray(evOp.after),
                )
                .map(evOp => evOp.after as Record<string, MindValue>);
          const hasOwnerEvInBatch =
            relevantEv.some(isOwnerEvidenceRow) && relevantEv.every(isOwnerEvidenceRow);
          if (!hasOwnerEvInBatch) {
            provenanceRejected.push({ op, reason: 'provenance_owner_required' });
            continue;
          }
        }
      } else {
        if (before !== null && String(before.provenance_origin ?? '') === 'owner' && context.origin === 'explore') {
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
