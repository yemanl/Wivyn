import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, access } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { DesktopResponseSchema, DESKTOP_MAX_FRAME_BYTES } from '@wivyn/contracts/desktop';

function child(directory: string, provider: NodeJS.ProcessEnv = {}) {
  const processChild = spawn(process.execPath, ['--import', 'tsx', '--conditions=development', 'apps/engine/src/desktop.ts'], {
    env: { PATH: process.env.PATH, WIVYN_DATA_DIRECTORY: directory, ...provider }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let diagnostics = '';
  let protocol = '';
  processChild.stderr.on('data', chunk => { diagnostics += String(chunk); });
  processChild.stdout.on('data', chunk => { protocol += String(chunk); });
  const lines = createInterface({ input: processChild.stdout });
  const iterator = lines[Symbol.asyncIterator]();
  const exited = new Promise<number | null>(resolve => processChild.once('exit', resolve));
  async function next() {
    let timer: NodeJS.Timeout | undefined;
    try {
      const line = await Promise.race([iterator.next(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('IPC test response timeout')), 10_000); })]);
      assert.equal(line.done, false, diagnostics);
      return DesktopResponseSchema.parse(JSON.parse(line.value));
    } finally { clearTimeout(timer); }
  }
  const request = async (type: string, payload: unknown = {}, requestId = randomUUID()) => {
    processChild.stdin.write(`${JSON.stringify({ schemaVersion: 1, requestId, type, payload })}\n`);
    const response = await next();
    assert.equal(response.requestId, requestId);
    return response;
  };
  return { processChild, request, next, exited, diagnostics: () => diagnostics, protocol: () => protocol, async close() {
    if (processChild.exitCode === null && !processChild.killed) { processChild.kill('SIGTERM'); await exited; }
    lines.close();
  } };
}

