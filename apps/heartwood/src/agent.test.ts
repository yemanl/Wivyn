import { outcomes } from './fixtures/outcomes.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { SnapshotSchema, SubmissionSchema } from '@wivyn/accord';
import { AdmissionError, openAgent } from './agent.js';
import type { Agent } from './agent.js';
import { providerFromEnvironment } from './provider.js';

async function fakeGateway() {
  let mode: 'answer' | 'hold' | 'fail' | 'partial' = 'answer';
  let calls = 0;
  const server = createServer(async (request, response) => {
    calls++;
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(request.headers.authorization, 'Bearer offline-test-key');
    for await (const _chunk of request) {}
    if (mode === 'hold') return;
    if (mode === 'fail') { response.writeHead(401); response.end(JSON.stringify({ error: { message: 'PRIVATE_ERROR_SENTINEL', type: 'authentication_error' } })); return; }
    if (mode === 'partial') {
      // One content delta, then the stream stays open with no finish: the turn hangs mid-generation.
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write(`data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta: { role: 'assistant', content: 'Partial answer text.' }, finish_reason: null }] })}\n\n`);
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(`data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta: { role: 'assistant', content: 'Deterministic answer.' }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const config = () => providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'offline-test-key' });
  return { config, calls: () => calls, mode: (value: typeof mode) => { mode = value; }, async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}
async function settled(agent: Agent) {
  for (let i = 0; i < 200; i++) {
    const snapshot = await agent.snapshot();
    if (outcomes(snapshot).every(request => request.outcome.status !== 'pending')) return snapshot;
    await pause(25);
  }
  assert.fail('Submission did not settle.');
}

test('SQLite commits real Harness answers, stable identity and request deduplication across reopen', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-agent-'));
  const gateway = await fakeGateway();
  let agent = await openAgent({ dataDirectory: directory, provider: gateway.config() });
  try {
    await assert.rejects(openAgent({ dataDirectory: directory, provider: gateway.config() }), /locked/);
    const before = await agent.snapshot();
    const input = SubmissionSchema.parse({ schemaVersion: 1, conversationId: before.conversationId, requestId: randomUUID(), message: 'Synthetic durability diagnostic.' });
    await assert.rejects(agent.submit({ ...input, conversationId: SubmissionSchema.shape.conversationId.parse(randomUUID()) }), error => error instanceof AdmissionError && error.status === 404);
    await Promise.all([agent.submit(input), agent.submit(input)]);
    const answer = await settled(agent);
    assert.equal(outcomes(answer).length, 1);
    assert.deepEqual(outcomes(answer)[0]?.outcome, { status: 'answered', answer: 'Deterministic answer.' });
    assert.equal(gateway.calls(), 1);
    await assert.rejects(agent.submit({ ...input, message: 'Different payload.' }), error => error instanceof AdmissionError && error.status === 409);
    await agent.close();
    agent = await openAgent({ dataDirectory: directory, provider: gateway.config() });
    const reopened = await agent.snapshot();
    assert.equal(reopened.conversationId, before.conversationId);
    assert.deepEqual(outcomes(reopened), outcomes(answer));
    await agent.submit(input);
    await settled(agent);
    assert.equal(gateway.calls(), 1);
  } finally { await agent.close(); await gateway.close(); await rm(directory, { recursive: true, force: true }); }
});

test('interrupted provider call resumes from persisted input checkpoint, with no partial answer committed', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-recovery-'));
  const gateway = await fakeGateway();
  gateway.mode('hold');
  let agent = await openAgent({ dataDirectory: directory, provider: gateway.config() });
  try {
    const initial = await agent.snapshot();
    const input = SubmissionSchema.parse({ schemaVersion: 1, conversationId: initial.conversationId, requestId: randomUUID(), message: 'Synthetic interrupted request.' });
    await agent.submit(input);
    for (let attempt = 0; gateway.calls() === 0 && attempt < 200; attempt++) await pause(10);
    assert.equal(gateway.calls(), 1);
    assert.equal(outcomes(await agent.snapshot())[0]?.outcome.status, 'pending');
    await agent.close();
    agent = await openAgent({ dataDirectory: directory, provider: providerFromEnvironment({}) });
    const paused = await agent.snapshot();
    assert.equal(paused.progress.state, 'awaiting_configuration');
    assert.equal(outcomes(paused)[0]?.outcome.status, 'pending');
    await pause(50);
    assert.equal(gateway.calls(), 1);
    await agent.close();
    gateway.mode('answer');
    agent = await openAgent({ dataDirectory: directory, provider: gateway.config() });
    const recovered = await settled(agent);
    assert.equal(recovered.conversationId, initial.conversationId);
    assert.equal(outcomes(recovered).length, 1);
    assert.deepEqual(outcomes(recovered)[0]?.outcome, { status: 'answered', answer: 'Deterministic answer.' });
    assert.equal(gateway.calls(), 2);
  } finally { await agent.close(); await gateway.close(); await rm(directory, { recursive: true, force: true }); }
});

test('provider failure is terminal and snapshot redacts raw SDK errors', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-failure-'));
  const gateway = await fakeGateway();
  gateway.mode('fail');
  const agent = await openAgent({ dataDirectory: directory, provider: gateway.config() });
  try {
    const initial = await agent.snapshot();
    await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: initial.conversationId, requestId: randomUUID(), message: 'Synthetic failure diagnostic.' }));
    const failed = await settled(agent);
    assert.deepEqual(outcomes(failed)[0]?.outcome, { status: 'failed', code: 'provider_failed' });
    assert.equal(JSON.stringify(failed).includes('PRIVATE_ERROR_SENTINEL'), false);
    assert.equal(JSON.stringify(failed).includes('offline-test-key'), false);
  } finally { await agent.close(); await gateway.close(); await rm(directory, { recursive: true, force: true }); }
});

test('cancelTurn aborts a held turn, keeps the saved message and the generated partial, and survives reopen', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-cancel-'));
  const gateway = await fakeGateway();
  gateway.mode('partial');
  let agent = await openAgent({ dataDirectory: directory, provider: gateway.config() });
  try {
    const initial = await agent.snapshot();
    const input = { conversationId: initial.conversationId, requestId: randomUUID(), message: 'Synthetic cancellable request.' };
    await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, ...input }));
    for (let attempt = 0; gateway.calls() === 0 && attempt < 200; attempt++) await pause(10);
    await pause(250); // let the partial delta accumulate before the abort
    const turn = { conversationId: input.conversationId, requestId: input.requestId };
    assert.deepEqual(await agent.cancelTurn(turn), { requestId: input.requestId, outcome: { status: 'cancelled' } });
    const snapshot = await settled(agent);
    assert.equal(outcomes(snapshot)[0]?.message, input.message);
    assert.deepEqual(outcomes(snapshot)[0]?.outcome, { status: 'cancelled', partial: 'Partial answer text.' });
    assert.equal(snapshot.progress.state, 'idle');
    // Settled fast path: the same cancel repeats the same terminal outcome without new native work.
    assert.deepEqual(await agent.cancelTurn(turn), { requestId: input.requestId, outcome: { status: 'cancelled' } });
    await assert.rejects(agent.cancelTurn({ ...turn, requestId: randomUUID() }), error => error instanceof AdmissionError && error.status === 404 && error.code === 'unknown_request');
    await assert.rejects(agent.cancelTurn({ conversationId: randomUUID(), requestId: input.requestId }), error => error instanceof AdmissionError && error.status === 404 && error.code === 'unknown_conversation');
    await agent.close();
    agent = await openAgent({ dataDirectory: directory, provider: gateway.config() });
    const reopened = await agent.snapshot();
    assert.deepEqual(outcomes(reopened)[0]?.outcome, { status: 'cancelled', partial: 'Partial answer text.' });
  } finally { await agent.close(); await gateway.close(); await rm(directory, { recursive: true, force: true }); }
});

test('cancelTurn withdraws queued inputs together with the live turn and reports answered races', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-cancel-queue-'));
  const gateway = await fakeGateway();
  gateway.mode('hold');
  let agent = await openAgent({ dataDirectory: directory, provider: gateway.config() });
  try {
    const initial = await agent.snapshot();
    const first = { conversationId: initial.conversationId, requestId: randomUUID() };
    const second = { conversationId: initial.conversationId, requestId: randomUUID() };
    await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, ...first, message: 'First held request.' }));
    for (let attempt = 0; gateway.calls() === 0 && attempt < 200; attempt++) await pause(10);
    await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, ...second, message: 'Second queued request.' }));
    assert.deepEqual(await agent.cancelTurn(second), { requestId: second.requestId, outcome: { status: 'cancelled' } });
    const stopped = await settled(agent);
    assert.deepEqual(outcomes(stopped).map(request => request.outcome.status), ['cancelled', 'cancelled']);
    assert.equal(stopped.progress.state, 'idle');
    gateway.mode('answer');
    const third = { conversationId: initial.conversationId, requestId: randomUUID() };
    await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, ...third, message: 'Third request, answered.' }));
    const answered = await settled(agent);
    assert.deepEqual(outcomes(answered)[2]?.outcome, { status: 'answered', answer: 'Deterministic answer.' });
    // A cancel racing a finished turn reports the finished state instead of cancelling it.
    assert.deepEqual(await agent.cancelTurn(third), { requestId: third.requestId, outcome: { status: 'answered' } });
  } finally { await agent.close(); await gateway.close(); await rm(directory, { recursive: true, force: true }); }
});

test('configuration is opt-in, explicit, and fails closed', () => {
  assert.equal(providerFromEnvironment({}).readiness, 'not_configured');
  assert.equal(providerFromEnvironment({ OPENAI_API_KEY: 'ambient-key' }).readiness, 'not_configured');
  assert.equal(providerFromEnvironment({ WIVYN_MODEL_ENABLED: 'yes' }).readiness, 'misconfigured');
  const env = { WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_BASE_URL: 'http://127.0.0.1:3425/v1' };
  assert.equal(providerFromEnvironment(env).readiness, 'not_configured');
  assert.equal(providerFromEnvironment({ ...env, WIVYN_MODEL_API_KEY: 'test', WIVYN_MODEL_BASE_URL: 'http://foreign.example/v1' }).readiness, 'misconfigured');
});

test('HTTP admission and polling expose app contracts over the actual durable adapter', async () => {
  const { startEngine } = await import('./server.js');
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-http-'));
  const gateway = await fakeGateway();
  const agent = await openAgent({ dataDirectory: directory, provider: gateway.config() });
  const server = await startEngine({ port: 0, agent });
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    const initial = await (await fetch(`${base}/conversation`)).json();
    const input = { schemaVersion: 1, conversationId: initial.conversationId, requestId: randomUUID(), message: 'Synthetic HTTP diagnostic.' };
    const post = (body: unknown) => fetch(`${base}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const response = await post(input);
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { schemaVersion: 1, conversationId: input.conversationId, requestId: input.requestId, durable: true });
    await settled(agent);
    const snapshot = await (await fetch(`${base}/conversation`)).json();
    assert.deepEqual(outcomes(SnapshotSchema.parse(snapshot))[0]?.outcome, { status: 'answered', answer: 'Deterministic answer.' });
    assert.equal((await post({ ...input, message: 'Conflicting payload.' })).status, 409);
    assert.equal((await post(input)).status, 202);
    assert.equal(gateway.calls(), 1);
  } finally { await server.shutdown(); await gateway.close(); await rm(directory, { recursive: true, force: true }); }
});
