import { randomUUID } from 'node:crypto';
import { localDay } from '../../runtime/local-day.js';
import { exactQuote, primaryTestimony } from '../../runtime/mind-evidence.js';
import type { EvidenceTurn, MindValue, Op, TurnRef } from '../../runtime/mind.js';
import { memoryOp, type MemoryStore } from './store.js';
import { hasOwnerFactProtection, resolveOrCreateRecord } from './typed-ops.js';
import {
  BLOCKED_PII_MESSAGE,
  BLOCKED_SECRET_MESSAGE,
  detectRecordPathSecrets,
  detectSecretsWithCanonical,
  redactWithCanonical,
  scanTypedWriteSecrets,
  type SecretCategory,
} from './secrets.js';
import {
  compareFactsForDedup,
  extractCanonicalTokens,
  mergeAliases,
  normalizeFact,
  parseAliases,
  validateSingleSentenceFact,
} from './typed-normalize.js';
export { mergeAliases, parseAliases };

export const TYPED_MEMORY_TYPES = ['world', 'user_profile', 'behavior', 'workstream'] as const;
export type TypedMemoryType = (typeof TYPED_MEMORY_TYPES)[number];
export const WORLD_ENTITY_KINDS = ['person', 'place', 'organization'] as const;
export type WorldEntityKind = (typeof WORLD_ENTITY_KINDS)[number];
export const WORKSTREAM_LIFECYCLE_STATUSES = ['active', 'paused', 'completed', 'archived'] as const;
export type WorkstreamLifecycleStatus = (typeof WORKSTREAM_LIFECYCLE_STATUSES)[number];
export type TypedFactStatus = 'active' | 'superseded' | 'forgotten' | 'archived';
export type TypedFactProvenance =
  | 'owner'
  | 'backgroundTask'
  | 'routine'
  | 'pulse'
  | 'internalFeedback'
  | 'sleep';
export type VerifiedTurnProvenance =
  | 'owner'
  | 'routine'
  | 'backgroundTask'
  | 'pulse'
  | 'internalFeedback'
  | 'delegation'
  | 'sleep';
export type TypedFactSource = 'told' | 'observed' | 'inferred' | 'reflected';

export type TypedVerifiedEvidence = {
  turn: TurnRef;
  provenanceOrigin: TypedFactProvenance;
  role: 'owner' | 'wivyn' | 'system';
  quote: string;
  start: number;
  end: number;
};

export type TypedWriteMeta = {
  path?: string | undefined;
  kind?: WorldEntityKind | undefined;
  name?: string | undefined;
  aliases?: readonly string[] | undefined;
  goal?: string | undefined;
  lifecycleStatus?: WorkstreamLifecycleStatus | undefined;
  date?: string | undefined;
  scope?: string | undefined;
  quote?: string | undefined;
};

export type TypedWriteInput = {
  type: string;
  fact: string;
  meta?: TypedWriteMeta | undefined;
};

export type TypedWriteContext = {
  provenance: VerifiedTurnProvenance;
  now: number;
  turn?: TurnRef | undefined;
  turns?: readonly EvidenceTurn[] | undefined;
  evidenceList?: readonly TypedVerifiedEvidence[] | undefined;
  source?: TypedFactSource | undefined;
  confidence?: number | undefined;
  scope?: string | null | undefined;
  validFrom?: number | undefined;
  skipTombstoneCheck?: boolean | undefined;
  maxFactChars?: number | undefined;
};

export type TypedConflictHint = {
  existingFactId: string;
  existingFact: string;
  factDate: string;
};

export type TypedWritePlan =
  | {
      action: 'written' | 'dedup_exact' | 'dedup_near_merged' | 'dedup_near_refined';
      ops: readonly Op[];
      recordPath: string;
      factId: string;
      supersededFactId?: string | undefined;
      conflictHint?: TypedConflictHint | undefined;
      redacted?: boolean | undefined;
      message?: string | undefined;
    }
  | {
      action: 'blocked_secret';
      ops: readonly [];
      categories: SecretCategory[];
      message: string;
    }
  | {
      action: 'rejected';
      ops: readonly [];
      reason: string;
      message?: string | undefined;
    };

export type TypedForgetMeta = {
  path?: string | undefined;
  kind?: WorldEntityKind | undefined;
  name?: string | undefined;
  date?: string | undefined;
  reason?: string | undefined;
};

export type TypedForgetInput = {
  type: string;
  fact: string;
  meta?: TypedForgetMeta | undefined;
};

