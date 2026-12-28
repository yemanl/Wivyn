import { metadataSupportingTurns } from '../../runtime/mind-evidence.js';
import type { MindValue, Op, TurnRef } from '../../runtime/mind.js';
import { memoryOp, type MemoryStore } from './store.js';
import {
  buildEvidenceRow,
  type TypedFactEvidenceRow,
  type TypedFactProvenance,
  type TypedMemoryType,
  type TypedRecordEvidenceRow,
  type TypedRecordRow,
  type TypedVerifiedEvidence,
  type TypedBatchState,
  type TypedWriteMeta,
} from './typed.js';
import { parseAliases } from './typed-normalize.js';

export type ResolvedEvidenceMetadata = {
  filteredMeta: TypedWriteMeta | undefined;
  metaNameTurns: TurnRef[] | undefined;
  metaGoalTurns: TurnRef[] | undefined;
  metaLifecycleTurns: TurnRef[] | undefined;
  metaAliasTurns: Map<string, TurnRef[]>;
  multiTurnEvidence: boolean;
};

export function resolveEvidenceMetadata(
  effectiveMeta: TypedWriteMeta | undefined,
  sanitizedEvidenceList: readonly TypedVerifiedEvidence[] | undefined,
): ResolvedEvidenceMetadata {
  let filteredMeta: TypedWriteMeta | undefined = effectiveMeta;
  let metaNameTurns: TurnRef[] | undefined;
  let metaGoalTurns: TurnRef[] | undefined;
  let metaLifecycleTurns: TurnRef[] | undefined;
  const metaAliasTurns = new Map<string, TurnRef[]>();
  const uniqueEvidenceTurns = sanitizedEvidenceList?.length
    ? [
        ...new Map(
          sanitizedEvidenceList.map(ev => [JSON.stringify([ev.turn.conversationId, ev.turn.requestId]), ev.turn]),
        ).values(),
      ]
    : [];
  const multiTurnEvidence = uniqueEvidenceTurns.length > 1;
  if (sanitizedEvidenceList?.length && filteredMeta) {
    const nextMeta: TypedWriteMeta = { ...filteredMeta };
    if (nextMeta.goal !== undefined) {
      const trimmedGoal = nextMeta.goal.trim().slice(0, 500);
      if (trimmedGoal) {
        const turns = metadataSupportingTurns(trimmedGoal, sanitizedEvidenceList);
        if (turns.length > 0) {
          metaGoalTurns = turns;
        } else {
          delete nextMeta.goal;
        }
      }
    }
    // Resolve supplied aliases and explicit lifecycle changes (including explicit 'active' reactivation)
    // against supporting testimony regardless of quotation count.
    if (nextMeta.aliases?.length) {
      const supportedAliases: string[] = [];
      for (const rawAlias of nextMeta.aliases) {
        const trimmed = rawAlias.trim();
        if (!trimmed) continue;
        const turns = metadataSupportingTurns(trimmed, sanitizedEvidenceList);
        if (turns.length > 0) {
          supportedAliases.push(trimmed);
          metaAliasTurns.set(trimmed, turns);
        }
      }
      if (supportedAliases.length > 0) {
        nextMeta.aliases = supportedAliases;
      } else {
        delete nextMeta.aliases;
      }
    }
    if (nextMeta.lifecycleStatus !== undefined) {
      const turns = metadataSupportingTurns(nextMeta.lifecycleStatus, sanitizedEvidenceList);
      if (turns.length > 0) {
        metaLifecycleTurns = turns;
      } else {
        delete nextMeta.lifecycleStatus;
      }
    }
    if (multiTurnEvidence) {
      if (nextMeta.name !== undefined && nextMeta.name.trim().length > 0) {
        const turns = metadataSupportingTurns(nextMeta.name.trim(), sanitizedEvidenceList);
        if (turns.length > 0) {
          metaNameTurns = turns;
        } else {
          delete nextMeta.name;
        }
      }
    } else if (uniqueEvidenceTurns.length === 1) {
      metaNameTurns = uniqueEvidenceTurns;
    }
    filteredMeta = nextMeta;
  }
  return { filteredMeta, metaNameTurns, metaGoalTurns, metaLifecycleTurns, metaAliasTurns, multiTurnEvidence };
}

