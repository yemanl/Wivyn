import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Context } from '@earendil-works/chord';
import { defineDoc } from '@earendil-works/pi-durable';
import type { Harness, Tx } from '@earendil-works/pi-durable';
import {
  AutoMemoryIdentitySchema, AutoMemorySourceSchema, MemoryAuthoritySchema, MemoryCreateSchema, MemoryIdSchema, MemoryListSchema, MemoryRecordSchema,
  MemoryRemoveSchema, MemorySearchSchema, MemoryStoreError, MemoryUpdateSchema,
} from './domain.js';
import type { MemoryListInput, MemoryRecord, MemoryScope, MemoryWritePort } from './domain.js';

import { MAX_SUPPRESSIONS, isMemorySuppressed, memoryFingerprint, memoryIdentityKey, memoryPolicyInTx, suppressMemory } from './policy.js';

const AutoOriginalSchema = MemoryCreateSchema.extend({ source: AutoMemorySourceSchema, identity: AutoMemoryIdentitySchema });
const PersistedRecordSchema = MemoryRecordSchema.safeExtend({ authority: MemoryAuthoritySchema });
const LegacyRecordSchema = MemoryCreateSchema.extend({
  createdAt: z.iso.datetime({ precision: 3 }), updatedAt: z.iso.datetime({ precision: 3 }),
  revision: MemoryRecordSchema.shape.revision,
}).refine(value => value.updatedAt >= value.createdAt);
const LegacyStateSchema = z.strictObject({
  everWritten: z.boolean(), entries: z.array(z.strictObject({ record: LegacyRecordSchema, original: MemoryCreateSchema })).max(256),
});
const StateSchema = z.strictObject({
  everWritten: z.boolean(),
  entries: z.array(z.strictObject({ record: PersistedRecordSchema, original: z.union([MemoryCreateSchema, AutoOriginalSchema]) })).max(256),
}).superRefine((state, ctx) => {
  const identities = state.entries.map(entry => memoryIdentityKey(entry.record)).filter(key => key !== undefined);
  if ((!state.everWritten && state.entries.length > 0) || new Set(state.entries.map(entry => entry.record.id)).size !== state.entries.length ||
      new Set(identities).size !== identities.length) {
    ctx.addIssue({ code: 'custom', message: 'Invalid memory identities or privacy marker' });
  }
  for (const { record, original } of state.entries) {
    if (record.id !== original.id || !same(record.source, original.source) ||
        (record.revision === 1 && (!same(payload(record), payload(original)) ||
          (original.source.kind === 'auto' && record.authority !== 'automatic'))) ||
        (original.source.kind === 'auto' && !same(record.identity, 'identity' in original ? original.identity : undefined)) ||
        (record.revision === 1 && record.latestAutoEvidence !== undefined) ||
        (record.authority === 'automatic' && record.revision > 1 && record.latestAutoEvidence === undefined) ||
        (record.source.kind === 'manual' && (record.authority !== 'user' || record.identity !== undefined || record.latestAutoEvidence !== undefined))) {
      ctx.addIssue({ code: 'custom', message: 'Invalid original provenance' });
    }
  }
});
// Native documents contain JSON values; optional properties are absent, never undefined.
type Canonical<T> = T extends (infer U)[] ? Canonical<U>[] : T extends object ? { [K in keyof T]: Canonical<Exclude<T[K], undefined>> } : T;
type State = Canonical<z.infer<typeof StateSchema>>;
export const MemoryStoreDoc = defineDoc<State>({
  kind: 'wivyn.memory.store', version: 2, scope: 'session',
  initial: () => ({ everWritten: false, entries: [] }),
  migrate(value, fromVersion) {
    if (fromVersion !== 1) throw new MemoryStoreError('corrupt_store');
    const legacy = LegacyStateSchema.safeParse(value);
    if (!legacy.success || !same(legacy.data, value)) throw new MemoryStoreError('corrupt_store');
    return validate({ ...legacy.data, entries: legacy.data.entries.map(entry => ({
      original: entry.original, record: { ...entry.record, authority: 'user' as const },
    })) });
  },
});
function same(a: unknown, b: unknown): boolean { return isDeepStrictEqual(a, b); }
function payload({ id, category, scope, text, source }: Pick<MemoryRecord, 'id' | 'category' | 'scope' | 'text' | 'source'>) { return { id, category, scope, text, source }; }
function validate(state: unknown): State {
  const parsed = StateSchema.safeParse(state);
  // Stored values must already be normalized; never silently repair present data.
  if (!parsed.success || !same(parsed.data, state)) throw new MemoryStoreError('corrupt_store');
  return state as State;
}
function sameScope(a: MemoryScope, b: MemoryScope): boolean {
  return a.kind === b.kind && (a.kind === 'global' || (b.kind === 'project' && a.projectKey === b.projectKey));
}
function matches(record: MemoryRecord, input: MemoryListInput): boolean {
  return (input.category === undefined || record.category === input.category) &&
    (input.scope === undefined || sameScope(record.scope, input.scope));
}
const lexical = (value: string) => value.normalize('NFKC').toLowerCase();
const compareId = (a: MemoryRecord, b: MemoryRecord) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** Engine-only adapter over the existing Harness; it never opens storage or installs tools. */
export function createMemoryStore(harness: Harness, context: Context = BACKGROUND_CONTEXT): MemoryWritePort & { hasEverStored(): Promise<boolean> } {
  const read = async () => {
    const state = await harness.snapshot(MemoryStoreDoc, context);
    return state === undefined ? { everWritten: false, entries: [] } : validate(state);
  };
  return {
    async hasEverStored() { return (await read()).everWritten; },
    async list(input = {}) {
      const filter = MemoryListSchema.parse(input);
      return structuredClone((await read()).entries.map(entry => entry.record).filter(record => matches(record, filter)).sort(compareId));
    },
    async get(id) {
      const key = MemoryIdSchema.parse(id);
      return structuredClone((await read()).entries.find(entry => entry.record.id === key)?.record ?? null);
    },
    async search(input) {
      const filter = MemorySearchSchema.parse(input);
      const query = lexical(filter.query);
      const tokens = query.split(/\s+/u);
      const hits = (await read()).entries.map(entry => {
        const text = lexical(entry.record.text);
        const score = text.includes(query) ? 2 : tokens.every(token => text.includes(token)) ? 1 : 0;
        return { record: entry.record, score };
      }).filter(hit => hit.score > 0 && matches(hit.record, filter));
      hits.sort((a, b) => b.score - a.score || compareId(a.record, b.record));
      return structuredClone(hits.slice(0, filter.limit ?? 10).map(hit => hit.record));
    },
    async create(input) {
      const original = MemoryCreateSchema.parse(input);
      return harness.commit(async tx => {
        const state = validate(await tx.doc(MemoryStoreDoc));
        const existing = state.entries.find(entry => entry.record.id === original.id);
        if (existing) {
          if (!same(existing.original, original)) throw new MemoryStoreError('conflict');
          return MemoryRecordSchema.parse(existing.record);
        }
        if (state.entries.length === 256) throw new MemoryStoreError('capacity');
        const now = new Date().toISOString();
        const record = { ...original, authority: 'user' as const, createdAt: now, updatedAt: now, revision: 1 };
        state.entries.push({ record, original });
        state.everWritten = true;
        return structuredClone(record);
      }, context);
    },
    async update(input) {
      const change = MemoryUpdateSchema.parse(input);
      return harness.commit(async tx => {
        const state = validate(await tx.doc(MemoryStoreDoc));
        const entry = state.entries.find(item => item.record.id === change.id);
        if (!entry) throw new MemoryStoreError('not_found');
        if (entry.record.revision !== change.expectedRevision) throw new MemoryStoreError('conflict');
        const next = { ...entry.record, authority: 'user' as const,
          text: change.patch.text ?? entry.record.text,
          category: change.patch.category ?? entry.record.category,
          scope: change.patch.scope ?? entry.record.scope,
        };
        if (!same(payload(next), payload(entry.record)) || entry.record.authority !== 'user') {
          if (state.entries.some(other => other !== entry && memoryIdentityKey(next) !== undefined && memoryIdentityKey(next) === memoryIdentityKey(other.record))) throw new MemoryStoreError('conflict');
          if (next.revision === Number.MAX_SAFE_INTEGER) throw new MemoryStoreError('conflict');
          next.revision++;
          next.updatedAt = new Date(Math.max(Date.now(), Date.parse(next.updatedAt))).toISOString();
          entry.record = next;
        }
        return MemoryRecordSchema.parse(entry.record);
      }, context);
    },
    async remove(input) {
      const change = MemoryRemoveSchema.parse(input);
      return harness.commit(async tx => {
        const state = validate(await tx.doc(MemoryStoreDoc));
        const index = state.entries.findIndex(entry => entry.record.id === change.id);
        if (index === -1) return { deleted: false };
        if (state.entries[index]!.record.revision !== change.expectedRevision) throw new MemoryStoreError('conflict');
        const policy = await memoryPolicyInTx(tx);
        suppressMemory(policy, state.entries[index]!.record);
        suppressMemory(policy, state.entries[index]!.original);
        state.entries.splice(index, 1);
        return { deleted: true };
      }, context);
    },
  };
}