export type TypedForgetContext = {
  provenance: VerifiedTurnProvenance;
  now: number;
};

export type TypedForgetPlan =
  | {
      status: 'forgotten';
      ops: readonly Op[];
      recordPath: string;
      factId: string;
      validFrom: number;
      validUntil: number;
    }
  | {
      status: 'not_found';
      ops: readonly [];
    }
  | {
      status: 'ambiguous';
      ops: readonly [];
      candidates: { recordPath: string; fact: string; factDate: string }[];
    }
  | {
      status: 'rejected';
      ops: readonly [];
      reason: string;
    };

export type TypedRecordRow = {
  path: string;
  type: TypedMemoryType;
  slug: string;
  name: string;
  entity_kind: WorldEntityKind | null;
  aliases: string;
  goal: string | null;
  lifecycle_status: WorkstreamLifecycleStatus;
  summary: string | null;
  created_at: number;
  updated_at: number;
};

export type TypedFactRow = {
  id: string;
  record_path: string;
  type: TypedMemoryType;
  fact: string;
  normalized_fact: string;
  tokens_json: string;
  fact_date: string;
  valid_from: number;
  valid_until: number | null;
  status: TypedFactStatus;
  superseded_by: string | null;
  provenance_origin: TypedFactProvenance;
  source: TypedFactSource;
  confidence: number;
  scope: string | null;
  created_at: number;
  updated_at: number;
  forgotten_at: number | null;
  forget_reason: string | null;
};

export type TypedRecordEvidenceRow = {
  record_path: string;
  field: 'record' | 'name' | 'alias' | 'goal' | 'lifecycle' | 'summary';
  value: string;
  conversation_id: string;
  request_id: string;
  created_at: number;
};

export type TypedFactEvidenceRow = {
  fact_id: string;
  conversation_id: string;
  request_id: string;
  provenance_origin: TypedFactProvenance;
  role: 'owner' | 'wivyn' | 'system';
  quote: string;
  start: number;
  end: number;
  attestation: 'direct' | 'inherited';
  created_at: number;
};


export type TypedBatchState = {
  records: Map<string, TypedRecordRow>;
  facts: Map<string, TypedFactRow>;
  evidenceKeys?: Set<string> | undefined;
  evidenceRows?: Map<string, TypedFactEvidenceRow[]> | undefined;
  recordEvidenceKeys?: Set<string> | undefined;
};

export function createTypedBatchState(): TypedBatchState {
  return {
    records: new Map(),
    facts: new Map(),
    evidenceKeys: new Set(),
    evidenceRows: new Map(),
    recordEvidenceKeys: new Set(),
  };
}

export function isTypedMemoryType(value: string): value is TypedMemoryType {
  return (TYPED_MEMORY_TYPES as readonly string[]).includes(value);
}

export function isWorldEntityKind(value: string): value is WorldEntityKind {
  return (WORLD_ENTITY_KINDS as readonly string[]).includes(value);
}

export function checkTypedMutationProvenance(
  provenance: VerifiedTurnProvenance,
  type: TypedMemoryType,
): string | null {
  if (provenance === 'delegation') return 'root_turn_required';
  if (provenance === 'internalFeedback') {
    return type === 'user_profile' || type === 'behavior'
      ? 'provenance_owner_required'
      : 'internal_feedback_read_only';
  }
  if (type === 'user_profile' || type === 'behavior') {
    if (provenance !== 'owner') {
      return 'provenance_owner_required';
    }
  }
  return null;
}

export function defaultSourceForProvenance(provenance: TypedFactProvenance): TypedFactSource {
  switch (provenance) {
    case 'owner':
      return 'told';
    case 'sleep':
      return 'reflected';
    default:
      return 'observed';
  }
}



