import type { MemoryRecord, MemoryScope, MemoryWritePort } from '@wivyn/contracts';

type Client = Pick<MemoryWritePort, 'get' | 'create' | 'update' | 'remove'>;
type Create = Parameters<MemoryWritePort['create']>[0];
type Update = Parameters<MemoryWritePort['update']>[0];
type Remove = Parameters<MemoryWritePort['remove']>[0];

export type MemoryWrite =
  | { kind: 'create'; input: Create }
  | { kind: 'update'; input: Update }
  | { kind: 'remove'; input: Remove };

/** What the Engine holds after a write: the saved record, nothing, or another version than the one edited. */
export type WriteOutcome =
  | { status: 'saved'; record: MemoryRecord }
  | { status: 'removed' }
  | { status: 'conflict'; current: MemoryRecord | null };

// Definite refusals: the Engine answered and changed nothing. Anything else may have landed.
const refusals = new Set(['invalid_request', 'unknown_conversation', 'conflict', 'not_found', 'capacity']);
const codeOf = (error: unknown) => (error instanceof Error ? error.message : '');

const sameScope = (a: MemoryScope, b: MemoryScope) =>
  a.kind === b.kind && (a.kind === 'global' || (b.kind === 'project' && a.projectKey === b.projectKey));
const applied = (record: MemoryRecord, { patch }: Update) => record.authority === 'user'
  && (patch.text === undefined || record.text === patch.text)
  && (patch.category === undefined || record.category === patch.category)
  && (patch.scope === undefined || sameScope(record.scope, patch.scope));

const keyOf = (write: MemoryWrite) => write.kind === 'create' ? `create/${write.input.id}` : `${write.kind}/${write.input.id}/${write.input.expectedRevision}`;

/**
 * Create, edit and forget. A write whose reply is lost is never sent blind a second time:
 * - create resends the same id and payload, which the Engine accepts once and replays after;
 * - edit and forget carry the revision they were made on, so the retry first reads the record and
 *   only resends while it still holds that revision. A record that already shows the change counts
 *   as done; any other version is a conflict for the owner to look at.
 */
export function createMemoryWrites(client: () => Client) {
  const lost = new Set<string>();

  const send = async (write: MemoryWrite): Promise<WriteOutcome> => {
    try {
      if (write.kind === 'create') return { status: 'saved', record: await client().create(write.input) };
      if (write.kind === 'update') return { status: 'saved', record: await client().update(write.input) };
      await client().remove(write.input);
      return { status: 'removed' };
    } catch (error) {
      const code = codeOf(error);
      if (code === 'conflict' || code === 'not_found') return { status: 'conflict', current: await client().get(write.input.id) };
      throw error;
    }
  };

  const settle = async (write: MemoryWrite): Promise<WriteOutcome> => {
    if (write.kind === 'create') return send(write);
    const current = await client().get(write.input.id);
    if (write.kind === 'remove') {
      if (!current) return { status: 'removed' };
    } else if (current && applied(current, write.input) && current.revision > write.input.expectedRevision) {
      return { status: 'saved', record: current };
    }
    return current?.revision === write.input.expectedRevision ? send(write) : { status: 'conflict', current };
  };

  return async (write: MemoryWrite): Promise<WriteOutcome> => {
    const key = keyOf(write);
    try {
      const outcome = await (lost.has(key) ? settle(write) : send(write));
      lost.delete(key);
      return outcome;
    } catch (error) {
      if (!refusals.has(codeOf(error))) lost.add(key);
      throw error;
    }
  };
}