export function createEvidenceAttachers(params: {
  store: MemoryStore;
  type: TypedMemoryType;
  record: TypedRecordRow;
  recordBefore: TypedRecordRow | null;
  provenance: TypedFactProvenance;
  now: number;
  turn: TurnRef | undefined;
  rawQuote: string;
  quoteStart: number;
  quoteEnd: number;
  sanitizedEvidenceList: readonly TypedVerifiedEvidence[] | undefined;
  directEvidenceSet: ReadonlySet<TypedVerifiedEvidence>;
  metaSupport: ResolvedEvidenceMetadata;
  batchState: TypedBatchState | undefined;
  ops: Op[];
  pushEvidenceRow: (ev: TypedFactEvidenceRow) => void;
}) {
  const {
    store,
    type,
    record,
    recordBefore,
    provenance,
    now,
    turn,
    rawQuote,
    quoteStart,
    quoteEnd,
    sanitizedEvidenceList,
    directEvidenceSet,
    metaSupport,
    batchState,
    ops,
    pushEvidenceRow,
  } = params;
  const { filteredMeta, metaNameTurns, metaGoalTurns, metaLifecycleTurns, metaAliasTurns, multiTurnEvidence } =
    metaSupport;

  const isStrongerEvidenceCandidate = (
    next: { item: TypedVerifiedEvidence; isDirect: boolean },
    cur: { item: TypedVerifiedEvidence; isDirect: boolean },
  ): boolean => {
    if (next.isDirect !== cur.isDirect) return next.isDirect;
    const nextOwnerOrigin = next.item.provenanceOrigin === 'owner';
    const curOwnerOrigin = cur.item.provenanceOrigin === 'owner';
    if (nextOwnerOrigin !== curOwnerOrigin) return nextOwnerOrigin;
    const nextOwnerRole = next.item.role === 'owner';
    const curOwnerRole = cur.item.role === 'owner';
    if (nextOwnerRole !== curOwnerRole) return nextOwnerRole;
    if (next.item.quote.length !== cur.item.quote.length) return next.item.quote.length > cur.item.quote.length;
    return next.item.end > cur.item.end;
  };

  const attachEvidenceOps = (factId: string): TurnRef[] => {
    const turnsUsed: TurnRef[] = [];
    if (sanitizedEvidenceList?.length) {
      // Resolve overlapping quotations sharing the same primary key (turn, role, start) before emitting ops,
      // preferring independently sufficient direct testimony over contextual evidence.
      const resolvedBySlot = new Map<string, { item: TypedVerifiedEvidence; isDirect: boolean }>();
      for (const item of sanitizedEvidenceList) {
        const candidate = { item, isDirect: directEvidenceSet.has(item) };
        const slotKey = JSON.stringify([item.turn.conversationId, item.turn.requestId, item.role, item.start]);
        const existing = resolvedBySlot.get(slotKey);
        if (!existing || isStrongerEvidenceCandidate(candidate, existing)) {
          resolvedBySlot.set(slotKey, candidate);
        }
      }
      for (const { item, isDirect } of resolvedBySlot.values()) {
        const ev = buildEvidenceRow(
          factId,
          item.provenanceOrigin,
          now,
          item.turn,
          item.quote,
          item.start,
          item.end,
          item.role,
          isDirect ? 'direct' : 'inherited',
        );
        pushEvidenceRow(ev);
        if (isDirect) turnsUsed.push(item.turn);
      }
      return turnsUsed;
    }
    const ev = buildEvidenceRow(factId, provenance, now, turn, rawQuote, quoteStart, quoteEnd);
    pushEvidenceRow(ev);
    turnsUsed.push({ conversationId: ev.conversation_id, requestId: ev.request_id });
    return turnsUsed;
  };

  const attachRecordMetadataEvidence = (turnsUsed: readonly TurnRef[]) => {
    if (type !== 'world' && type !== 'workstream') return;
    const dedupTurns = (list: readonly TurnRef[]) => [
      ...new Map(list.map(t => [JSON.stringify([t.conversationId, t.requestId]), t])).values(),
    ];
    const uniqueTurns = dedupTurns(turnsUsed);
    const emitMetaEv = (
      field: 'record' | 'name' | 'alias' | 'goal' | 'lifecycle',
      value: string,
      fieldTurns: readonly TurnRef[] = uniqueTurns,
    ) => {
      for (const t of dedupTurns(fieldTurns)) {
        const key = JSON.stringify([record.path, field, value, t.conversationId, t.requestId]);
        if (batchState?.recordEvidenceKeys?.has(key)) continue;
        const exists = store.db
          .prepare(
            'SELECT 1 FROM memory_record_evidence WHERE record_path=? AND field=? AND value=? AND conversation_id=? AND request_id=?',
          )
          .get(record.path, field, value, t.conversationId, t.requestId);
        if (!exists) {
          const row: TypedRecordEvidenceRow = {
            record_path: record.path,
            field,
            value,
            conversation_id: t.conversationId,
            request_id: t.requestId,
            created_at: now,
          };
          ops.push(memoryOp('memory_record_evidence', row as unknown as MindValue));
          batchState?.recordEvidenceKeys?.add(key);
        }
      }
    };
    emitMetaEv('record', '', uniqueTurns);
    const resolveNameTurns = (label: string): readonly TurnRef[] => {
      if (metaNameTurns) return metaNameTurns;
      if (multiTurnEvidence && sanitizedEvidenceList?.length) {
        const matched = metadataSupportingTurns(label, sanitizedEvidenceList);
        if (matched.length > 0) return matched;
        return metadataSupportingTurns(record.slug.replace(/-/g, ' '), sanitizedEvidenceList);
      }
      return uniqueTurns;
    };
    if (recordBefore === null) {
      const turns = resolveNameTurns(record.name);
      if (turns.length > 0) emitMetaEv('name', record.name, turns);
    } else if (filteredMeta?.name !== undefined && filteredMeta.name.trim().length > 0) {
      const suppliedName = filteredMeta.name.trim();
      const turns = resolveNameTurns(suppliedName);
      if (turns.length > 0) {
        if (suppliedName.toLocaleLowerCase('en') === record.name.toLocaleLowerCase('en')) {
          emitMetaEv('name', record.name, turns);
        } else {
          emitMetaEv('name', suppliedName, turns);
          const existingAliases = parseAliases(record.aliases);
          if (existingAliases.some(a => a.toLocaleLowerCase('en') === suppliedName.toLocaleLowerCase('en'))) {
            emitMetaEv('alias', suppliedName, turns);
          }
        }
      }
    }
    for (const rawAlias of filteredMeta?.aliases ?? []) {
      const trimmed = rawAlias.trim();
      if (!trimmed) continue;
      const turns = metaAliasTurns.get(trimmed) ?? uniqueTurns;
      if (turns.length > 0) emitMetaEv('alias', trimmed, turns);
    }
    if (type === 'workstream' && filteredMeta?.goal !== undefined) {
      const trimmedGoal = filteredMeta.goal.trim().slice(0, 500);
      const turns = metaGoalTurns ?? uniqueTurns;
      if (trimmedGoal && turns.length > 0) emitMetaEv('goal', trimmedGoal, turns);
    }
    if (
      type === 'workstream' &&
      (filteredMeta?.lifecycleStatus !== undefined ||
        (recordBefore !== null && recordBefore.lifecycle_status !== record.lifecycle_status))
    ) {
      const turns = metaLifecycleTurns ?? uniqueTurns;
      if (turns.length > 0) emitMetaEv('lifecycle', record.lifecycle_status, turns);
    }
  };

  return { attachEvidenceOps, attachRecordMetadataEvidence };
}

