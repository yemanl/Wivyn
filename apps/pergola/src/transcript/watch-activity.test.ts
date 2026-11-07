import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { ActivityEventSchema, type ActivityEvent } from '@wivyn/accord';
import type { Vines } from '@/lib/bridge';
import { watchActivity } from './watch-activity';
import type { ActivityState } from './activity-state';

const conversationId = '00000000-0000-4000-8000-000000000001';
const streamId = '00000000-0000-4000-8000-000000000002';
const generation = '00000000-0000-4000-8000-000000000003';
type Port = Pick<Vines['activity'], 'attach' | 'poll' | 'detach'>;
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}
const event = (seq = 1) => ActivityEventSchema.parse({ schemaVersion: 1, conversationId, streamId, seq, snapshotGeneration: generation, kind: seq === 1 ? 'snapshot' : 'update', projection: { status: 'running', provisional: { text: '临时内容', truncated: false }, tools: [], requests: [], windowed: false } });

test('an attachment resolving after navigation is immediately detached and never polled or published', async () => {
  const attached = deferred<{ streamId: string }>();
  const detached: string[] = [];
  const published: ActivityState[] = [];
  let polls = 0;
  const port: Port = { attach: () => attached.promise, poll: async () => { polls++; return []; }, detach: async ({ streamId: id }) => { detached.push(id); return null; } };
  const stop = watchActivity(port, conversationId, state => published.push(state));
  stop();
  attached.resolve({ streamId });
  await setImmediate();
  assert.deepEqual(detached, [streamId]);
  assert.equal(polls, 0);
  assert.equal(published.length, 0);
});

test('navigation during a pending poll detaches once and discards the late reply', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reply = deferred<ActivityEvent[]>();
  const detached: string[] = [];
  const published: ActivityState[] = [];
  let polls = 0;
  const port: Port = { attach: async () => ({ streamId }), poll: () => { polls++; return reply.promise; }, detach: async ({ streamId: id }) => { detached.push(id); return null; } };
  const stop = watchActivity(port, conversationId, state => published.push(state));
  await setImmediate();
  stop();
  reply.resolve([event()]);
  await setImmediate();
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.equal(published.length, 1);
  assert.equal(published[0]?.phase, 'connecting');
  assert.equal(polls, 1);
  assert.deepEqual(detached, [streamId]);
});

test('a sequence gap clears provisional content, detaches and reconnects after the bounded retry delay', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const detached: string[] = [];
  const published: ActivityState[] = [];
  let attaches = 0;
  let polls = 0;
  const port: Port = { attach: async () => { attaches++; return { streamId }; }, poll: async () => [event(++polls === 1 ? 1 : 3)], detach: async ({ streamId: id }) => { detached.push(id); return null; } };
  const stop = watchActivity(port, conversationId, state => published.push(state));
  await setImmediate();
  t.mock.timers.tick(250);
  await setImmediate();
  assert.equal(published.at(-1)?.phase, 'stale');
  assert.equal(published.at(-1)?.projection?.provisional, null);
  assert.deepEqual(detached, [streamId]);
  t.mock.timers.tick(999);
  await setImmediate();
  assert.equal(attaches, 1);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(attaches, 2);
  stop();
});