test('desktop stdio reuses real Pi Durable answer, identity and request idempotency after child restart', { timeout: 30_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-desktop-'));
  let calls = 0;
  const gateway = createServer(async (request, response) => {
    calls++;
    for await (const _ of request) {}
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const chunk = { id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta: { role: 'assistant', content: 'Synthetic IPC answer.' }, finish_reason: null }] };
    response.end(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve));
  const address = gateway.address();
  assert.ok(address && typeof address !== 'string');
  const provider = { WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'offline-test-key' };
  let engine = child(directory, provider);
  try {
    assert.equal((await engine.request('handshake')).type, 'handshake');
    const health = await engine.request('health');
    assert.equal(health.type, 'health');
    if (health.type === 'health') assert.equal(health.payload.agent, 'ready');
    const initial = await engine.request('snapshot');
    assert.equal(initial.type, 'snapshot');
    if (initial.type !== 'snapshot') assert.fail('Expected snapshot');
    const requestId = randomUUID();
    const payload = { conversationId: initial.payload.conversationId, message: 'Synthetic IPC durability input.' };
    assert.equal((await engine.request('submit', payload, requestId)).type, 'submit');
    let snapshot = initial.payload;
    for (let i = 0; i < 100; i++) {
      const response = await engine.request('snapshot');
      if (response.type !== 'snapshot') assert.fail('Expected snapshot');
      snapshot = response.payload;
      if (snapshot.requests[0]?.outcome.status === 'answered') break;
      await pause(25);
    }
    assert.deepEqual(snapshot.requests[0]?.outcome, { status: 'answered', answer: 'Synthetic IPC answer.' });
    const owner = child(directory);
    assert.equal(await owner.exited, 1);
    assert.match(owner.diagnostics(), /ownership/);
    await owner.close();
    assert.equal((await engine.request('shutdown')).type, 'shutdown');
    assert.equal(await engine.exited, 0);
    await assert.rejects(access(join(directory, 'engine.lock')));
    engine = child(directory, provider);
    await engine.request('handshake');
    const reopened = await engine.request('snapshot');
    if (reopened.type !== 'snapshot') assert.fail('Expected snapshot');
    assert.equal(reopened.payload.conversationId, initial.payload.conversationId);
    assert.deepEqual(reopened.payload.requests, snapshot.requests);
    assert.equal((await engine.request('submit', payload, requestId)).type, 'submit');
    assert.deepEqual(await engine.request('submit', { ...payload, message: 'Conflicting input.' }, requestId), {
      schemaVersion: 1, requestId, type: 'error', payload: { code: 'request_id_conflict' },
    });
    assert.equal(calls, 1);
    assert.equal(engine.diagnostics().includes('offline-test-key'), false);
    engine.processChild.stdin.end();
    assert.equal(await engine.exited, 0);
  } finally {
    await engine.close();
    gateway.closeAllConnections();
    await new Promise<void>(resolve => gateway.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test('desktop adapter fails closed on malformed, unknown, oversized and unmatched requests', { timeout: 30_000 }, async () => {
  const frames = [
    '{PRIVATE_SENTINEL\n',
    `${JSON.stringify({ schemaVersion: 1, requestId: randomUUID(), type: 'shell', payload: {} })}\n`,
    `${'x'.repeat(DESKTOP_MAX_FRAME_BYTES + 1)}\n`,
    `${JSON.stringify({ schemaVersion: 1, requestId: randomUUID(), type: 'snapshot', payload: {} })}\n`,
    `${JSON.stringify({ schemaVersion: 1, requestId: randomUUID(), type: 'handshake', payload: { private: 'PRIVATE_SENTINEL' } })}\n`,
  ];
  for (const frame of frames) {
    const directory = await mkdtemp(join(tmpdir(), 'wivyn-ipc-invalid-'));
    const engine = child(directory);
    engine.processChild.stdin.on('error', () => {});
    try {
      engine.processChild.stdin.write(frame);
      assert.equal(await engine.exited, 1);
      assert.equal(engine.protocol(), '');
      assert.equal(engine.diagnostics().includes('PRIVATE_SENTINEL'), false);
      await assert.rejects(access(join(directory, 'engine.lock')));
    } finally { await engine.close(); await rm(directory, { recursive: true, force: true }); }
  }
});

test('desktop keyless health is truthful and signal close releases SQLite ownership', { timeout: 10_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-ipc-signal-'));
  const engine = child(directory);
  try {
    await engine.request('handshake');
    const health = await engine.request('health');
    if (health.type !== 'health') assert.fail('Expected health');
    assert.equal(health.payload.agent, 'not_configured');
    const snapshot = await engine.request('snapshot');
    if (snapshot.type !== 'snapshot') assert.fail('Expected snapshot');
    const rejected = await engine.request('submit', { conversationId: snapshot.payload.conversationId, message: 'Synthetic disabled input.' });
    assert.equal(rejected.type, 'error');
    if (rejected.type !== 'error') assert.fail('Expected error');
    assert.equal(rejected.payload.code, 'agent_not_configured');
    engine.processChild.kill('SIGTERM');
    assert.equal(await engine.exited, 0);
    await assert.rejects(access(join(directory, 'engine.lock')));
  } finally { await engine.close(); await rm(directory, { recursive: true, force: true }); }
});

test('desktop adapter bounds pending requests and partial-frame time', { timeout: 20_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-ipc-bounds-'));
  let engine = child(directory);
  try {
    await engine.request('handshake');
    engine.processChild.stdin.write(Array.from({ length: 34 }, () => JSON.stringify({ schemaVersion: 1, requestId: randomUUID(), type: 'health', payload: {} })).join('\n') + '\n');
    assert.equal(await engine.exited, 1);
    engine = child(directory);
    await engine.request('handshake');
    engine.processChild.stdin.on('error', error => {
      assert.ok('code' in error && error.code === 'EPIPE', 'Only the expected closed-pipe error is allowed');
    });
    const firstByteAt = process.hrtime.bigint();
    engine.processChild.stdin.write('{');
    const trickle = setInterval(() => {
      if (!engine.processChild.stdin.destroyed) engine.processChild.stdin.write(' ');
    }, 200);
    engine.processChild.once('exit', () => clearInterval(trickle));
    try {
      assert.equal(await Promise.race([engine.exited, pause(7_000).then(() => 'deadline exceeded')]), 1);
      const elapsedMs = Number(process.hrtime.bigint() - firstByteAt) / 1e6;
      assert.ok(elapsedMs >= 4_500 && elapsedMs < 7_000, `Partial-frame deadline took ${elapsedMs} ms`);
    } finally { clearInterval(trickle); }
    await assert.rejects(access(join(directory, 'engine.lock')));
  } finally { await engine.close(); await rm(directory, { recursive: true, force: true }); }
});
