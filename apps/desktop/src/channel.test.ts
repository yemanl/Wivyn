import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { desktop, implement, VineError, WIRE_LIMITS, type Reply, type VineEvent, type WorkerRequest } from '@wivyn/accord';
import { createChannel } from './channel.js';

function harness({ timeoutMs = 1_000 } = {}) {
  const posted: WorkerRequest[] = [];
  const events: VineEvent[] = [];
  let running = true;
  const local = implement(desktop, {
    chooseDirectory: async () => '/work/project',
    openLink: async ({ target }) => { if (target === 'javascript:alert(1)') throw new VineError('invalid_link'); return null; },
  });
  const channel = createChannel({ worker: () => running ? { postMessage: request => { posted.push(request); } } : undefined, local: [local], onEvent: event => { events.push(event); }, timeoutMs, closeTimeoutMs: timeoutMs });
  return { channel, posted, events, stop: () => { running = false; } };
}
const code = (reply: Reply) => reply.ok ? 'ok' : reply.code;

test('Main checks only the envelope: arity, names and bytes', async () => {
  const { channel, posted } = harness();
  for (const args of [[], ['conversations', 'list'], ['conversations', 'list', {}, 'extra'], ['Conversations', 'list', {}], ['../x', 'list', {}], ['conversations', 'sub-mit', {}], ['conversations', '__proto__', {}], [1, 'list', {}]]) {
    assert.equal(code(await channel.call(args)), 'invalid_call', JSON.stringify(args));
  }
  assert.equal(code(await channel.call(['conversations', 'submit', { message: 'x'.repeat(WIRE_LIMITS.callBytes) }])), 'call_too_large');
  assert.equal(posted.length, 0, 'nothing malformed reaches Heartwood');
  // A feature payload Main has never heard of passes: its schema is Heartwood's to check.
  const pending = channel.call(['memory', 'search', { anything: true }]);
  await pause(1);
  assert.deepEqual(posted.map(request => request.kind === 'call' && [request.call.vine, request.call.method, request.call.input]), [['memory', 'search', { anything: true }]]);
  const sent = posted[0]!;
  assert.ok(sent.kind === 'call');
  channel.receive({ kind: 'reply', reply: { id: sent.call.id, ok: true, value: [1] } });
  assert.deepEqual(await pending, { id: sent.call.id, ok: true, value: [1] });
});

test('the desktop Vine answers in Main with codes and never reaches Heartwood', async () => {
  const { channel, posted } = harness();
  const chosen = await channel.call(['desktop', 'chooseDirectory', {}]);
  assert.ok(chosen.ok && chosen.value === '/work/project');
  assert.equal(code(await channel.call(['desktop', 'openLink', { target: 'a.ts', cwd: 'relative' }])), 'invalid_input');
  assert.equal(code(await channel.call(['desktop', 'openLink', { target: 'javascript:alert(1)', cwd: null }])), 'invalid_link');
  assert.equal(code(await channel.call(['desktop', 'missing', {}])), 'unknown_method');
  assert.equal(posted.length, 0);
});

test('a malformed worker message fails every waiting call; replies and events are routed by shape', async () => {
  const { channel, posted, events } = harness();
  const first = channel.call(['models', 'readiness', {}]);
  const second = channel.call(['models', 'readiness', {}]);
  await pause(1);
  channel.receive({ kind: 'event', event: { vine: 'conversations', event: 'changed', payload: { conversationId: 'x' } } });
  assert.equal(events.length, 1);
  channel.receive({ kind: 'reply', reply: { id: (posted[0] as Extract<WorkerRequest, { kind: 'call' }>).call.id, ok: false, code: 'Private message' } });
  assert.deepEqual([code(await first), code(await second)], ['runtime_unavailable', 'runtime_unavailable']);
});

test('calls time out, are bounded in flight, and are refused once Heartwood is gone or closing', async () => {
  const { channel, posted, stop } = harness({ timeoutMs: 20 });
  assert.equal(code(await channel.call(['models', 'readiness', {}])), 'runtime_unavailable', 'no reply in time');
  const flood = Array.from({ length: WIRE_LIMITS.inFlight + 1 }, () => channel.call(['models', 'readiness', {}]));
  assert.equal(code(await flood.at(-1)!), 'runtime_unavailable');
  await Promise.all(flood);
  const closing = channel.close();
  const close = posted.at(-1)!;
  assert.equal(close.kind, 'close');
  assert.equal(code(await channel.call(['models', 'readiness', {}])), 'runtime_unavailable');
  channel.receive({ kind: 'closed', id: (close as Extract<WorkerRequest, { kind: 'close' }>).id });
  assert.equal(await closing, true);
  stop();
  assert.equal(await channel.close(), false);
});
