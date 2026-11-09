import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { ModuleError, WIRE_LIMITS, type Reply, type WorkerMessage } from '@wivyn/protocol';
import { startDesktop } from '../serve.js';
import { builtInModules } from '../modules/index.js';
import { serveChannel, type ParentPort } from './channel.js';

function fakePort() {
  let listener: (event: { data: unknown }) => void = () => {};
  const sent: WorkerMessage[] = [];
  const port: ParentPort = { on: (_event, next) => { listener = next; }, postMessage: message => { sent.push(message); } };
  const replies = () => sent.flatMap(message => message.kind === 'reply' ? [message.reply] : []);
  return {
    port, sent, replies,
    send: (data: unknown) => listener({ data }),
    call(module: string, method: string, input: unknown = {}) { const id = randomUUID(); listener({ data: { kind: 'call', call: { id, module, method, input } } }); return id; },
    async reply(id: string): Promise<Reply> {
      for (let i = 0; i < 500; i++) { const found = replies().find(reply => reply.id === id); if (found) return found; await pause(10); }
      assert.fail(`No reply to ${id}`);
    },
  };
}

test('every call gets one reply: a value, or a code that carries no message', async () => {
  const wire = fakePort();
  serveChannel(wire.port, async ({ method, input }) => {
    if (method === 'fail') throw new Error('/private/stack/detail');
    if (method === 'refuse') throw new ModuleError('conversation_busy');
    if (method === 'big') return 'x'.repeat(WIRE_LIMITS.replyBytes);
    if (method === 'nothing') return undefined;
    return input;
  }, async () => {});
  assert.deepEqual(await wire.reply(wire.call('echo', 'say', { a: 1 })), { id: wire.replies()[0]!.id, ok: true, value: { a: 1 } });
  const codes = await Promise.all(['fail', 'refuse', 'big'].map(async method => { const reply = await wire.reply(wire.call('echo', method)); return reply.ok ? 'ok' : reply.code; }));
  assert.deepEqual(codes, ['module_failed', 'conversation_busy', 'reply_too_large']);
  assert.deepEqual(await wire.reply(wire.call('echo', 'nothing')), { id: wire.replies().at(-1)!.id, ok: true, value: null });
  const large = await wire.reply(wire.call('echo', 'say', 'x'.repeat(WIRE_LIMITS.callBytes)));
  assert.equal(large.ok ? 'ok' : large.code, 'call_too_large');
  assert.equal(JSON.stringify(wire.sent).includes('/private/'), false);
  const before = wire.sent.length;
  for (const data of [null, 'call', { kind: 'call', call: { id: 'bad', module: 'echo', method: 'say', input: {} } }, { kind: 'call', call: { id: randomUUID(), module: 'Echo', method: 'say', input: {} } }, { kind: 'exec', command: 'ls' }]) wire.send(data);
  await pause(20);
  assert.equal(wire.sent.length, before, 'malformed requests are dropped');
});

test('close waits for running calls, then refuses new ones and confirms', async () => {
  const wire = fakePort();
  let finish!: () => void;
  const order: string[] = [];
  const channel = serveChannel(wire.port, async () => { await new Promise<void>(resolve => { finish = resolve; }); order.push('call'); return 'done'; }, async () => { order.push('close'); });
  const running = wire.call('slow', 'wait');
  await pause(10);
  const closeId = randomUUID();
  wire.send({ kind: 'close', id: closeId });
  const late = wire.call('slow', 'wait');
  channel.emit({ module: 'slow', event: 'changed', payload: {} });
  finish();
  await channel.closed;
  assert.deepEqual(order, ['call', 'close']);
  assert.equal((await wire.reply(running)).ok, true);
  const refused = await wire.reply(late);
  assert.equal(refused.ok ? 'ok' : refused.code, 'runtime_unavailable');
  assert.deepEqual(wire.sent.at(-1), { kind: 'closed', id: closeId });
  assert.equal(wire.sent.some(message => message.kind === 'event'), false, 'no events after close starts');
});

test('the core answers calls sent before the runtime opens and announces conversation changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-desktop-startup-'));
  const wire = fakePort();
  const exit = process.exit;
  process.exit = (() => {}) as never;
  try {
    const started = startDesktop({ port: wire.port, home: join(root, 'home'), dataDirectory: join(root, 'data'), modules: builtInModules({ env: {} }) });
    // The listener is attached synchronously while Runtime is still opening the database.
    const early = [wire.call('models', 'readiness'), wire.call('conversations', 'list'), wire.call('pins', 'read')];
    assert.equal(wire.sent.length, 0);
    await started;
    const [readiness, list, pins] = await Promise.all(early.map(id => wire.reply(id)));
    assert.ok(readiness?.ok && list?.ok && pins?.ok);
    assert.equal(readiness.value, 'not_configured');
    assert.equal((list.value as { selectedConversationId: unknown }).selectedConversationId, null);
    const codes = await Promise.all([wire.call('nobody', 'list'), wire.call('conversations', 'drop'), wire.call('conversations', 'create', { conversationId: 'x' })].map(async id => { const reply = await wire.reply(id); return reply.ok ? 'ok' : reply.code; }));
    assert.deepEqual(codes, ['unknown_module', 'unknown_method', 'invalid_input']);
    const conversationId = randomUUID();
    assert.equal((await wire.reply(wire.call('conversations', 'create', { conversationId }))).ok, true);
    assert.ok(wire.sent.some(message => message.kind === 'event' && message.event.module === 'conversations' && message.event.event === 'changed'));
    assert.equal((await wire.reply(wire.call('conversations', 'select', { conversationId }))).ok, true);
    const selected = await wire.reply(wire.call('conversations', 'list'));
    assert.equal(selected.ok && (selected.value as { selectedConversationId: unknown }).selectedConversationId, conversationId);
    const unknown = await wire.reply(wire.call('conversations', 'select', { conversationId: randomUUID() }));
    assert.equal(unknown.ok ? 'ok' : unknown.code, 'unknown_conversation');
    const closeId = randomUUID();
    wire.send({ kind: 'close', id: closeId });
    for (let i = 0; i < 500 && !wire.sent.some(message => message.kind === 'closed'); i++) await pause(10);
    assert.deepEqual(wire.sent.at(-1), { kind: 'closed', id: closeId });
  } finally {
    process.exit = exit;
    await rm(root, { recursive: true, force: true });
  }
});