export function createEvidencePusher(
  store: MemoryStore,
  ops: Op[],
  batchState: TypedBatchState | undefined,
): (ev: TypedFactEvidenceRow) => void {
  const isStrongerEvidenceRow = (next: TypedFactEvidenceRow, cur: TypedFactEvidenceRow): boolean => {
    if (next.attestation !== cur.attestation) return next.attestation === 'direct';
    const nextOwnerOrigin = next.provenance_origin === 'owner';
    const curOwnerOrigin = cur.provenance_origin === 'owner';
    if (nextOwnerOrigin !== curOwnerOrigin) return nextOwnerOrigin;
    const nextOwnerRole = next.role === 'owner';
    const curOwnerRole = cur.role === 'owner';
    if (nextOwnerRole !== curOwnerRole) return nextOwnerRole;
    if (next.quote.length !== cur.quote.length) return next.quote.length > cur.quote.length;
    return next.end > cur.end;
  };

  const localEvidenceRows = new Map<string, { opIdx: number; row: TypedFactEvidenceRow }>();
  const pushEvidenceRow = (ev: TypedFactEvidenceRow) => {
    const key = JSON.stringify([ev.fact_id, ev.conversation_id, ev.request_id, ev.role, ev.start]);
    const localExisting = localEvidenceRows.get(key);
    if (localExisting) {
      if (!isStrongerEvidenceRow(ev, localExisting.row)) return;
      const upgraded: TypedFactEvidenceRow = {
        ...localExisting.row,
        provenance_origin: ev.provenance_origin,
        quote: ev.quote,
        end: ev.end,
        attestation: ev.attestation,
      };
      ops[localExisting.opIdx] = {
        ...ops[localExisting.opIdx]!,
        after: upgraded as unknown as MindValue,
      };
      localExisting.row = upgraded;
      if (batchState?.evidenceRows) {
        const list = batchState.evidenceRows.get(ev.fact_id);
        if (list) {
          const idx = list.findIndex(
            r =>
              r.conversation_id === ev.conversation_id &&
              r.request_id === ev.request_id &&
              r.role === ev.role &&
              r.start === ev.start,
          );
          if (idx >= 0) list[idx] = upgraded;
        }
      }
      return;
    }
    if (batchState?.evidenceKeys?.has(key)) {
      const list = batchState.evidenceRows?.get(ev.fact_id);
      const existingBatch = list?.find(
        r =>
          r.conversation_id === ev.conversation_id &&
          r.request_id === ev.request_id &&
          r.role === ev.role &&
          r.start === ev.start,
      );
      if (!existingBatch || !isStrongerEvidenceRow(ev, existingBatch)) return;
      const upgraded: TypedFactEvidenceRow = {
        ...existingBatch,
        provenance_origin: ev.provenance_origin,
        quote: ev.quote,
        end: ev.end,
        attestation: ev.attestation,
      };
      const opIdx = ops.length;
      ops.push(memoryOp('memory_fact_evidence', upgraded as unknown as MindValue, existingBatch as unknown as MindValue));
      localEvidenceRows.set(key, { opIdx, row: upgraded });
      if (list) {
        const idx = list.indexOf(existingBatch);
        if (idx >= 0) list[idx] = upgraded;
      }
      return;
    }
    const already = store.db
      .prepare(
        'SELECT * FROM memory_fact_evidence WHERE fact_id=? AND conversation_id=? AND request_id=? AND role=? AND start=?',
      )
      .get(ev.fact_id, ev.conversation_id, ev.request_id, ev.role, ev.start) as
      | TypedFactEvidenceRow
      | undefined;
    if (!already) {
      const opIdx = ops.length;
      ops.push(memoryOp('memory_fact_evidence', ev as unknown as MindValue));
      localEvidenceRows.set(key, { opIdx, row: ev });
      batchState?.evidenceKeys?.add(key);
      if (batchState) {
        if (!batchState.evidenceRows) batchState.evidenceRows = new Map();
        const list = batchState.evidenceRows.get(ev.fact_id) ?? [];
        list.push(ev);
        batchState.evidenceRows.set(ev.fact_id, list);
      }
    } else if (isStrongerEvidenceRow(ev, already)) {
      const upgraded: TypedFactEvidenceRow = {
        ...already,
        provenance_origin: ev.provenance_origin,
        quote: ev.quote,
        end: ev.end,
        attestation: ev.attestation,
      };
      const opIdx = ops.length;
      ops.push(memoryOp('memory_fact_evidence', upgraded as unknown as MindValue, already as unknown as MindValue));
      localEvidenceRows.set(key, { opIdx, row: upgraded });
      batchState?.evidenceKeys?.add(key);
      if (batchState) {
        if (!batchState.evidenceRows) batchState.evidenceRows = new Map();
        const list = batchState.evidenceRows.get(ev.fact_id) ?? [];
        list.push(upgraded);
        batchState.evidenceRows.set(ev.fact_id, list);
      }
    }
  };

  return pushEvidenceRow;
}
