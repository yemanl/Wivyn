import { localDay } from '../runtime/local-day.js';
import type { MindValue, Op } from '../runtime/mind.js';
import { memoryOp } from '../modules/memory/store.js';
import { extractCanonicalTokens, normalizeFact } from '../modules/memory/typed-normalize.js';
import type { TypedMemoryType } from '../modules/memory/typed.js';

export function typedRecordRow(
  path: string,
  values: Partial<{
    type: TypedMemoryType;
    slug: string;
    name: string;
    entity_kind: 'person' | 'place' | 'organization' | null;
    aliases: string;
    goal: string | null;
    lifecycle_status: 'active' | 'paused' | 'completed' | 'archived';
    summary: string | null;
    created_at: number;
    updated_at: number;
  }> = {},
): Record<string, MindValue> {
  const type: TypedMemoryType =
    values.type ??
    (path.startsWith('world/')
      ? 'world'
      : path.startsWith('user_profile/')
        ? 'user_profile'
        : path.startsWith('behavior/')
          ? 'behavior'
          : 'workstream');
  const slug = values.slug ?? (path.split('/').at(-1) || 'default');
  const entity_kind =
    values.entity_kind !== undefined
      ? values.entity_kind
      : type === 'world'
        ? (path.split('/')[1] as 'person' | 'place' | 'organization') || 'person'
        : null;
  const now = values.created_at ?? 1000;
  return {
    path,
    type,
    slug,
    name: values.name ?? slug,
    entity_kind,
    aliases: values.aliases ?? '[]',
    goal: values.goal ?? null,
    lifecycle_status: values.lifecycle_status ?? 'active',
    summary: values.summary ?? null,
    created_at: now,
    updated_at: values.updated_at ?? now,
  };
}

export function typedFactRow(
  id: string,
  values: Partial<{
    record_path: string;
    type: TypedMemoryType;
    fact: string;
    fact_date: string;
    valid_from: number;
    valid_until: number | null;
    status: 'active' | 'superseded' | 'forgotten' | 'archived';
    superseded_by: string | null;
    provenance_origin: 'owner' | 'backgroundTask' | 'routine' | 'pulse' | 'internalFeedback' | 'sleep';
    source: 'told' | 'observed' | 'inferred' | 'reflected';
    confidence: number;
    scope: string | null;
    created_at: number;
    updated_at: number;
    forgotten_at: number | null;
    forget_reason: string | null;
  }> = {},
): Record<string, MindValue> {
  const type: TypedMemoryType = values.type ?? 'workstream';
  const record_path =
    values.record_path ??
    (type === 'user_profile'
      ? 'user_profile/owner'
      : type === 'behavior'
        ? 'behavior/rules'
        : type === 'world'
          ? 'world/person/synthetic'
          : `workstream/${id}`);
  const fact = values.fact ?? `Synthetic fact ${id}.`;
  const created_at = values.created_at ?? 1000;
  const valid_from = values.valid_from ?? created_at;
  return {
    id,
    record_path,
    type,
    fact,
    normalized_fact: normalizeFact(fact),
    tokens_json: JSON.stringify(extractCanonicalTokens(fact)),
    fact_date: values.fact_date ?? localDay(valid_from).date,
    valid_from,
    valid_until: values.valid_until ?? null,
    status: values.status ?? 'active',
    superseded_by: values.superseded_by ?? null,
    provenance_origin: values.provenance_origin ?? 'owner',
    source: values.source ?? 'told',
    confidence: values.confidence ?? 0.9,
    scope: values.scope ?? null,
    created_at,
    updated_at: values.updated_at ?? created_at,
    forgotten_at: values.forgotten_at ?? null,
    forget_reason: values.forget_reason ?? null,
  };
}

export function typedFactOps(
  id: string,
  values: Parameters<typeof typedFactRow>[1] & {
    recordName?: string;
    entity_kind?: 'person' | 'place' | 'organization' | null;
    includeRecord?: boolean;
    evidence?: {
      conversationId: string;
      requestId: string;
      role?: 'owner' | 'wivyn' | 'system';
      quote?: string;
      start?: number;
      end?: number;
    };
  } = {},
): Op[] {
  const fact = typedFactRow(id, values);
  const recordPath = String(fact.record_path);
  const ops: Op[] = [];
  if (values.includeRecord !== false) {
    ops.push(
      memoryOp(
        'memory_records',
        typedRecordRow(recordPath, {
          type: fact.type as TypedMemoryType,
          name: values.recordName ?? recordPath.split('/').at(-1) ?? id,
          ...(values.entity_kind !== undefined ? { entity_kind: values.entity_kind } : {}),
          created_at: Number(fact.created_at),
          updated_at: Number(fact.updated_at),
        }),
      ),
    );
  }
  ops.push(memoryOp('memory_facts', fact));
  const ev = values.evidence ?? {
    conversationId: 'synthetic',
    requestId: `sys:${id}`,
    role: fact.provenance_origin === 'owner' ? 'owner' : 'wivyn',
  };
  const q = ev.quote ?? String(fact.fact);
  ops.push(
    memoryOp('memory_fact_evidence', {
      fact_id: id,
      conversation_id: ev.conversationId,
      request_id: ev.requestId,
      provenance_origin: String(fact.provenance_origin),
      role: ev.role ?? 'owner',
      quote: q,
      start: ev.start ?? 0,
      end: ev.end ?? q.length,
      attestation: 'direct',
      created_at: Number(fact.created_at),
    }),
  );
  return ops;
}
