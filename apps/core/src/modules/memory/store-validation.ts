import { canonical } from '../../runtime/mind-store.js';
import {
  factCorroboratesSlug,
  NEUTRAL_IDENTITY_CONVERSATION_ID,
  NEUTRAL_IDENTITY_REQUEST_ID,
} from './forgetting.js';
import { appendSlugSuffix, slugifyRecordName } from './typed-normalize.js';
import { consolidateTyped } from './typed-sleep.js';
import type { DatabaseSync } from 'node:sqlite';
import type { MindParticipant, MindValue, Op } from '../../runtime/mind.js';
import { detectRecordPathSecrets, detectSecretsWithCanonical } from '../../runtime/mind-secrets.js';

function slugMatchesIdentity(slug: string, value: string): boolean {
  const base = slugifyRecordName(value);
  if (!base) return false;
  if (base === slug) return true;
  const suffixMatch = /-(\d+)$/.exec(slug);
  if (suffixMatch && Number(suffixMatch[1]) >= 2) {
    return appendSlugSuffix(base, suffixMatch[1]!) === slug;
  }
  return false;
}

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

function projectedSupport(db: DatabaseSync): MindParticipant['validate'] {
  return (ops, context) => {
    const rejected: { op: Op; reason: string }[] = [];
    if (!ops.length) return rejected;
    const paths = new Map<string, Set<Op>>();
    const blocked = collectTombstonedTurns(db);
    const survives = (ev: Record<string, unknown>) =>
      !blocked.has(JSON.stringify([ev.conversation_id, ev.request_id]));
    const trackPath = (path: unknown, op: Op) => {
      if ((!context.compensating && !context.forgetting) || typeof path !== 'string') return;
      const related = paths.get(path) ?? new Set<Op>();
      related.add(op);
      paths.set(path, related);
    };
    const readFact = db.prepare('SELECT type, record_path, provenance_origin, source FROM memory_facts WHERE id=?');
    const direct = db.prepare("SELECT * FROM memory_fact_evidence WHERE fact_id=? AND attestation='direct'");
    for (const op of ops) {
      // Row keys cannot change. A moved fact can affect both its old and new record.
      for (const image of [op.before, op.after]) {
        const row = image as Record<string, MindValue> | null;
        trackPath(row?.record_path ?? row?.path, op);
      }
      if (op.op !== 'memory_facts' && op.op !== 'memory_fact_evidence') continue;
      const row = (op.after ?? op.before) as Record<string, MindValue> | null;
      const id = String(row?.fact_id ?? row?.id);
      const fact = readFact.get(id);
      if (!fact) continue;
      trackPath(fact.record_path, op);
      const protectedFact = fact.type === 'behavior' || fact.type === 'user_profile';
      const isFactInsertOrReinstate =
        op.op === 'memory_facts' &&
        op.after !== null &&
        typeof op.after === 'object' &&
        !Array.isArray(op.after) &&
        (op.before === null ||
          (typeof op.before === 'object' &&
            !Array.isArray(op.before) &&
            String((op.before as Record<string, MindValue>).status ?? '') !== 'active' &&
            String((op.after as Record<string, MindValue>).status ?? '') === 'active'));
      if (
        protectedFact ||
        isFactInsertOrReinstate ||
        context.compensating ||
        context.forgetting ||
        (op.op === 'memory_fact_evidence' && op.before)
      ) {
        const survivingDirect = direct.all(id).filter(ev => survives(ev));
        const supported = survivingDirect.some(
          ev => !protectedFact || (ev.role === 'owner' && ev.provenance_origin === 'owner'),
        );
        if (!supported) {
          rejected.push({ op, reason: protectedFact ? 'provenance_owner_required' : 'forgotten_evidence' });
        } else if (
          context.forgetting &&
          op.op === 'memory_facts' &&
          op.before !== null &&
          op.after !== null &&
          typeof op.before === 'object' &&
          !Array.isArray(op.before) &&
          typeof op.after === 'object' &&
          !Array.isArray(op.after)
        ) {
          const b = op.before as Record<string, MindValue>;
          const a = op.after as Record<string, MindValue>;
          if (String(a.provenance_origin ?? '') !== String(b.provenance_origin ?? '')) {
            const hasMatchingOrigin = survivingDirect.some(
              ev => String(ev.provenance_origin ?? '') === String(a.provenance_origin ?? ''),
            );
            if (!hasMatchingOrigin) {
              rejected.push({ op, reason: 'erasure_operation_forbidden' });
            }
          }
        }
      }
    }
    for (const [path, related] of paths) {
      const rec = db.prepare('SELECT * FROM memory_records WHERE path=?').get(path);
      if (!rec || (rec.type !== 'world' && rec.type !== 'workstream')) continue;
      const evidence = db.prepare('SELECT * FROM memory_record_evidence WHERE record_path=?').all(path).filter(survives);
      const has = (field: string, value: unknown) => evidence.some(ev => ev.field === field && ev.value === value);
      const slug = String(rec.slug);
      const corroborated = db.prepare("SELECT fact FROM memory_facts WHERE record_path=? AND status='active'")
        .all(path).some(f => factCorroboratesSlug(String(f.fact), slug));
      const identity = evidence.filter(ev => ev.field === 'alias' || ev.field === 'name');
      const aliases: unknown = JSON.parse(String(rec.aliases));
      if ((!identity.some(ev => ev.value === rec.name) && !(corroborated && rec.name === slug)) ||
          (!corroborated && !identity.some(ev => slugMatchesIdentity(slug, String(ev.value)))) ||
          !Array.isArray(aliases) || aliases.some(alias => !has('alias', alias)) ||
          (rec.goal && !has('goal', rec.goal)) || (rec.summary && !has('summary', rec.summary)) ||
          (rec.lifecycle_status !== 'active' && !has('lifecycle', rec.lifecycle_status))) {
        for (const op of related) rejected.push({ op, reason: 'forgotten_evidence' });
      }
    }
    return rejected;
  };
}

