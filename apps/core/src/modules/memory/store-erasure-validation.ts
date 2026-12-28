import type { DatabaseSync } from 'node:sqlite';
import type { MindValue, Op } from '../../runtime/mind.js';
import { canonical } from '../../runtime/mind-store.js';
import {
  deriveSurvivingFactProvenance,
  NEUTRAL_IDENTITY_CONVERSATION_ID,
  NEUTRAL_IDENTITY_REQUEST_ID,
} from './forgetting.js';

export function isValidTurnsTombstone(row: Record<string, MindValue>): boolean {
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
}

export function validateErasureChangeset(
  db: DatabaseSync,
  ops: readonly Op[],
  protectedTypes: ReadonlySet<string>,
  provenanceRejected: { op: Op; reason: string }[],
): void {
  // Compute the exact erasure closure from pre-apply DB state and the tombstoned turns so
  // incomplete erasures and unrelated/piggybacked mutations are rejected atomically.
  const erasedTurnPairs: [string, string][] = [];
  const erasedTurnKeys = new Set<string>();
  const tombstoneOps: Op[] = [];
  for (const op of ops) {
    if (
      op.op === 'tombstones' &&
      op.before === null &&
      op.after !== null &&
      typeof op.after === 'object' &&
      !Array.isArray(op.after) &&
      isValidTurnsTombstone(op.after as Record<string, MindValue>)
    ) {
      tombstoneOps.push(op);
      const parsed = JSON.parse(String((op.after as Record<string, MindValue>).spans)) as [string, string][];
      for (const [c, r] of parsed) {
        const key = JSON.stringify([c, r]);
        if (!erasedTurnKeys.has(key)) {
          erasedTurnKeys.add(key);
          erasedTurnPairs.push([c, r]);
        }
      }
    }
  }
  const erasedRefsJson = JSON.stringify(
    erasedTurnPairs.map(([conversationId, requestId]) => ({ conversationId, requestId })),
  );
  const matchedFactEvidence = erasedTurnPairs.length
    ? (db
        .prepare(
          "SELECT e.* FROM memory_fact_evidence e JOIN json_each(?) t ON e.conversation_id=json_extract(t.value,'$.conversationId') AND e.request_id=json_extract(t.value,'$.requestId')",
        )
        .all(erasedRefsJson) as Record<string, unknown>[])
    : [];
  const matchedRecordEvidence = erasedTurnPairs.length
    ? (db
        .prepare(
          "SELECT e.* FROM memory_record_evidence e JOIN json_each(?) t ON e.conversation_id=json_extract(t.value,'$.conversationId') AND e.request_id=json_extract(t.value,'$.requestId')",
        )
        .all(erasedRefsJson) as Record<string, unknown>[])
    : [];

  const factEvKey = (row: Record<string, unknown>) =>
    JSON.stringify([row.fact_id, row.conversation_id, row.request_id, row.role, row.start]);
  const recEvKey = (row: Record<string, unknown>) =>
    JSON.stringify([row.record_path, row.field, row.value, row.conversation_id, row.request_id]);

  const mustDeleteFactEvKeys = new Set<string>();
  const affectedFactIds = new Set<string>();
  for (const row of matchedFactEvidence) {
    mustDeleteFactEvKeys.add(factEvKey(row));
    affectedFactIds.add(String(row.fact_id));
  }

  const mustDeleteFactIds = new Set<string>();
  const deletedFactsById = new Map<string, Record<string, unknown>>();
  const survivingAffectedFactIds = new Set<string>();
  const expectedProvenanceByFactId = new Map<string, { provenance_origin: string; source: string }>();
  const provenanceRepairs = new Map<string, { provenance_origin: string; source: string }>();
  const affectedRecordPaths = new Set<string>();

  for (const factId of affectedFactIds) {
    const factRow = db.prepare('SELECT * FROM memory_facts WHERE id=?').get(factId) as
      | Record<string, unknown>
      | undefined;
    if (!factRow) continue;
    affectedRecordPaths.add(String(factRow.record_path));
    const remainingEv = db
      .prepare(
        "SELECT e.* FROM memory_fact_evidence e WHERE e.fact_id=? AND NOT EXISTS (SELECT 1 FROM json_each(?) t WHERE e.conversation_id=json_extract(t.value,'$.conversationId') AND e.request_id=json_extract(t.value,'$.requestId'))",
      )
      .all(factId, erasedRefsJson) as Record<string, unknown>[];
    const isProtected = protectedTypes.has(String(factRow.type ?? ''));
    const survivesFact =
      remainingEv.length > 0 &&
      remainingEv.some(r => String(r.attestation ?? 'direct') === 'direct') &&
      (!isProtected ||
        remainingEv.some(
          r =>
            String(r.provenance_origin ?? '') === 'owner' &&
            String(r.role ?? '') === 'owner' &&
            String(r.attestation ?? 'direct') === 'direct',
        ));
    if (!survivesFact) {
      mustDeleteFactIds.add(factId);
      deletedFactsById.set(factId, factRow);
      for (const evRow of remainingEv) {
        mustDeleteFactEvKeys.add(factEvKey(evRow));
      }
    } else {
      survivingAffectedFactIds.add(factId);
      const expectedProv = deriveSurvivingFactProvenance(factRow, remainingEv);
      expectedProvenanceByFactId.set(factId, expectedProv);
      if (
        expectedProv.provenance_origin !== String(factRow.provenance_origin ?? '') ||
        expectedProv.source !== String(factRow.source ?? '')
      ) {
        provenanceRepairs.set(factId, expectedProv);
      }
    }
  }

  const supersessionRepairs = new Map<
    string,
    {
      nextSupersededBy: string | null;
      restoreActive: boolean;
      expectedStatus: string;
      expectedValidUntil: MindValue;
    }
  >();
  if (mustDeleteFactIds.size > 0) {
    const resolveSurvivingSuccessor = (startId: string): { successorId: string | null; terminalStatus: string } => {
      let cur: string | null = startId;
      let lastStatus = 'active';
      const visited = new Set<string>();
      while (cur && !visited.has(cur)) {
        visited.add(cur);
        if (!mustDeleteFactIds.has(cur)) {
          return { successorId: cur, terminalStatus: lastStatus };
        }
        const delRow = deletedFactsById.get(cur);
        lastStatus = String(delRow?.status ?? lastStatus);
        cur = delRow?.superseded_by ? String(delRow.superseded_by) : null;
      }
      return { successorId: null, terminalStatus: lastStatus };
    };
    for (const row of db.prepare('SELECT * FROM memory_facts WHERE superseded_by IS NOT NULL').all() as Record<
      string,
      unknown
    >[]) {
      const rowId = String(row.id);
      const supId = String(row.superseded_by);
      if (!mustDeleteFactIds.has(supId) || mustDeleteFactIds.has(rowId)) continue;
      const { successorId, terminalStatus } = resolveSurvivingSuccessor(supId);
      if (successorId) {
        supersessionRepairs.set(rowId, {
          nextSupersededBy: successorId,
          restoreActive: false,
          expectedStatus: String(row.status ?? ''),
          expectedValidUntil: (row.valid_until as MindValue) ?? null,
        });
      } else if (String(row.status) === 'superseded' && terminalStatus !== 'forgotten') {
        supersessionRepairs.set(rowId, {
          nextSupersededBy: null,
          restoreActive: true,
          expectedStatus: 'active',
          expectedValidUntil: null,
        });
        affectedRecordPaths.add(String(row.record_path));
      } else {
        supersessionRepairs.set(rowId, {
          nextSupersededBy: null,
          restoreActive: false,
          expectedStatus: String(row.status ?? ''),
          expectedValidUntil: (row.valid_until as MindValue) ?? null,
        });
      }
    }
  }

  const mustDeleteRecEvKeys = new Set<string>();
  for (const row of matchedRecordEvidence) {
    mustDeleteRecEvKeys.add(recEvKey(row));
    affectedRecordPaths.add(String(row.record_path));
  }

  const mustDeleteRecordPaths = new Set<string>();
  for (const recordPath of affectedRecordPaths) {
    const recordRow = db.prepare('SELECT * FROM memory_records WHERE path=?').get(recordPath) as
      | Record<string, unknown>
      | undefined;
    if (!recordRow) continue;
    const recordType = String(recordRow.type ?? '');
    if (recordType !== 'world' && recordType !== 'workstream') continue;
    const allFacts = db.prepare('SELECT id FROM memory_facts WHERE record_path=?').all(recordPath) as {
      id: string;
    }[];
    const remainingCount = allFacts.filter(f => !mustDeleteFactIds.has(String(f.id))).length;
    if (remainingCount === 0) {
      mustDeleteRecordPaths.add(recordPath);
    }
  }

  const deletedRelocatedRecords = new Map<string, Record<string, MindValue>>();
  const deletedRecordPaths = new Set<string>();
  const insertedRecordPaths = new Map<string, Record<string, MindValue>>();
  const deletedFactEvOpKeys = new Set<string>();
  const deletedFactOpIds = new Set<string>();
  const updatedFactAfterById = new Map<string, Record<string, MindValue>>();
  const deletedRecEvOpKeys = new Set<string>();
  const deletedRecEvPayloadKeys = new Set<string>();

  for (const op of ops) {
    if (op.op === 'memory_records') {
      if (op.after === null && op.before !== null && typeof op.before === 'object' && !Array.isArray(op.before)) {
        const beforeRec = op.before as Record<string, MindValue>;
        const recPath = String(beforeRec.path ?? '');
        deletedRecordPaths.add(recPath);
        if (!mustDeleteRecordPaths.has(recPath)) {
          deletedRelocatedRecords.set(recPath, beforeRec);
        }
      } else if (op.before === null && op.after !== null && typeof op.after === 'object' && !Array.isArray(op.after)) {
        const afterRec = op.after as Record<string, MindValue>;
        insertedRecordPaths.set(String(afterRec.path ?? ''), afterRec);
      }
    } else if (
      op.op === 'memory_fact_evidence' &&
      op.after === null &&
      op.before !== null &&
      typeof op.before === 'object' &&
      !Array.isArray(op.before)
    ) {
      deletedFactEvOpKeys.add(factEvKey(op.before as Record<string, unknown>));
    } else if (op.op === 'memory_facts') {
      if (op.after === null && op.before !== null && typeof op.before === 'object' && !Array.isArray(op.before)) {
        deletedFactOpIds.add(String((op.before as Record<string, MindValue>).id ?? ''));
      } else if (op.after !== null && typeof op.after === 'object' && !Array.isArray(op.after)) {
        const afterRow = op.after as Record<string, MindValue>;
        updatedFactAfterById.set(String(afterRow.id ?? ''), afterRow);
      }
    } else if (
      op.op === 'memory_record_evidence' &&
      op.after === null &&
      op.before !== null &&
      typeof op.before === 'object' &&
      !Array.isArray(op.before)
    ) {
      const b = op.before as Record<string, MindValue>;
      deletedRecEvOpKeys.add(recEvKey(b as Record<string, unknown>));
      deletedRecEvPayloadKeys.add(
        JSON.stringify([b.field, b.value, b.conversation_id, b.request_id, b.created_at]),
      );
    }
  }

  // Completeness: every required delete and every complete post-erasure fact repair
  // (provenance/source and supersession predecessor restoration) must be present and exact.
  const missingProvenanceRepair = [...provenanceRepairs.entries()].some(([id, expected]) => {
    const after = updatedFactAfterById.get(id);
    if (!after) return true;
    return (
      String(after.provenance_origin ?? '') !== expected.provenance_origin ||
      String(after.source ?? '') !== expected.source
    );
  });
  const missingSupersessionRepair = [...supersessionRepairs.entries()].some(([id, repair]) => {
    const after = updatedFactAfterById.get(id);
    if (!after) return true;
    return (
      (after.superseded_by ?? null) !== repair.nextSupersededBy ||
      String(after.status ?? '') !== repair.expectedStatus ||
      canonical(after.valid_until ?? null) !== canonical(repair.expectedValidUntil)
    );
  });
  const missingDeletes =
    [...mustDeleteFactEvKeys].some(k => !deletedFactEvOpKeys.has(k)) ||
    [...mustDeleteFactIds].some(id => !deletedFactOpIds.has(id)) ||
    [...mustDeleteRecEvKeys].some(k => !deletedRecEvOpKeys.has(k)) ||
    [...mustDeleteRecordPaths].some(rp => !deletedRecordPaths.has(rp)) ||
    missingProvenanceRepair ||
    missingSupersessionRepair;
  if (missingDeletes) {
    for (const op of tombstoneOps.length ? tombstoneOps : ops) {
      provenanceRejected.push({ op, reason: 'incomplete_erasure' });
    }
  }

  const relocatedTypes = new Set<string>(
    [...deletedRelocatedRecords.values()].map(rec => String(rec.type ?? '')),
  );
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
    if (op.op === 'memory_fact_evidence') {
      if (op.after !== null || op.before === null || typeof op.before !== 'object' || Array.isArray(op.before)) {
        provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
        continue;
      }
      const k = factEvKey(op.before as Record<string, unknown>);
      if (!mustDeleteFactEvKeys.has(k)) {
        provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
      }
    } else if (op.op === 'memory_facts') {
      if (op.after === null) {
        if (op.before === null || typeof op.before !== 'object' || Array.isArray(op.before)) {
          provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
          continue;
        }
        const fid = String((op.before as Record<string, MindValue>).id ?? '');
        if (!mustDeleteFactIds.has(fid)) {
          provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
        }
        continue;
      }
      if (op.before === null || typeof op.before !== 'object' || Array.isArray(op.before) || typeof op.after !== 'object' || Array.isArray(op.after)) {
        provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
        continue;
      }
      const b = op.before as Record<string, MindValue>;
      const a = op.after as Record<string, MindValue>;
      const fid = String(a.id ?? '');
      const illegalFactChange = Object.keys(a).some(
        k => !allowedErasureFactMutableCols.has(k) && canonical(a[k]) !== canonical(b[k]),
      );
      if (illegalFactChange) {
        provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
        continue;
      }
      const repair = supersessionRepairs.get(fid);
      const expectedProv = expectedProvenanceByFactId.get(fid);
      const changedRecordPath = canonical(a.record_path) !== canonical(b.record_path);
      const changedStatus = canonical(a.status) !== canonical(b.status);
      const changedValidUntil = canonical(a.valid_until) !== canonical(b.valid_until);
      const changedSupersededBy = canonical(a.superseded_by) !== canonical(b.superseded_by);
      const changedProvenance =
        canonical(a.provenance_origin) !== canonical(b.provenance_origin) ||
        canonical(a.source) !== canonical(b.source);

      let validMutation =
        changedRecordPath || changedStatus || changedValidUntil || changedSupersededBy || changedProvenance;
      if (changedRecordPath) {
        const oldRec = deletedRelocatedRecords.get(String(b.record_path ?? ''));
        const newRec = insertedRecordPaths.get(String(a.record_path ?? ''));
        if (!oldRec || !newRec || String(oldRec.type ?? '') !== String(newRec.type ?? '')) {
          validMutation = false;
        }
      }
      if (expectedProv) {
        if (
          String(a.provenance_origin ?? '') !== expectedProv.provenance_origin ||
          String(a.source ?? '') !== expectedProv.source
        ) {
          validMutation = false;
        }
      } else if (changedProvenance) {
        validMutation = false;
      }
      if (repair) {
        if (
          (a.superseded_by ?? null) !== repair.nextSupersededBy ||
          String(a.status ?? '') !== repair.expectedStatus ||
          canonical(a.valid_until ?? null) !== canonical(repair.expectedValidUntil)
        ) {
          validMutation = false;
        }
      } else if (changedSupersededBy || changedStatus || changedValidUntil) {
        validMutation = false;
      }
      if (!validMutation) {
        provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
      }
    } else if (op.op === 'memory_records') {
      if (op.after === null) {
        if (op.before === null || typeof op.before !== 'object' || Array.isArray(op.before)) {
          provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
          continue;
        }
        const rp = String((op.before as Record<string, MindValue>).path ?? '');
        if (!affectedRecordPaths.has(rp)) {
          provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
        }
        continue;
      }
      if (typeof op.after !== 'object' || Array.isArray(op.after)) {
        provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
        continue;
      }
      const a = op.after as Record<string, MindValue>;
      if (op.before === null) {
        if (!relocatedTypes.has(String(a.type ?? ''))) {
          provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
        }
      } else if (typeof op.before === 'object' && !Array.isArray(op.before)) {
        const b = op.before as Record<string, MindValue>;
        const rp = String(b.path ?? '');
        const illegalRecChange =
          !affectedRecordPaths.has(rp) ||
          Object.keys(a).some(
            k => !allowedErasureRecordMutableCols.has(k) && canonical(a[k]) !== canonical(b[k]),
          );
        if (illegalRecChange) {
          provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
        }
      }
    } else if (op.op === 'memory_record_evidence') {
      if (op.after === null) {
        if (op.before === null || typeof op.before !== 'object' || Array.isArray(op.before)) {
          provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
          continue;
        }
        const b = op.before as Record<string, MindValue>;
        const k = recEvKey(b as Record<string, unknown>);
        const rp = String(b.record_path ?? '');
        const allowedDelete =
          mustDeleteRecEvKeys.has(k) ||
          deletedRecordPaths.has(rp) ||
          (String(b.field ?? '') === 'summary' && affectedRecordPaths.has(rp));
        if (!allowedDelete) {
          provenanceRejected.push({ op, reason: 'erasure_operation_forbidden' });
        }
        continue;
      }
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