function parseTokens(raw: unknown): string[] {
  try {
    const parsed = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function parseStrictCalendarDate(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m! - 1 || dt.getUTCDate() !== d) return null;
  return trimmed;
}

function parseIsoDate(raw: string | undefined, fallbackNow: number): string | null {
  if (raw === undefined) return localDay(fallbackNow).date;
  return parseStrictCalendarDate(raw);
}

export function isTurnBlocked(store: MemoryStore, turn: TurnRef): boolean {
  return store.db
    .prepare("SELECT spans FROM tombstones WHERE scope<>'reflection'")
    .all()
    .some(row => {
      const spans = JSON.parse(String(row.spans)) as [string, string][];
      return spans.some(
        ([conversationId, requestId]) =>
          conversationId === turn.conversationId && requestId === turn.requestId,
      );
    });
}

export function buildEvidenceRow(
  factId: string,
  provenance: TypedFactProvenance,
  now: number,
  turn: TurnRef | undefined,
  quote: string,
  start: number,
  end: number,
  roleOverride?: 'owner' | 'wivyn' | 'system',
  attestation: 'direct' | 'inherited' = 'direct',
): TypedFactEvidenceRow {
  const role: 'owner' | 'wivyn' | 'system' =
    roleOverride ??
    (provenance === 'owner'
      ? 'owner'
      : provenance === 'sleep'
        ? 'system'
        : 'wivyn');
  return {
    fact_id: factId,
    conversation_id: turn?.conversationId ?? provenance,
    request_id: turn?.requestId ?? `sys:${factId}`,
    provenance_origin: provenance,
    role,
    quote,
    start,
    end,
    attestation,
    created_at: now,
  };
}


export function attachGroup(ops: readonly Op[], group: string): Op[] {
  return ops.map(op => ({ ...op, group }));
}

export function planTypedWrite(
  store: MemoryStore,
  input: TypedWriteInput,
  context: TypedWriteContext,
  batchState?: TypedBatchState,
): TypedWritePlan {
  if (!isTypedMemoryType(input.type)) {
    return { action: 'rejected', ops: [], reason: 'unsupported_memory_type' };
  }
  const type = input.type;

  const authError = checkTypedMutationProvenance(context.provenance, type);
  if (authError) {
    return { action: 'rejected', ops: [], reason: authError };
  }
  const provenance = context.provenance as TypedFactProvenance;

  // Validate exact quote against active turn BEFORE any Tier B redaction.
  // Reject supplied turn quotes whenever supporting turn text is unavailable or exactQuote fails (#22).
  let quoteStart = 0;
  let quoteEnd = 0;
  if (context.evidenceList?.length) {
    if (type === 'user_profile' || type === 'behavior') {
      if (context.evidenceList.some(ev => ev.provenanceOrigin !== 'owner' || ev.role !== 'owner')) {
        return { action: 'rejected', ops: [], reason: 'provenance_owner_required' };
      }
    }
    for (const ev of context.evidenceList) {
      if (ev.role === 'system') continue;
      const trimmedEv = ev.quote.trim();
      if (!trimmedEv || !/[\p{L}\p{N}]/u.test(trimmedEv)) {
        return { action: 'rejected', ops: [], reason: 'quote_not_exact' };
      }
    }
  }
  if (
    input.meta?.quote !== undefined &&
    (input.meta.quote.trim().length === 0 || !/[\p{L}\p{N}]/u.test(input.meta.quote)) &&
    !context.evidenceList?.length
  ) {
    return { action: 'rejected', ops: [], reason: 'quote_not_exact' };
  }
  let rawQuote = input.meta?.quote && input.meta.quote.trim().length > 0 ? input.meta.quote : '';
  if (rawQuote.length > 0 && !context.evidenceList?.length) {
    if (!context.turn || !context.turns?.length) {
      return { action: 'rejected', ops: [], reason: 'quote_not_exact' };
    }
    const role: 'owner' | 'wivyn' = provenance === 'owner' ? 'owner' : 'wivyn';
    try {
      const checked = exactQuote({ requestId: context.turn.requestId, role, text: rawQuote }, context.turns);
      quoteStart = checked.start;
      quoteEnd = checked.end;
    } catch {
      return { action: 'rejected', ops: [], reason: 'quote_not_exact' };
    }
  }

  // Deterministic secret & PII guard over ALL persisted inputs and inherited scope BEFORE constructing any Op (#7).
  const inheritedScope = input.meta?.scope === undefined ? context.scope : undefined;
  const scan = scanTypedWriteSecrets({
    fact: input.fact,
    scope: inheritedScope,
    extraQuotes: context.evidenceList?.map(e => e.quote),
    meta: input.meta,
  });
  if (scan.verdict === 'block') {
    return {
      action: 'blocked_secret',
      ops: [],
      categories: scan.categories,
      message: scan.message,
    };
  }

  let effectiveFact = scan.verdict === 'redact' ? scan.fact : input.fact;
  const effectiveMeta: TypedWriteMeta | undefined =
    scan.verdict === 'redact'
      ? {
          ...input.meta,
          ...(scan.goal !== undefined ? { goal: scan.goal } : {}),
          ...(scan.quote !== undefined ? { quote: scan.quote } : {}),
        }
      : input.meta;
  if (scan.verdict === 'redact' && scan.quote !== undefined) {
    rawQuote = scan.quote;
    quoteEnd = quoteStart + rawQuote.length;
  }

  const sanitizedEvidenceList: TypedVerifiedEvidence[] | undefined = context.evidenceList?.map(ev => {
    const evScan = detectSecretsWithCanonical(ev.quote);
    if (!evScan.allSpans.length) return ev;
    const scrubbed = redactWithCanonical(ev.quote, evScan);
    return { ...ev, quote: scrubbed, end: ev.start + scrubbed.length };
  });

  // Multi-quote proposals have one primary testimony. For protected rules require
  // an isolated quotation of the rule, independent of the surrounding context.
  const primary = primaryTestimony(effectiveFact, sanitizedEvidenceList ?? []);
  if (primary && (sanitizedEvidenceList?.length ?? 0) > 1 &&
      (type === 'behavior' || type === 'user_profile') &&
      primary.quote.trim() !== effectiveFact.trim()) {
    return { action: 'rejected', ops: [], reason: 'provenance_owner_required' };
  }
  const sentenceCheck = validateSingleSentenceFact(effectiveFact, context.maxFactChars);
  if (!sentenceCheck.ok) {
    return { action: 'rejected', ops: [], reason: sentenceCheck.reason };
  }
  effectiveFact = sentenceCheck.fact;

  // Re-scan the canonical post-normalization sentence and normalized representation before creating ops.
  const canonicalFactScan = scanTypedWriteSecrets({ fact: effectiveFact });
  if (canonicalFactScan.verdict === 'block') {
    return {
      action: 'blocked_secret',
      ops: [],
      categories: canonicalFactScan.categories,
      message: canonicalFactScan.message,
    };
  }
  if (canonicalFactScan.verdict === 'redact') {
    effectiveFact = canonicalFactScan.fact;
  }
  const incomingNormalizedPreCheck = normalizeFact(effectiveFact);
  const normalizedSpans = detectSecretsWithCanonical(incomingNormalizedPreCheck).allSpans;
  if (normalizedSpans.length > 0) {
    const categories = [...new Set(normalizedSpans.map(s => s.category))].sort();
    return {
      action: 'blocked_secret',
      ops: [],
      categories,
      message: normalizedSpans.some(s => s.tier === 'tier_a') ? BLOCKED_SECRET_MESSAGE : BLOCKED_PII_MESSAGE,
    };
  }

  const factDate = parseIsoDate(effectiveMeta?.date, context.now);
  if (!factDate) {
    return { action: 'rejected', ops: [], reason: 'invalid_fact_date' };
  }

  // Verify ALL referenced turns against tombstones (#12, #23).
  if (!context.skipTombstoneCheck) {
    const turnsToCheck: TurnRef[] = [];
    if (context.turn) turnsToCheck.push(context.turn);
    for (const ev of sanitizedEvidenceList ?? []) turnsToCheck.push(ev.turn);
    for (const ref of turnsToCheck) {
      if (isTurnBlocked(store, ref)) {
        return { action: 'rejected', ops: [], reason: 'forgotten_evidence' };
      }
    }
  }

  const resolvedRes = resolveOrCreateRecord(store, type, effectiveMeta, context.now, batchState?.records);
  if (!resolvedRes.ok) {
    return { action: 'rejected', ops: [], reason: resolvedRes.reason };
  }
  const { record, before: recordBefore, changed: recordChanged } = resolvedRes.resolved;

  // Validate derived canonical record path & identity fields BEFORE constructing any Op.
  const derivedIdentitySpans = [
    ...detectRecordPathSecrets(record.path),
    ...detectRecordPathSecrets(record.slug),
    ...detectRecordPathSecrets(record.name),
    ...parseAliases(record.aliases).flatMap(alias => detectRecordPathSecrets(alias)),
  ];
  if (derivedIdentitySpans.length > 0) {
    const categories = [...new Set(derivedIdentitySpans.map(s => s.category))].sort();
    return {
      action: 'blocked_secret',
      ops: [],
      categories,
      message: derivedIdentitySpans.some(s => s.tier === 'tier_a') ? BLOCKED_SECRET_MESSAGE : BLOCKED_PII_MESSAGE,
    };
  }

  const groupId = `typed_write:${randomUUID()}`;
  const ops: Op[] = [];
  if (recordChanged) {
    ops.push(memoryOp('memory_records', record as unknown as MindValue, (recordBefore ?? null) as unknown as MindValue));
    batchState?.records.set(record.path, record);
  }

  const incomingNormalized = normalizeFact(effectiveFact);
  const incomingTokens = extractCanonicalTokens(effectiveFact);
  const incomingConfidence =
    context.confidence ?? (provenance === 'owner' ? 1.0 : 0.8);
  const incomingSource = context.source ?? defaultSourceForProvenance(provenance);
  const scope = effectiveMeta?.scope ?? context.scope ?? null;

  // Load all active facts in the same record (including batchState if running in a batch).
  const dbActiveFacts = store.db
    .prepare("SELECT * FROM memory_facts WHERE record_path=? AND status='active' ORDER BY valid_from DESC, id ASC")
    .all(record.path) as TypedFactRow[];
  const activeFactsMap = new Map(dbActiveFacts.map(f => [f.id, f]));
  if (batchState) {
    for (const f of batchState.facts.values()) {
      if (f.record_path === record.path) {
        if (f.status === 'active') activeFactsMap.set(f.id, f);
        else activeFactsMap.delete(f.id);
      }
    }
  }
  const activeFacts = [...activeFactsMap.values()];

  const localEvidenceKeys = new Set<string>();
  const pushEvidenceRow = (ev: TypedFactEvidenceRow) => {
    const key = JSON.stringify([ev.fact_id, ev.conversation_id, ev.request_id, ev.role, ev.start]);
    if (localEvidenceKeys.has(key) || batchState?.evidenceKeys?.has(key)) return;
    const already = store.db
      .prepare(
        'SELECT * FROM memory_fact_evidence WHERE fact_id=? AND conversation_id=? AND request_id=? AND role=? AND start=?',
      )
      .get(ev.fact_id, ev.conversation_id, ev.request_id, ev.role, ev.start) as
      | TypedFactEvidenceRow
      | undefined;
    if (!already) {
      ops.push(memoryOp('memory_fact_evidence', ev as unknown as MindValue));
      localEvidenceKeys.add(key);
      batchState?.evidenceKeys?.add(key);
      if (batchState) {
        if (!batchState.evidenceRows) batchState.evidenceRows = new Map();
        const list = batchState.evidenceRows.get(ev.fact_id) ?? [];
        list.push(ev);
        batchState.evidenceRows.set(ev.fact_id, list);
      }
    } else if (already.attestation === 'inherited' && ev.attestation === 'direct') {
      const upgraded: TypedFactEvidenceRow = { ...already, attestation: 'direct' };
      ops.push(memoryOp('memory_fact_evidence', upgraded as unknown as MindValue, already as unknown as MindValue));
      localEvidenceKeys.add(key);
      batchState?.evidenceKeys?.add(key);
    }
  };

  const invalidateRecordSummaryIfPresent = () => {
    if (record.summary === null) return;
    const clearedRecord: TypedRecordRow = { ...record, summary: null, updated_at: context.now };
    const existingRecOpIdx = ops.findIndex(
      op => op.op === 'memory_records' && op.id === JSON.stringify([record.path]),
    );
    if (existingRecOpIdx >= 0) {
      const priorOp = ops[existingRecOpIdx]!;
      ops[existingRecOpIdx] = { ...priorOp, after: clearedRecord as unknown as MindValue };
    } else {
      ops.push(
        memoryOp('memory_records', clearedRecord as unknown as MindValue, (recordBefore ?? record) as unknown as MindValue),
      );
    }
    batchState?.records.set(record.path, clearedRecord);
    try {
      const sumEvRows = store.db
        .prepare("SELECT * FROM memory_record_evidence WHERE record_path=? AND field='summary'")
        .all(record.path) as TypedRecordEvidenceRow[];
      for (const evRow of sumEvRows) {
        ops.push(memoryOp('memory_record_evidence', null, evRow as unknown as MindValue));
      }
    } catch {
      // Ignore if table absent in synthetic DBs.
    }
  };

  const attachEvidenceOps = (factId: string): TurnRef[] => {
    const turnsUsed: TurnRef[] = [];
    if (sanitizedEvidenceList?.length) {
      for (const item of sanitizedEvidenceList) {
        const ev = buildEvidenceRow(
          factId,
          item.provenanceOrigin,
          context.now,
          item.turn,
          item.quote,
          item.start,
          item.end,
          item.role,
          item === primary ? 'direct' : 'inherited',
        );
        pushEvidenceRow(ev);
        if (item === primary) turnsUsed.push(item.turn);
      }
      return turnsUsed;
    }
    const ev = buildEvidenceRow(factId, provenance, context.now, context.turn, rawQuote, quoteStart, quoteEnd);
    pushEvidenceRow(ev);
    turnsUsed.push({ conversationId: ev.conversation_id, requestId: ev.request_id });
    return turnsUsed;
  };

  const attachRecordMetadataEvidence = (turnsUsed: readonly TurnRef[]) => {
    if (type !== 'world' && type !== 'workstream') return;
    const uniqueTurns = [
      ...new Map(turnsUsed.map(t => [JSON.stringify([t.conversationId, t.requestId]), t])).values(),
    ];
    const emitMetaEv = (field: 'record' | 'name' | 'alias' | 'goal' | 'lifecycle', value: string) => {
      for (const t of uniqueTurns) {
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
            created_at: context.now,
          };
          ops.push(memoryOp('memory_record_evidence', row as unknown as MindValue));
          batchState?.recordEvidenceKeys?.add(key);
        }
      }
    };
    emitMetaEv('record', '');
    if (recordBefore === null) {
      emitMetaEv('name', record.name);
    } else if (effectiveMeta?.name !== undefined && effectiveMeta.name.trim().length > 0) {
      const suppliedName = effectiveMeta.name.trim();
      if (suppliedName.toLocaleLowerCase('en') === record.name.toLocaleLowerCase('en')) {
        emitMetaEv('name', record.name);
      } else {
        // Writer identified the record via an alias or alternate label — record only what the writer supplied (#5).
        emitMetaEv('name', suppliedName);
        const existingAliases = parseAliases(record.aliases);
        if (existingAliases.some(a => a.toLocaleLowerCase('en') === suppliedName.toLocaleLowerCase('en'))) {
          emitMetaEv('alias', suppliedName);
        }
      }
    }
    for (const rawAlias of effectiveMeta?.aliases ?? []) {
      const trimmed = rawAlias.trim();
      if (trimmed) emitMetaEv('alias', trimmed);
    }
    if (type === 'workstream' && effectiveMeta?.goal !== undefined) {
      const trimmedGoal = effectiveMeta.goal.trim().slice(0, 500);
      if (trimmedGoal) emitMetaEv('goal', trimmedGoal);
    }
    if (
      type === 'workstream' &&
      (recordBefore === null ||
        effectiveMeta?.lifecycleStatus !== undefined ||
        recordBefore.lifecycle_status !== record.lifecycle_status)
    ) {
      emitMetaEv('lifecycle', record.lifecycle_status);
    }
  };

  let bestNear: { row: TypedFactRow; kind: 'near_merged' | 'near_refined'; score: number } | undefined;
  let bestConflict: { row: TypedFactRow; stemOverlap: number } | undefined;

  const enforceFactDate = effectiveMeta?.date !== undefined || type === 'workstream';
  for (const existing of activeFacts) {
    const cmp = compareFactsForDedup(
      {
        fact: existing.fact,
        normalizedFact: existing.normalized_fact,
        tokens: parseTokens(existing.tokens_json),
        ...(enforceFactDate ? { factDate: existing.fact_date } : {}),
      },
      {
        fact: effectiveFact,
        normalizedFact: incomingNormalized,
        tokens: incomingTokens,
        ...(enforceFactDate ? { factDate } : {}),
      },
    );
    if (cmp.kind === 'exact') {
      const updatedExisting: TypedFactRow = {
        ...existing,
        confidence: Math.max(existing.confidence, incomingConfidence),
        updated_at: context.now,
      };
      ops.push(memoryOp('memory_facts', updatedExisting as unknown as MindValue, existing as unknown as MindValue));
      batchState?.facts.set(updatedExisting.id, updatedExisting);
      const usedTurns = attachEvidenceOps(existing.id);
      attachRecordMetadataEvidence(usedTurns);
      return {
        action: 'dedup_exact',
        ops: attachGroup(ops, groupId),
        recordPath: record.path,
        factId: existing.id,
        ...(scan.verdict === 'redact' ? { redacted: true, message: scan.message } : {}),
      };
    }
    if (cmp.kind === 'near_merged' || cmp.kind === 'near_refined') {
      if (!bestNear || cmp.score > bestNear.score) {
        bestNear = { row: existing, kind: cmp.kind, score: cmp.score };
      }
    } else if (cmp.kind === 'conflict') {
      if (!bestConflict || cmp.stemOverlap > bestConflict.stemOverlap) {
        bestConflict = { row: existing, stemOverlap: cmp.stemOverlap };
      }
    }
  }

  if (bestNear) {
    const existing = bestNear.row;
    const incomingHasOwnerAuthority = provenance === 'owner';
    const canSupersede =
      bestNear.kind === 'near_refined' &&
      !(hasOwnerFactProtection(store, existing, batchState) && !incomingHasOwnerAuthority);

    if (canSupersede) {
      const newId = randomUUID();
      const newFact: TypedFactRow = {
        id: newId,
        record_path: record.path,
        type,
        fact: effectiveFact,
        normalized_fact: incomingNormalized,
        tokens_json: JSON.stringify(incomingTokens),
        fact_date: factDate,
        valid_from: context.validFrom ?? context.now,
        valid_until: null,
        status: 'active',
        superseded_by: null,
        provenance_origin: existing.provenance_origin === 'owner' && incomingHasOwnerAuthority ? 'owner' : provenance,
        source: incomingSource,
        confidence: Math.max(existing.confidence, incomingConfidence),
        scope: scope ?? existing.scope,
        created_at: context.now,
        updated_at: context.now,
        forgotten_at: null,
        forget_reason: null,
      };
      const supersededExisting: TypedFactRow = {
        ...existing,
        status: 'superseded',
        valid_until: context.now,
        superseded_by: newId,
        updated_at: context.now,
      };
      // Insert new fact first so FK superseded_by -> newId is satisfied.
      ops.push(memoryOp('memory_facts', newFact as unknown as MindValue));
      ops.push(memoryOp('memory_facts', supersededExisting as unknown as MindValue, existing as unknown as MindValue));
      batchState?.facts.set(newFact.id, newFact);
      batchState?.facts.set(supersededExisting.id, supersededExisting);

      // Attach the refining turn's direct attestation first so direct always wins over inherited
      // if the same turn also authored the predecessor in the same batch.
      const usedTurns = attachEvidenceOps(newId);
      // Carry forward existing evidence onto the richer fact as inherited lineage per ADR-0034 §3.2.
      const existingEvRows = store.db
        .prepare('SELECT * FROM memory_fact_evidence WHERE fact_id=?')
        .all(existing.id) as Record<string, MindValue>[];
      const pendingEvRows = batchState?.evidenceRows?.get(existing.id) ?? [];
      for (const evRow of existingEvRows) {
        pushEvidenceRow({
          fact_id: newId,
          conversation_id: String(evRow.conversation_id),
          request_id: String(evRow.request_id),
          provenance_origin: evRow.provenance_origin as TypedFactProvenance,
          role: evRow.role as TypedFactEvidenceRow['role'],
          quote: String(evRow.quote),
          start: Number(evRow.start),
          end: Number(evRow.end),
          attestation: 'inherited',
          created_at: Number(evRow.created_at),
        });
      }
      for (const evRow of pendingEvRows) {
        pushEvidenceRow({
          ...evRow,
          fact_id: newId,
          attestation: 'inherited',
        });
      }
      attachRecordMetadataEvidence(usedTurns);
      invalidateRecordSummaryIfPresent();

      return {
        action: 'dedup_near_refined',
        ops: attachGroup(ops, groupId),
        recordPath: record.path,
        factId: newId,
        supersededFactId: existing.id,
        ...(scan.verdict === 'redact' ? { redacted: true, message: scan.message } : {}),
      };
    }

    // Case 2a: equivalent wording -> merge evidence onto existing fact.
    // A strictly weaker incoming fact (missing substantive tokens present on `existing`)
    // routes its evidence to a matching superseded ancestor if one exists, or materializes
    // as a superseded predecessor so erasing `existing` restores the weaker statement cleanly.
    let evidenceTargetId = existing.id;
    const existingToks = parseTokens(existing.tokens_json);
    const incomingTokSet = new Set(incomingTokens);
    const isStrictlyWeaker = existingToks.some(t => !incomingTokSet.has(t));
    let materializedPredecessor: TypedFactRow | undefined;

    if (isStrictlyWeaker) {
      const queue: string[] = [existing.id];
      const visitedAnc = new Set<string>([existing.id]);
      let bestAncestor: { row: TypedFactRow; exact: boolean; score: number } | undefined;
      while (queue.length > 0) {
        const curId = queue.shift()!;
        const dbPreds = store.db
          .prepare('SELECT * FROM memory_facts WHERE superseded_by=?')
          .all(curId) as TypedFactRow[];
        const predMap = new Map<string, TypedFactRow>();
        for (const p of dbPreds) predMap.set(p.id, batchState?.facts.get(p.id) ?? p);
        if (batchState?.facts) {
          for (const f of batchState.facts.values()) {
            if (f.superseded_by === curId) predMap.set(f.id, f);
          }
        }
        for (const p of predMap.values()) {
          if (visitedAnc.has(p.id)) continue;
          visitedAnc.add(p.id);
          queue.push(p.id);
          if (p.status !== 'superseded') continue;
          const pToks = parseTokens(p.tokens_json);
          const pCmp = compareFactsForDedup(
            { fact: p.fact, normalizedFact: p.normalized_fact, tokens: pToks },
            { fact: effectiveFact, normalizedFact: incomingNormalized, tokens: incomingTokens },
          );
          if (pCmp.kind === 'exact') {
            bestAncestor = { row: p, exact: true, score: 2 };
            break;
          }
          if (pCmp.kind === 'near_merged' && pToks.every(t => incomingTokSet.has(t))) {
            if (!bestAncestor || (!bestAncestor.exact && pCmp.score > bestAncestor.score)) {
              bestAncestor = { row: p, exact: false, score: pCmp.score };
            }
          }
        }
        if (bestAncestor?.exact) break;
      }
      if (bestAncestor) {
        evidenceTargetId = bestAncestor.row.id;
      } else {
        const weakId = randomUUID();
        materializedPredecessor = {
          id: weakId,
          record_path: record.path,
          type,
          fact: effectiveFact,
          normalized_fact: incomingNormalized,
          tokens_json: JSON.stringify(incomingTokens),
          fact_date: factDate,
          valid_from: context.validFrom ?? context.now,
          valid_until: context.now,
          status: 'superseded',
          superseded_by: existing.id,
          provenance_origin: provenance,
          source: incomingSource,
          confidence: incomingConfidence,
          scope: scope ?? existing.scope,
          created_at: context.now,
          updated_at: context.now,
          forgotten_at: null,
          forget_reason: null,
        };
        evidenceTargetId = weakId;
      }
    }

    const updatedExisting: TypedFactRow = {
      ...existing,
      confidence: Math.max(existing.confidence, incomingConfidence),
      updated_at: context.now,
    };
    ops.push(memoryOp('memory_facts', updatedExisting as unknown as MindValue, existing as unknown as MindValue));
    batchState?.facts.set(updatedExisting.id, updatedExisting);
    if (materializedPredecessor) {
      ops.push(memoryOp('memory_facts', materializedPredecessor as unknown as MindValue));
      batchState?.facts.set(materializedPredecessor.id, materializedPredecessor);
    }
    const usedTurns = attachEvidenceOps(evidenceTargetId);
    attachRecordMetadataEvidence(usedTurns);
    return {
      action: 'dedup_near_merged',
      ops: attachGroup(ops, groupId),
      recordPath: record.path,
      factId: existing.id,
      ...(scan.verdict === 'redact' ? { redacted: true, message: scan.message } : {}),
    };
  }

  // Distinct fact (or non-destructive coexistence on value/polarity difference)
  const factId = randomUUID();
  const newFact: TypedFactRow = {
    id: factId,
    record_path: record.path,
    type,
    fact: effectiveFact,
    normalized_fact: incomingNormalized,
    tokens_json: JSON.stringify(incomingTokens),
    fact_date: factDate,
    valid_from: context.validFrom ?? context.now,
    valid_until: null,
    status: 'active',
    superseded_by: null,
    provenance_origin: provenance,
    source: incomingSource,
    confidence: incomingConfidence,
    scope,
    created_at: context.now,
    updated_at: context.now,
    forgotten_at: null,
    forget_reason: null,
  };
  ops.push(memoryOp('memory_facts', newFact as unknown as MindValue));
  batchState?.facts.set(newFact.id, newFact);
  const usedTurns = attachEvidenceOps(factId);
  attachRecordMetadataEvidence(usedTurns);
  invalidateRecordSummaryIfPresent();

  return {
    action: 'written',
    ops: attachGroup(ops, groupId),
    recordPath: record.path,
    factId,
    ...(bestConflict
      ? {
          conflictHint: {
            existingFactId: bestConflict.row.id,
            existingFact: bestConflict.row.fact,
            factDate: bestConflict.row.fact_date,
          },
        }
      : {}),
    ...(scan.verdict === 'redact' ? { redacted: true, message: scan.message } : {}),
  };
}

export { collapseAndOrderTypedOps, planTypedForget, resolveOrCreateRecord } from './typed-ops.js';
