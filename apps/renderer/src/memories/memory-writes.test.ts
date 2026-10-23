import assert from 'node:assert/strict';
import test from 'node:test';
import type { MemoryRecord, MemoryWritePort } from '@wivyn/contracts';
import { createMemoryWrites } from './memory-writes';

const id = '00000000-0000-4000-8000-000000000001';
const record = (revision: number, text: string, authority: 'user' | 'automatic' = 'user') => ({
  id, text, category: 'preference', scope: { kind: 'global' }, source: { kind: 'manual' }, authority,
  createdAt: '2026-10-23T00:00:00.000Z', updatedAt: '2026-10-23T00:00:00.000Z', revision,
}) as MemoryRecord;

/** A tiny Engine with one record. The next request can be lost before it lands, or its reply after. */
function setup(stored: MemoryRecord | null, lose: 'before' | 'after' | null) {
  const calls: string[] = [];
  let pending = lose;
  const apply = async <T>(change: () => T): Promise<T> => {
    const drop = pending;
    pending = null;
    if (drop === 'before') throw new Error('runtime_unavailable');
    const value = change();
    if (drop === 'after') throw new Error('runtime_unavailable');
    return value;
  };
  const client: Pick<MemoryWritePort, 'get' | 'create' | 'update' | 'remove'> = {
    get: async () => { calls.push('get'); return stored; },
    create: input => { calls.push(`create ${input.id}`); return apply(() => (stored ??= record(1, input.text))); },
    update: input => {
      calls.push(`update @${input.expectedRevision}`);
      return apply(() => {
        if (stored?.revision !== input.expectedRevision) throw new Error('conflict');
        return (stored = record(stored.revision + 1, input.patch.text ?? stored.text));
      });
    },
    remove: input => {
      calls.push(`remove @${input.expectedRevision}`);
      return apply(() => {
        if (stored?.revision !== input.expectedRevision) throw new Error('conflict');
        stored = null;
        return { deleted: true };
      });
    },
  };
  return { write: createMemoryWrites(() => client), calls };
}

const create = { kind: 'create', input: { id, text: '先给结论', category: 'preference', scope: { kind: 'global' }, source: { kind: 'manual' } } } as const;
const edit = (text: string) => ({ kind: 'update', input: { id, expectedRevision: 1, patch: { text } } }) as const;

test('a create retried after a lost reply resends the same id', async () => {
  const { write, calls } = setup(null, 'after');
  await assert.rejects(write(create));
  assert.equal((await write(create)).status, 'saved');
  assert.deepEqual(calls, [`create ${id}`, `create ${id}`]);
});

test('an edit whose lost reply had landed is found by reading, not sent again', async () => {
  const { write, calls } = setup(record(1, '旧'), 'after');
  await assert.rejects(write(edit('新')));
  const outcome = await write(edit('新'));
  assert.equal(outcome.status, 'saved');
  assert.deepEqual(calls, ['update @1', 'get']);
});

test('an edit that never reached the Engine is resent on the same revision', async () => {
  const { write, calls } = setup(record(1, '旧'), 'before');
  await assert.rejects(write(edit('新')));
  assert.equal((await write(edit('新'))).status, 'saved');
  assert.deepEqual(calls, ['update @1', 'get', 'update @1']);
});

test('an edit after Wivyn changed the memory is a conflict that returns the current version', async () => {
  const { write } = setup(record(2, 'Wivyn 改过', 'automatic'), null);
  const outcome = await write(edit('新'));
  assert.equal(outcome.status, 'conflict');
  assert.equal(outcome.status === 'conflict' && outcome.current?.text, 'Wivyn 改过');
});

test('a forget whose lost reply had landed settles as removed without a second request', async () => {
  const { write, calls } = setup(record(1, '旧'), 'after');
  const forget = { kind: 'remove', input: { id, expectedRevision: 1 } } as const;
  await assert.rejects(write(forget));
  assert.equal((await write(forget)).status, 'removed');
  assert.deepEqual(calls, ['remove @1', 'get']);
});
