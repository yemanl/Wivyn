import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Context } from '@earendil-works/chord';
import { defineDoc } from '@earendil-works/pi-durable';
import type { Harness } from '@earendil-works/pi-durable';
import {
  MemoryCreateSchema, MemoryIdSchema, MemoryListSchema, MemoryRecordSchema,
  MemoryRemoveSchema, MemorySearchSchema, MemoryStoreError, MemoryUpdateSchema,
} from './domain.js';
import type { MemoryListInput, MemoryRecord, MemoryScope, MemoryWritePort } from './domain.js';

const StateSchema = z.strictObject({
  everWritten: z.boolean(),
  entries: z.array(z.strictObject({ record: MemoryRecordSchema, original: MemoryCreateSchema })).max(256),
}).superRefine((state, ctx) => {
  if ((!state.everWritten && state.entries.length > 0) || new Set(state.entries.map(entry => entry.record.id)).size !== state.entries.length) {
    ctx.addIssue({ code: 'custom', message: 'Invalid memory identities or privacy marker' });
  }
  for (const { record, original } of state.entries) {
    if (record.id !== original.id || !same(record.source, original.source) ||
        (record.revision === 1 && !same(payload(record), original))) {
      ctx.addIssue({ code: 'custom', message: 'Invalid original provenance' });
    }
  }
});
type State = z.infer<typeof StateSchema>;
export const MemoryStoreDoc = defineDoc<State>({
  kind: 'wivyn.memory.store', version: 1, scope: 'session',
  initial: () => ({ everWritten: false, entries: [] }),
});
function same(a: unknown, b: unknown): boolean { return isDeepStrictEqual(a, b); }
function payload({ id, category, scope, text, source }: MemoryRecord) { return { id, category, scope, text, source }; }
function validate(state: State): State {
  const parsed = StateSchema.safeParse(state);
  // Stored values must already be normalized; never silently repair present data.
  if (!parsed.success || !same(parsed.data, state)) throw new MemoryStoreError('corrupt_store');
  return state;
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
        const record = { ...original, createdAt: now, updatedAt: now, revision: 1 };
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
        const next = { ...entry.record,
          text: change.patch.text ?? entry.record.text,
          category: change.patch.category ?? entry.record.category,
          scope: change.patch.scope ?? entry.record.scope,
        };
        if (!same(payload(next), payload(entry.record))) {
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
        state.entries.splice(index, 1);
        return { deleted: true };
      }, context);
    },
  };
}
