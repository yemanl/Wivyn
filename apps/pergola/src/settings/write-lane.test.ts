import assert from 'node:assert/strict';
import test from 'node:test';
import { createWriteLane } from './write-lane';

const setup = () => {
  const calls: string[] = [];
  const lane = createWriteLane(() => calls.push('reread'), new Set(['identity_changed']));
  return { lane, calls };
};

test('a lost reply is never resent; the lane re-reads instead', async () => {
  const { lane, calls } = setup();
  const outcome = await lane.run(async () => { calls.push('connect'); throw new Error('runtime_unavailable'); });
  assert.equal(outcome.status, 'lost');
  assert.deepEqual(calls, ['connect', 'reread']);
});

test('an Engine refusal names its code and refreshes the state it was judged against', async () => {
  const { lane, calls } = setup();
  const outcome = await lane.run(async () => { throw new Error('identity_changed'); });
  assert.deepEqual(outcome, { status: 'refused', code: 'identity_changed' });
  assert.deepEqual(calls, ['reread']);
});

test('a second change while one is in flight is not sent', async () => {
  const { lane, calls } = setup();
  let finish!: (value: string) => void;
  const first = lane.run(() => new Promise<string>(resolve => { calls.push('first'); finish = resolve; }));
  const second = await lane.run(async () => { calls.push('second'); return 'x'; });
  assert.equal(second.status, 'busy');
  finish('done');
  assert.deepEqual(await first, { status: 'saved', value: 'done' });
  assert.deepEqual(calls, ['first']);
});