export function attachMemoryValidation(db: DatabaseSync, participant: MindParticipant): void {
  participant.validateProjected = projectedSupport(db);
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
      hasTurnsTombstone;

    if (isIrreversibleErasure) {
      for (const op of record.ops) {
        if (op.module !== 'memory') continue;
        pushConflict(op, op.op === 'tombstones' ? 'tombstone_irreversible' : 'forgotten_evidence');
      }
      return extra.length ? [...baseConflicts, ...extra] : baseConflicts;
    }

    if (baseConflicts.length || !touchesTypedMemory) return baseConflicts;
    const originals = record.ops.filter(op => op.module === 'memory').reverse();
    const inverse = originals.map(op => ({ ...op, before: op.after, after: op.before }));
    for (const failure of validate(inverse, {
      origin: 'owner', now: record.createdAt, compensating: true,
    })) {
      pushConflict(originals[inverse.indexOf(failure.op)]!, 'forgotten_evidence');
    }
    for (const op of originals) {
      if ((op.op === 'memory_fact_evidence' || op.op === 'memory_record_evidence') &&
          isTombstonedRow(op.before as Record<string, MindValue> | null)) {
        pushConflict(op, 'forgotten_evidence');
      }
    }
    return extra;
  };
  participant.validate = (ops, context) => {
    const provenanceRejected: { op: Op; reason: string }[] = [];
    const protectedTypes = new Set(['user_profile', 'behavior']);
    const isErasureChangeset = context.forgetting === true;
    const isValidTurnsTombstone = (row: Record<string, MindValue>): boolean => {
      if (String(row.scope ?? '') !== 'turns') return false;
      if (typeof row.spans !== 'string' || !row.spans) return false;
      try {
        const parsed: unknown = JSON.parse(row.spans);
        return (
          Array.isArray(parsed) &&
          parsed.length > 0 &&
          parsed.every(
            item =>
              Array.isArray(item) &&
              item.length === 2 &&
              typeof item[0] === 'string' &&
              item[0].length > 0 &&
              typeof item[1] === 'string' &&
              item[1].length > 0,
          )
        );
      } catch {
        return false;
      }
    };
    for (const op of ops) {
      if (op.op !== 'tombstones') continue;
      if (op.before !== null || op.after === null) {
        provenanceRejected.push({ op, reason: 'tombstone_irreversible' });
        continue;
      }
      if (
        !isErasureChangeset ||
        (context.origin !== 'owner' && context.origin !== 'rewind') ||
        typeof op.after !== 'object' ||
        Array.isArray(op.after) ||
        !isValidTurnsTombstone(op.after as Record<string, MindValue>)
      ) {
        provenanceRejected.push({ op, reason: 'tombstone_creation_forbidden' });
      }
    }
    if (context.origin === 'sleep' && ops.length) {
      // Reproduce the planner at its timestamp. Require complete dedup groups, including carried evidence.
      const fact = ops.find(op => op.op === 'memory_facts');
      const at = Number((fact?.after as Record<string, unknown> | null)?.updated_at ?? context.now);
      const expected = consolidateTyped({ db }, Number.isFinite(at) ? at : context.now).ops;
      const proposed = new Set(ops.map(canonical));
      const allowed = new Set(expected.map(canonical));
      for (const op of ops) {
        const prior = op.before as Record<string, unknown> | null;
        const expired = (op.after as Record<string, unknown> | null)?.status === 'forgotten';
        if (!allowed.has(canonical(op)) ||
            expected.some(peer => peer.group === op.group && !proposed.has(canonical(peer))) ||
            (expired && (prior?.valid_until == null || Number(prior.valid_until) > context.now))) {
          provenanceRejected.push({ op, reason: 'sleep_operation_forbidden' });
        }
      }
    }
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
            if (survivingEv.length === 0) {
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

    const hasSecretInAliases = (val: MindValue | undefined): boolean => {
      if (typeof val !== 'string' || !val) return false;
      if (hasSecretInField(val, true)) return true;
      try {
        const parsed: unknown = JSON.parse(val);
        if (Array.isArray(parsed)) {
          return parsed.some(item => typeof item === 'string' && hasSecretInField(item, true));
        }
      } catch {
        // Ignore malformed JSON here; SQLite CHECK rejects invalid JSON.
      }
      return false;
    };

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
          (isFieldNewOrChanged(before, after, 'aliases') && hasSecretInAliases(after.aliases)) ||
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

    if (isErasureChangeset) {
      // Limit erasure operations to deletion, provenance/supersession repair, and identity relocation.
      const deletedRecordTypes = new Set<string>();
      const insertedRecordPaths = new Map<string, Record<string, MindValue>>();
      const deletedRecEvPayloadKeys = new Set<string>();
      for (const op of ops) {
        if (op.op === 'memory_records') {
          if (op.after === null && op.before !== null && typeof op.before === 'object' && !Array.isArray(op.before)) {
            deletedRecordTypes.add(String((op.before as Record<string, MindValue>).type ?? ''));
          } else if (op.before === null && op.after !== null && typeof op.after === 'object' && !Array.isArray(op.after)) {
            const afterRec = op.after as Record<string, MindValue>;
            insertedRecordPaths.set(String(afterRec.path ?? ''), afterRec);
          }
        } else if (
          op.op === 'memory_record_evidence' &&
          op.after === null &&
          op.before !== null &&
          typeof op.before === 'object' &&
          !Array.isArray(op.before)
        ) {
          const b = op.before as Record<string, MindValue>;
          deletedRecEvPayloadKeys.add(
            JSON.stringify([b.field, b.value, b.conversation_id, b.request_id, b.created_at]),
          );
        }
      }
      const allowedErasureFactMutableCols = new Set([
        'record_path',
        'status',
        'valid_until',
        'superseded_by',
        'provenance_origin',
        'source',
        'updated_at',
      ]);
      const allowedErasureRecordMutableCols = new Set([
        'name',
        'aliases',
        'goal',
        'lifecycle_status',
        'summary',
        'updated_at',
      ]);
      for (const op of ops) {
        if (op.op === 'memory_fact_evidence' && op.after !== null) {
          provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
        } else if (op.op === 'memory_facts' && op.after !== null) {
          if (op.before === null || typeof op.before !== 'object' || Array.isArray(op.before) || typeof op.after !== 'object' || Array.isArray(op.after)) {
            provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
            continue;
          }
          const b = op.before as Record<string, MindValue>;
          const a = op.after as Record<string, MindValue>;
          const illegalFactChange = Object.keys(a).some(
            k => !allowedErasureFactMutableCols.has(k) && canonical(a[k]) !== canonical(b[k]),
          );
          const illegalStatusChange =
            String(a.status ?? '') !== String(b.status ?? '') &&
            !(String(b.status ?? '') === 'superseded' && String(a.status ?? '') === 'active');
          if (illegalFactChange || illegalStatusChange) {
            provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
          }
        } else if (op.op === 'memory_records' && op.after !== null) {
          if (typeof op.after !== 'object' || Array.isArray(op.after)) {
            provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
            continue;
          }
          const a = op.after as Record<string, MindValue>;
          if (op.before === null) {
            if (!deletedRecordTypes.has(String(a.type ?? ''))) {
              provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
            }
          } else if (typeof op.before === 'object' && !Array.isArray(op.before)) {
            const b = op.before as Record<string, MindValue>;
            const illegalRecChange = Object.keys(a).some(
              k => !allowedErasureRecordMutableCols.has(k) && canonical(a[k]) !== canonical(b[k]),
            );
            if (illegalRecChange) {
              provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
            }
          }
        } else if (op.op === 'memory_record_evidence' && op.after !== null) {
          if (op.before !== null || typeof op.after !== 'object' || Array.isArray(op.after)) {
            provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
            continue;
          }
          const a = op.after as Record<string, MindValue>;
          const targetRec = insertedRecordPaths.get(String(a.record_path ?? ''));
          const payloadKey = JSON.stringify([a.field, a.value, a.conversation_id, a.request_id, a.created_at]);
          const isRelocatedEv = Boolean(targetRec && deletedRecEvPayloadKeys.has(payloadKey));
          const isNeutralMarker = Boolean(
            targetRec &&
              String(a.field ?? '') === 'name' &&
              String(a.conversation_id ?? '') === NEUTRAL_IDENTITY_CONVERSATION_ID &&
              String(a.request_id ?? '') === NEUTRAL_IDENTITY_REQUEST_ID &&
              /^record-[0-9a-f]{8}$/.test(String(targetRec.slug ?? '')) &&
              String(a.value ?? '') === `Record ${String(targetRec.slug).slice(7)}`,
          );
          if (!isRelocatedEv && !isNeutralMarker) {
            provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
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
        if (
          op.op === 'memory_record_evidence' &&
          String(ev.conversation_id ?? '') === NEUTRAL_IDENTITY_CONVERSATION_ID &&
          !isErasureChangeset
        ) {
          provenanceRejected.push({ op, reason: 'provenance_owner_required' });
          continue;
        }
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
      if (context.origin === 'sleep' && before === null) {
        provenanceRejected.push({ op, reason: 'sleep_fact_creation_forbidden' });
        continue;
      }
      if (
        before !== null &&
        (String(after.fact ?? '') !== String(before.fact ?? '') ||
          String(after.normalized_fact ?? '') !== String(before.normalized_fact ?? '') ||
          String(after.tokens_json ?? '') !== String(before.tokens_json ?? '') ||
          String(after.type ?? '') !== String(before.type ?? ''))
      ) {
        provenanceRejected.push({
          op,
          reason: context.origin === 'sleep' ? 'sleep_fact_rewrite_forbidden' : 'fact_rewrite_forbidden',
        });
        continue;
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
