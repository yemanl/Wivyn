import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { CoreMessageSchema, ModuleError, WIRE_LIMITS, type CoreMessage, type Reply } from '@wivyn/protocol';
import { builtInModules } from '../modules/index.js';
import { serveChannel } from './channel.js';
import { startCore } from './serve.js';

/** The app's end of the pipes: write calls as lines, read every line the core writes. */
function pipes() {
  const input = new PassThrough();
  const output = new PassThrough();
  const received: CoreMessage[] = [];
  const logged: string[] = [];
  createInterface({ input: output }).on('line', line => received.push(CoreMessageSchema.parse(JSON.parse(line))));
  const replies = () => received.filter((message): message is Reply => 'id' in message);
  return {
    streams: { input, output, log: (message: string) => logged.push(message) },
    received, logged, replies,
    send: (line: string) => input.write(line + '\n'),
    call(module: string, method: string, input_: unknown = {}) { const id = randomUUID(); input.write(JSON.stringify({ id, module, method, input: input_ }) + '\n'); return id; },
    async reply(id: string): Promise<Reply> {
      for (let i = 0; i < 500; i++) { const found = replies().find(reply => reply.id === id); if (found) return found; await pause(10); }
      assert.fail(`No reply to ${id}`);
    },
    end: () => input.end(),
  };
}
const code = (reply: Reply) => reply.ok ? 'ok' : reply.code;

test('every call line gets one reply line: a value, or a code that carries no message', async () => {
  const wire = pipes();
  serveChannel(wire.streams, async ({ method, input }) => {
    if (method === 'fail') throw new Error('/private/stack/detail');
    if (method === 'refuse') throw new ModuleError('conversation_busy');
    if (method === 'big') return 'x'.repeat(WIRE_LIMITS.replyBytes);
    if (method === 'nothing') return undefined;
    return input;
  }, async () => {});
  const echo = wire.call('echo', 'say', { a: 1 });
  assert.deepEqual(await wire.reply(echo), { id: echo, ok: true, value: { a: 1 } });
  assert.deepEqual(await Promise.all(['fail', 'refuse', 'big'].map(async method => code(await wire.reply(wire.call('echo', method))))), ['module_failed', 'conversation_busy', 'reply_too_large']);
  const nothing = wire.call('echo', 'nothing');
  assert.deepEqual(await wire.reply(nothing), { id: nothing, ok: true, value: null });
  assert.equal(code(await wire.reply(wire.call('echo', 'say', 'x'.repeat(WIRE_LIMITS.callBytes)))), 'call_too_large');
  assert.equal(JSON.stringify(wire.received).includes('/private/'), false);

  // A malformed call that names its id is refused; one that does not cannot be answered and is only logged.
  const misnamed = randomUUID();
  wire.send(JSON.stringify({ id: misnamed, module: 'Echo', method: 'say', input: {} }));
  assert.equal(code(await wire.reply(misnamed)), 'invalid_call');
  const before = wire.received.length;
  for (const line of ['not json', 'null', '{"id":"bad","module":"echo","method":"say","input":{}}', '', '   ']) wire.send(line);
  await pause(20);
  assert.equal(wire.received.length, before);
  assert.equal(wire.logged.length, 3, 'each unanswerable line is logged');
});

test('the end of the input lets running calls finish, then closes; a signal refuses new calls and drops events', async () => {
  const wire = pipes();
  let finish!: () => void;
  const order: string[] = [];
  const channel = serveChannel(wire.streams, async () => { await new Promise<void>(resolve => { finish = resolve; }); order.push('call'); return 'done'; }, async () => { order.push('close'); });
  const running = wire.call('slow', 'wait');
  await pause(10);
  wire.end();
  await pause(10);
  assert.deepEqual(order, [], 'close waits for the running call');
  finish();
  await channel.closed;
  assert.deepEqual(order, ['call', 'close']);
  assert.equal(code(await wire.reply(running)), 'ok');

  const signalled = pipes();
  let release!: () => void;
  const second = serveChannel(signalled.streams, async () => { await new Promise<void>(resolve => { release = resolve; }); return 'done'; }, async () => {});
  const first = signalled.call('slow', 'wait');
  await pause(10);
  void second.shutdown();
  const late = signalled.call('slow', 'wait');
  second.emit({ module: 'slow', event: 'changed', payload: {} });
  await pause(10);
  release();
  await second.closed;
  assert.equal(code(await signalled.reply(first)), 'ok');
  assert.equal(code(await signalled.reply(late)), 'runtime_unavailable');
  assert.equal(signalled.received.some(message => 'event' in message), false, 'no events after close starts');
});

test('the core answers calls sent before the runtime opens, announces changes, and exits at the end of the input', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-core-start-'));
  const wire = pipes();
  let exited = false;
  try {
    const started = startCore({ ...wire.streams, home: join(root, 'home'), dataDirectory: join(root, 'data'), modules: builtInModules({ env: {} }), exit: () => { exited = true; } });
    const early = [wire.call('models', 'readiness'), wire.call('conversations', 'list'), wire.call('pins', 'read')];
    await started;
    const [readiness, list, pins] = await Promise.all(early.map(id => wire.reply(id)));
    assert.ok(readiness?.ok && list?.ok && pins?.ok);
    assert.equal(readiness.value, 'not_configured');
    assert.deepEqual(await Promise.all([wire.call('nobody', 'list'), wire.call('conversations', 'drop'), wire.call('conversations', 'create', { conversationId: 'x' })].map(async id => code(await wire.reply(id)))), ['unknown_module', 'unknown_method', 'invalid_input']);
    const conversationId = randomUUID();
    assert.equal(code(await wire.reply(wire.call('conversations', 'create', { conversationId }))), 'ok');
    assert.ok(wire.received.some(message => 'event' in message && message.module === 'conversations' && message.event === 'changed'));
    wire.end();
    for (let i = 0; i < 500 && !exited; i++) await pause(10);
    assert.equal(exited, true);
    await assert.rejects(access(join(root, 'data', 'engine.lock')), { code: 'ENOENT' }, 'closing releases the data directory');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the core runs as a child process: calls over stdin, only protocol lines on stdout, a clean exit when stdin closes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-core-process-'));
  try {
    const child = spawn(process.execPath, [...process.execArgv, join(import.meta.dirname, '../main.ts')], {
      cwd: root, stdio: ['pipe', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, HOME: root, WIVYN_HOME: join(root, 'home'), WIVYN_DATA_DIRECTORY: join(root, 'data'), WIVYN_MODEL_ENABLED: '0' },
    });
    const lines: string[] = [];
    createInterface({ input: child.stdout }).on('line', line => lines.push(line));
    const exit = new Promise<number | null>(resolve => child.on('exit', resolve));
    const ids = [randomUUID(), randomUUID()];
    child.stdin.write(JSON.stringify({ id: ids[0], module: 'models', method: 'readiness', input: {} }) + '\n');
    child.stdin.write(JSON.stringify({ id: ids[1], module: 'conversations', method: 'list', input: {} }) + '\n');
    for (let i = 0; i < 1000 && ids.some(id => !lines.some(line => line.includes(id))); i++) await pause(10);
    const messages = lines.map(line => CoreMessageSchema.parse(JSON.parse(line)));
    const replies = messages.filter((message): message is Reply => 'id' in message);
    assert.deepEqual(replies.map(reply => [reply.id, reply.ok]), ids.map(id => [id, true]));
    child.stdin.end();
    assert.equal(await exit, 0);
    await assert.rejects(access(join(root, 'data', 'engine.lock')), { code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
