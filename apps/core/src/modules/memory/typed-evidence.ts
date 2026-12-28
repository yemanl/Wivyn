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
    if (multiTurnEvidence) {
      if (nextMeta.name !== undefined && nextMeta.name.trim().length > 0) {
        const turns = metadataSupportingTurns(nextMeta.name.trim(), sanitizedEvidenceList);
        if (turns.length > 0) {
          metaNameTurns = turns;
        } else {
          delete nextMeta.name;
        }
      }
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
      if (nextMeta.lifecycleStatus !== undefined && nextMeta.lifecycleStatus !== 'active') {
        const turns = metadataSupportingTurns(nextMeta.lifecycleStatus, sanitizedEvidenceList);
        if (turns.length > 0) {
          metaLifecycleTurns = turns;
        } else {
          delete nextMeta.lifecycleStatus;
        }
      }
    } else if (uniqueEvidenceTurns.length === 1) {
      metaNameTurns = uniqueEvidenceTurns;
      for (const rawAlias of nextMeta.aliases ?? []) {
        const trimmed = rawAlias.trim();
        if (trimmed) metaAliasTurns.set(trimmed, uniqueEvidenceTurns);
      }
      if (nextMeta.lifecycleStatus !== undefined) {
        metaLifecycleTurns = uniqueEvidenceTurns;
      }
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

  const attachEvidenceOps = (factId: string): TurnRef[] => {
    const turnsUsed: TurnRef[] = [];
    if (sanitizedEvidenceList?.length) {
      for (const item of sanitizedEvidenceList) {
        const isDirect = directEvidenceSet.has(item);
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
      (recordBefore === null ||
        filteredMeta?.lifecycleStatus !== undefined ||
        recordBefore.lifecycle_status !== record.lifecycle_status)
    ) {
      const turns = metaLifecycleTurns ?? uniqueTurns;
      if (turns.length > 0) emitMetaEv('lifecycle', record.lifecycle_status, turns);
    }
  };

  return { attachEvidenceOps, attachRecordMetadataEvidence };
}