// Structural mirror of #32; no extractor/consolidator dependency or Desktop write API.
export const AutoMemoryCandidateSchema = MemoryCreateSchema.omit({ id: true, source: true }).extend({
  identity: AutoMemoryIdentitySchema,
  evidenceQuote: z.string().min(1).refine(value => Array.from(value).length <= 4000),
});
export const AutoMemoryEvidenceSchema = AutoMemorySourceSchema.omit({ kind: true }).extend({
  quote: z.string().min(1).refine(value => Array.from(value).length <= 4000),
});
export const AutoMemoryDecisionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), candidate: AutoMemoryCandidateSchema }),
  z.strictObject({ action: z.literal('update'), candidate: AutoMemoryCandidateSchema, targetId: MemoryIdSchema, expectedRevision: MemoryRecordSchema.shape.revision }),
  z.strictObject({ action: z.enum(['noop', 'skip']), candidate: AutoMemoryCandidateSchema, reason: z.string().min(1).max(400) }),
]);
export type AutoMemoryDecision = z.infer<typeof AutoMemoryDecisionSchema>;
export type AutoMemoryEvidence = z.infer<typeof AutoMemoryEvidenceSchema>;
export type AutoMemoryOutcome = { outcome: 'added' | 'updated' | 'noop' | 'skipped' | 'conflict'; reason: string; record?: MemoryRecord };

