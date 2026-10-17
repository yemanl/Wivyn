import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TaskResult } from '@wivyn/contracts';
import { createResultLookup, matchesResultTarget } from './result-lookup.js';
import type { ResultLookupState } from './result-lookup.js';
const result = (resultId: string): TaskResult => ({ resultId, taskId: 'task', conversationId: 'chat', requestId: 'request', answer: `Report ${resultId}`, committedAt: null, sources: [], sourcesKnown: false, routineId: null, occurrenceId: null });
function deferred() {
  let resolve!: (value: TaskResult) => void, reject!: (reason: Error) => void;
  const promise = new Promise<TaskResult>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
test('new destination clears loaded content synchronously; late success/failure and unmounted reads cannot install a result', async () => {
  const reads = new Map(['A', 'B', 'C', 'D'].map(id => [id, deferred()]));
  const states: ResultLookupState[] = [];
  const reader = createResultLookup(id => reads.get(id)!.promise, value => states.push(value));
  const a = reader.load({ resultId: 'A' }); reads.get('A')!.resolve(result('A')); await a;
  assert.equal(states.at(-1)?.result?.resultId, 'A');
  const b = reader.load({ resultId: 'B' });
  assert.deepEqual(states.at(-1), { status: 'loading', result: null });
  const c = reader.load({ resultId: 'C' }); reads.get('C')!.resolve(result('C')); await c;
  reads.get('B')!.resolve(result('B')); await b;
  assert.equal(states.at(-1)?.result?.resultId, 'C');
  const d = reader.load({ resultId: 'D' }); reader.invalidate();
  const count = states.length; reads.get('D')!.reject(new Error('PRIVATE_RUNTIME')); await d;
  assert.equal(states.length, count); assert.deepEqual(states.at(-1), { status: 'idle', result: null });
});
test('failed new lookups and every mismatched public binding remain unavailable, never an empty report', async () => {
  const states: ResultLookupState[] = [];
  assert.equal(matchesResultTarget(result('A'), { resultId: 'A', taskId: null }), false);
  for (const patch of [{ resultId: 'other' }, { taskId: 'other' }, { conversationId: 'other' }]) {
    const value = { ...result('A'), ...patch };
    const target = { resultId: 'A', taskId: 'task', conversationId: 'chat' };
    assert.equal(matchesResultTarget(value, target), false);
    await createResultLookup(async () => value, state => states.push(state)).load(target);
    assert.deepEqual(states.at(-1), { status: 'unavailable', result: null });
  }
  const reader = createResultLookup(async () => { throw new Error('PRIVATE_RUNTIME'); }, state => states.push(state));
  await reader.load({ resultId: 'A' });
  assert.deepEqual(states.at(-1), { status: 'unavailable', result: null });
  assert.equal(JSON.stringify(states).includes('PRIVATE_RUNTIME'), false);
});
test('a superseded failed lookup cannot erase the current successful report', async () => {
  const old = deferred(); const states: ResultLookupState[] = [];
  const reader = createResultLookup(id => id === 'old' ? old.promise : Promise.resolve(result(id)), value => states.push(value));
  const pending = reader.load({ resultId: 'old' }); await reader.load({ resultId: 'new' });
  old.reject(new Error('unavailable')); await pending;
  assert.equal(states.at(-1)?.result?.resultId, 'new');
});
