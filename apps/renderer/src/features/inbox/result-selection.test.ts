import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InboxItem, TaskResult } from '@wivyn/contracts';
import { createInboxSelection } from './result-selection.js';
import type { ResultLookupState } from '../tasks/result-lookup.js';
const item = (id: string): InboxItem => ({ itemId: id, eventId: id, conversationId: 'chat', taskId: 'task', routineId: null, target: { kind: 'result', resultId: id }, createdAt: '2026-10-17T00:00:00.000Z', read: false, hidden: false });
const report = (id: string): TaskResult => ({ resultId: id, conversationId: 'chat', taskId: 'task', requestId: 'request', routineId: null, occurrenceId: null, answer: id, sources: [], sourcesKnown: false, committedAt: null });
test('delayed saved-item lookup cannot retarget result reads or restore obsolete selected content', async () => {
  let resolve!: (value: InboxItem) => void;
  const old = new Promise<InboxItem>(yes => { resolve = yes; });
  const selected: (InboxItem | null)[] = [], states: ResultLookupState[] = [], reads: string[] = [];
  const selection = createInboxSelection({ inboxItem: async ({ itemId }) => itemId === 'old' ? old : item(itemId), result: async ({ resultId }) => { reads.push(resultId); return report(resultId); } }, value => selected.push(value), value => states.push(value));
  const pending = selection.select('old');
  await selection.select('new'); resolve(item('old')); assert.equal(await pending, null);
  assert.deepEqual(reads, ['new']); assert.equal(selected.at(-1)?.itemId, 'new');
  assert.equal(states.at(-1)?.result?.resultId, 'new');
});
test('new Inbox destination clears the old answer before the saved item arrives; mismatched results fail closed', async () => {
  let resolve!: (value: InboxItem) => void;
  const pendingItem = new Promise<InboxItem>(yes => { resolve = yes; });
  const selected: (InboxItem | null)[] = [], states: ResultLookupState[] = [];
  const selection = createInboxSelection({ inboxItem: async ({ itemId }) => itemId === 'B' ? pendingItem : item(itemId), result: async ({ resultId }) => ({ ...report(resultId), taskId: resultId === 'B' ? 'wrong-task' : 'task' }) }, value => selected.push(value), value => states.push(value));
  await selection.select('A'); assert.equal(states.at(-1)?.result?.resultId, 'A');
  const b = selection.select('B'); assert.equal(selected.at(-1), null); assert.deepEqual(states.at(-1), { status: 'loading', result: null });
  resolve(item('B')); await b; assert.deepEqual(states.at(-1), { status: 'unavailable', result: null });
});
test('unmount and failed saved-item reads preserve safe unavailable state without leaking errors or stale answers', async () => {
  let reject!: (value: Error) => void;
  const pending = new Promise<InboxItem>((_, no) => { reject = no; });
  const states: ResultLookupState[] = [];
  const selection = createInboxSelection({ inboxItem: () => pending, result: async () => report('never') }, () => {}, value => states.push(value));
  const read = selection.select('A'); selection.invalidate(); reject(new Error('PRIVATE_RUNTIME'));
  assert.equal(await read, null); assert.deepEqual(states.at(-1), { status: 'idle', result: null });
  const broken = createInboxSelection({ inboxItem: async () => { throw new Error('PRIVATE_RUNTIME'); }, result: async () => report('never') }, () => {}, value => states.push(value));
  await assert.rejects(broken.select('A'), /^Error: unavailable$/);
  assert.deepEqual(states.at(-1), { status: 'unavailable', result: null });
});