/**
 * Engine-only native Task commit port. Caller validates terminal user evidence and binds
 * provenance, enters the existing HTTP first-memory gate, and commits its receipt with this call.
 * This module cannot authenticate IDs/hash, schedule learning, or serialize HTTP admissions.
 */
export async function applyAutoDecisionInTx(tx: Tx, input: AutoMemoryDecision, trustedEvidence: AutoMemoryEvidence): Promise<AutoMemoryOutcome> {
  const decision = AutoMemoryDecisionSchema.parse(input);
  const evidence = AutoMemoryEvidenceSchema.parse(trustedEvidence);
  const result = (outcome: AutoMemoryOutcome['outcome'], reason: string, record?: MemoryRecord): AutoMemoryOutcome =>
    record ? { outcome, reason, record: MemoryRecordSchema.parse(record) } : { outcome, reason };
  if (decision.candidate.evidenceQuote !== evidence.quote) return result('skipped', 'evidence_mismatch');
  const policy = await memoryPolicyInTx(tx);
  const state = validate(await tx.doc(MemoryStoreDoc));
  if (!policy.automaticEnabled) return result('skipped', 'disabled');
  if (policy.suppressions.length === MAX_SUPPRESSIONS) return result('skipped', 'suppression_capacity');
  const candidate = decision.candidate;
  if (isMemorySuppressed(policy, candidate)) return result('skipped', 'suppressed');
  if ('reason' in decision) return result(decision.action === 'skip' ? 'skipped' : 'noop', decision.reason);
  const key = memoryIdentityKey(candidate);
  const existing = state.entries.find(entry => memoryIdentityKey(entry.record) === key);
  // Legacy manual rows have no identity; verify normalized content before adding.
  const duplicate = state.entries.find(entry => memoryFingerprint(entry.record) === memoryFingerprint(candidate));
  const source = { kind: 'auto' as const, conversationId: evidence.conversationId, requestId: evidence.requestId, evidenceHash: evidence.evidenceHash };
  if (decision.action === 'add') {
    // A user may move a fact to another scope/category; its original auto identity stays protected.
    const userOwned = state.entries.find(entry => entry.record.authority === 'user' &&
      entry.original.source.kind === 'auto' && memoryIdentityKey(entry.original) === key);
    if (userOwned) return result('skipped', 'user_owned', userOwned.record);
    if (existing || duplicate) {
      const record = (existing ?? duplicate)!.record;
      return result(memoryFingerprint(record) === memoryFingerprint(candidate) ? 'noop' : 'conflict', 'existing_memory', record);
    }
    if (state.entries.length >= 256) return result('skipped', 'capacity');
    const now = new Date().toISOString();
    const original = { id: randomUUID(), category: candidate.category, scope: candidate.scope, text: candidate.text, identity: candidate.identity, source };
    const record = PersistedRecordSchema.parse({ ...original, authority: 'automatic', createdAt: now, updatedAt: now, revision: 1 }) as State['entries'][number]['record'];
    state.entries.push({ record, original });
    state.everWritten = true;
    return result('added', 'created', record);
  }
  const target = state.entries.find(entry => entry.record.id === decision.targetId);
  if (!target || target !== existing) return result('conflict', 'identity_mismatch');
  const record = target.record;
  if (record.authority !== 'automatic') return result('skipped', 'user_owned');
  // A replay of an already applied update is harmless, even with its old revision.
  if (same(record.latestAutoEvidence ?? record.source, source) && record.text === candidate.text) return result('noop', 'replayed', record);
  if (record.revision !== decision.expectedRevision || record.revision === Number.MAX_SAFE_INTEGER) return result('conflict', 'stale_revision');
  if (duplicate && duplicate !== target) return result('conflict', 'duplicate_content');
  if (record.text === candidate.text) return result('noop', 'unchanged', record);
  record.text = candidate.text;
  record.revision++;
  record.updatedAt = new Date(Math.max(Date.now(), Date.parse(record.updatedAt))).toISOString();
  record.latestAutoEvidence = source;
  return result('updated', 'superseded', record);
}
