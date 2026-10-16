import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { Harness, createRegistry } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { SubmissionSchema } from '@wivyn/contracts';
import { openAgent, AdmissionError, PrivateTransportRequiredError } from './agent.js';
import type { Agent } from './agent.js';
import { openAgent as legacyAgent } from './fixtures/legacy-agent.js';
import { providerFromEnvironment } from './provider.js';
import { startEngine } from './server.js';
import { AutomaticReceipt } from './memory/automatic.js';

const fact = 'Wivyn uses Pi Durable as Agent Runtime and Electron + TypeScript for Desktop';
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 1_000; i++) { if (await check()) return; await pause(10); }
  assert.fail('Timed out waiting for committed native state');
}
const submission = (conversationId: string, message = fact, requestId = randomUUID()) => SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message });
async function fixture(t: TestContext, transport: 'private' | 'http' = 'private') {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-auto-integrated-'));
  let gate: Promise<void> | undefined;
  let chatGate: Promise<void> | undefined;
  let calls = 0;
  let invalid = false;
  let copies = 1;
  const gateway = createServer(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    const input = JSON.parse(body);
    const text: string = input.messages.filter((message: { role: string }) => message.role === 'user').at(-1).content;
    const extraction = text.startsWith('{"untrustedUserInput":');
    const user = extraction ? JSON.parse(text).untrustedUserInput as string : text;
    if (extraction) { calls++; await gate; } else await chatGate;
    if (response.destroyed) return;
    const candidate = { category: user.startsWith('Wivyn') ? 'project_fact' : 'decision', scope: user.startsWith('Wivyn') ? { kind: 'project', projectKey: 'Wivyn' } : { kind: 'global' }, identity: { subjectKey: 'wivyn', attributeKey: 'desktop' }, text: invalid ? 'I use invented facts.' : user, evidenceQuote: user };
    const content = extraction ? JSON.stringify({ candidates: Array.from({ length: copies }, () => candidate) }) : 'Committed answer.';
    const chunk = (delta: unknown, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'integration', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(chunk({ role: 'assistant', content }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise<void>(done => gateway.listen(0, '127.0.0.1', done));
  const address = gateway.address(); assert.ok(address && typeof address !== 'string');
  const configuration = () => providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'synthetic' });
  const provider = configuration();
  let agent = await openAgent({ dataDirectory: directory, provider, transport });
  t.after(async () => { await agent.close(); gateway.closeAllConnections(); await new Promise<void>(done => gateway.close(() => done())); await rm(directory, { recursive: true, force: true }); });
  const tasks = () => {
    const db = new DatabaseSync(join(directory, 'session.sqlite'), { readOnly: true });
    try { return db.prepare("SELECT record FROM tasks WHERE json_extract(record, '$.kind') = 'wivyn.memory.extract' ORDER BY id").all().map(row => JSON.parse(row.record as string)); }
    finally { db.close(); }
  };
  return { get agent() { return agent; }, directory, get provider() { return configuration(); }, calls: () => calls, tasks,
    candidateCopies(value: number) { copies = value; },
    hold(value: Promise<void> | undefined) { gate = value; }, holdChat(value: Promise<void> | undefined) { chatGate = value; }, invalid(value: boolean) { invalid = value; },
    async reopen() { await agent.close(); agent = await openAgent({ dataDirectory: directory, provider, transport }); },
    async send(input: ReturnType<typeof submission>, origin: 'private' | 'http' = transport) {
      await agent.submit(input, origin);
      await until(async () => (await agent.snapshot(input.conversationId)).requests.find(item => item.requestId === input.requestId)?.outcome.status === 'answered');
    },
    async settled(count: number) { await until(() => tasks().length === count && tasks().every(task => task.state.status === 'terminal')); },
  };
}

test('connected concurrent completions dedupe, bilingual explicit correction, user original identity protection and manual re-add', async t => {
  const f = await fixture(t);
  const a = (await f.agent.snapshot()).conversationId;
  const b = (await f.agent.createConversation()).conversationId;
  await Promise.all([f.send(submission(a)), f.send(submission(b))]);
  await f.settled(2);
  assert.equal((await f.agent.memory.list()).length, 1);
  const project = (await f.agent.memory.list())[0]!;
  assert.deepEqual(project.scope, { kind: 'project', projectKey: 'Wivyn' });
  await f.send(submission(a, 'I use Electron')); await f.settled(3);
  const original = (await f.agent.memory.list()).find(item => item.scope.kind === 'global')!;
  await f.send(submission(a, 'We have now switched to Tauri')); await f.settled(4);
  assert.equal((await f.agent.memory.get(original.id))?.text, 'We have now switched to Tauri');
  await f.send(submission(b, '我们正式决定改为 Electron')); await f.settled(5);
  const corrected = (await f.agent.memory.get(original.id))!;
  assert.equal(corrected.revision, 3); assert.equal(corrected.text, '我们正式决定改为 Electron');
  assert.deepEqual(corrected.source, original.source); assert.equal(corrected.latestAutoEvidence?.conversationId, b);
  const edited = await f.agent.memory.update({ id: original.id, expectedRevision: 3, patch: { scope: { kind: 'project', projectKey: 'Other' }, category: 'experience', text: 'User-maintained.' } });
  await f.send(submission(a, 'We have now switched to Tauri')); await f.settled(6);
  assert.deepEqual(await f.agent.memory.get(original.id), edited);
  assert.equal((await f.agent.memory.list()).length, 2);
  await f.agent.memory.remove({ id: original.id, expectedRevision: 4 });
  await f.reopen();
  await f.send(submission(b, 'We have now switched to Tauri')); await f.settled(7);
  assert.equal((await f.agent.memory.list()).length, 1);
  const manual = await f.agent.memory.create({ id: randomUUID(), category: 'decision', scope: { kind: 'global' }, text: 'We have now switched to Tauri', source: { kind: 'manual' } });
  assert.equal(manual.authority, 'user');
  assert.equal((await f.agent.memory.list()).length, 2);
});

test('durable per-request origin rejects supplied-Agent HTTP, survives restart/idempotent private retry and excludes unknown legacy provenance', async t => {
  const f = await fixture(t);
  const id = (await f.agent.snapshot()).conversationId;
  const input = submission(id);
  await f.send(input, 'http');
  await f.agent.submit(input, 'private');
  await f.reopen();
  await f.send(input, 'private');
  assert.equal(f.calls(), 0); assert.deepEqual(await f.agent.memory.list(), []);
  await assert.rejects(f.agent.submit({ ...input, message: 'changed' }), AdmissionError);
  await f.send(submission(id)); await f.settled(1);
  assert.equal(f.calls(), 1);
  assert.equal((await f.agent.memory.list())[0]!.source.kind, 'auto');

  const legacyDirectory = await mkdtemp(join(tmpdir(), 'wivyn-unknown-origin-'));
  let legacy = await legacyAgent({ dataDirectory: legacyDirectory, provider: f.provider });
  try {
    const legacyId = (await legacy.snapshot()).conversationId;
    const old = submission(legacyId);
    await legacy.submit(old);
    await until(async () => (await legacy.snapshot()).requests[0]?.outcome.status === 'answered');
    await legacy.close();
    const upgraded = await openAgent({ dataDirectory: legacyDirectory, provider: f.provider });
    try { await upgraded.submit(old); assert.deepEqual(await upgraded.memory.list(), []); }
    finally { await upgraded.close(); }
    assert.equal(f.calls(), 1);
  } finally { await legacy.close(); await rm(legacyDirectory, { recursive: true, force: true }); }
});

for (const boundary of ['snapshot', 'submit'] as const) test(`real background first-write shares HTTP privacy coordination at ${boundary}, sticky after delete/restart`, async t => {
  const f = await fixture(t);
  const extraction = deferred(); f.hold(extraction.promise);
  const input = submission((await f.agent.snapshot()).conversationId);
  const server = await startEngine({ agent: f.agent, port: 0 });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  await f.send(input);
  await until(() => f.calls() === 1);
  const paused = deferred(); const release = deferred();
  const snapshot = f.agent.snapshot.bind(f.agent);
  if (boundary === 'snapshot') t.mock.method(f.agent, 'snapshot', async (...args: Parameters<Agent['snapshot']>) => { paused.resolve(); await release.promise; return snapshot(...args); });
  else {
    const submit = f.agent.submit.bind(f.agent);
    t.mock.method(f.agent, 'submit', async (...args: Parameters<Agent['submit']>) => { paused.resolve(); await release.promise; return submit(...args); });
  }
  const httpInput = submission(input.conversationId, 'Synthetic HTTP race.');
  const request = fetch(`http://127.0.0.1:${address.port}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(httpInput) });
  try {
    await paused.promise;
    extraction.resolve(); await f.settled(1);
    assert.equal(await f.agent.requiresPrivateTransport(), true);
    release.resolve();
    assert.equal((await request).status, 403);
    assert.deepEqual((await snapshot()).requests.map(item => item.requestId), [input.requestId]);
    const saved = (await f.agent.memory.list())[0]!;
    assert.equal(saved.source.kind, 'auto');
    await f.agent.memory.remove({ id: saved.id, expectedRevision: 1 });
    assert.equal((await fetch(`http://127.0.0.1:${address.port}/conversation`)).status, 403);
  } finally { release.resolve(); extraction.resolve(); await request.catch(() => {}); await server.shutdown(); }
  await assert.rejects(openAgent({ dataDirectory: f.directory, provider: f.provider, transport: 'http' }), PrivateTransportRequiredError);
  await f.reopen();
  assert.equal(await f.agent.requiresPrivateTransport(), true);
  await assert.rejects(f.agent.submit(httpInput, 'http'), AdmissionError);
});

test('restart after provider dispatch resumes native checkpoint within two attempts, receipt and memory finish once', async t => {
  const f = await fixture(t);
  const gate = deferred(); f.hold(gate.promise);
  await f.send(submission((await f.agent.snapshot()).conversationId));
  await until(() => f.calls() === 1);
  await f.agent.close();
  assert.equal(f.tasks()[0]!.state.checkpoint.attempts, 1);
  gate.resolve(); f.hold(undefined);
  await f.reopen(); await f.settled(1);
  assert.equal(f.calls(), 2);
  assert.equal((await f.agent.memory.list()).length, 1);
  await f.reopen();
  assert.equal(f.calls(), 2); assert.equal(f.tasks().length, 1);
});

test('committed answer before Engine scheduling is reconciled after restart from initialized cursor', async t => {
  const f = await fixture(t);
  const gate = deferred(); f.holdChat(gate.promise);
  const input = submission((await f.agent.snapshot()).conversationId);
  await f.agent.submit(input);
  await f.agent.close(); gate.resolve(); f.holdChat(undefined);
  const harness = await Harness.open(await openNodeSqliteStorage(join(f.directory, 'session.sqlite')), { models: f.provider.models, registry: createRegistry(), onReport: () => {} }, ctx);
  try {
    const root = await harness.root(ctx);
    await root.configure({ model: f.provider.model!, tools: [], extensions: [] }, ctx);
    harness.resume(); await harness.waitForIdle(ctx);
  } finally { await harness.close(ctx); }
  assert.equal(f.calls(), 0); assert.equal(f.tasks().length, 0);
  await f.reopen(); await f.settled(1);
  assert.equal((await f.agent.memory.list()).length, 1);
  assert.equal(f.calls(), 1);
});

test('HTTP-mode never extracts and rejects automatic policy mutations; unsafe/invalid evidence cannot write', async t => {
  const http = await fixture(t, 'http');
  await http.send(submission((await http.agent.snapshot()).conversationId));
  assert.equal(http.calls(), 0); assert.equal(http.tasks().length, 0);
  await assert.rejects(http.agent.automaticMemory.setEnabled(true), PrivateTransportRequiredError);
  const f = await fixture(t);
  const id = (await f.agent.snapshot()).conversationId;
  for (const text of ['If Wivyn uses Tauri', 'Wivyn does not use Electron', '据说我们正式决定改为 Tauri', 'I use password sk-test']) await f.send(submission(id, text));
  assert.equal(f.calls(), 0);
  f.invalid(true); await f.send(submission(id)); await f.settled(1);
  assert.deepEqual(await f.agent.memory.list(), []);
  assert.equal(f.tasks()[0]!.state.outcome.result.status, 'skipped');
});

test('registered request mapping pages matching requests sharing one answer, caps reservations and dedupes receipts across restart', async t => {
  const f = await fixture(t);
  const chat = deferred(); f.holdChat(chat.promise);
  const id = (await f.agent.snapshot()).conversationId;
  const requests = Array.from({ length: 37 }, () => submission(id));
  for (const request of requests) await f.agent.submit(request);
  await f.agent.close(); chat.resolve(); f.holdChat(undefined);
  const harness = await Harness.open(await openNodeSqliteStorage(join(f.directory, 'session.sqlite')), {
    models: f.provider.models, registry: createRegistry(), settings: { followUpMode: 'all', steeringMode: 'all' }, onReport: () => {},
  }, ctx);
  try {
    const root = await harness.root(ctx);
    await root.configure({ model: f.provider.model!, tools: [], extensions: [] }, ctx);
    harness.resume(); await harness.waitForIdle(ctx);
  } finally { await harness.close(ctx); }
  const db = new DatabaseSync(join(f.directory, 'session.sqlite'), { readOnly: true });
  try {
    const records = db.prepare('SELECT record FROM submissions').all().map(row => JSON.parse(row.record as string));
    const counts = new Map<number, number>();
    for (const record of records) if (record.status === 'done') counts.set(record.answer, (counts.get(record.answer) ?? 0) + 1);
    assert.ok(Math.max(...counts.values()) > 32, 'real native inputs share an assistant answer across a matching-request page');
  } finally { db.close(); }
  const extraction = deferred(); f.hold(extraction.promise);
  await f.reopen();
  await until(() => f.tasks().length === 32 && f.calls() === 1);
  assert.equal(f.tasks().filter(task => task.state.status !== 'terminal').length, 32);
  extraction.resolve(); f.hold(undefined);
  await f.settled(37);
  assert.equal(new Set(f.tasks().map(task => task.input.requestId)).size, 37);
  assert.equal((await f.agent.memory.list()).length, 1);
  await f.reopen();
  assert.equal(f.tasks().length, 37); assert.equal(f.calls(), 37);
});

test('rapid OFF/ON fences previously reserved extraction while allowing only later completions', async t => {
  const f = await fixture(t);
  const gate = deferred(); f.hold(gate.promise);
  const id = (await f.agent.snapshot()).conversationId;
  await f.send(submission(id)); await until(() => f.calls() === 1);
  await f.agent.automaticMemory.setEnabled(false);
  await f.send(submission(id));
  await f.agent.automaticMemory.setEnabled(true);
  gate.resolve(); f.hold(undefined);
  await f.settled(1);
  assert.deepEqual(await f.agent.memory.list(), []);
  assert.equal(f.calls(), 1);
  await f.send(submission(id)); await f.settled(2);
  assert.equal(f.calls(), 2); assert.equal((await f.agent.memory.list()).length, 1);
});


test('native outcomes and receipts count only real writes for duplicate, user-owned and suppressed requests across restart', async t => {
  const f = await fixture(t);
  const a = (await f.agent.snapshot()).conversationId;
  const b = (await f.agent.createConversation()).conversationId;
  // Three equivalent candidates exercise a mixed ADD/NOOP batch, not batch.length accounting.
  f.candidateCopies(3);
  await f.send(submission(a)); await f.settled(1);
  const [saved] = await f.agent.memory.list(); assert.ok(saved);
  f.candidateCopies(1);
  await f.send(submission(b)); await f.settled(2);
  assert.deepEqual(await f.agent.memory.list(), [saved]);
  const edited = await f.agent.memory.update({ id: saved.id, expectedRevision: 1,
    patch: { scope: { kind: 'global' }, category: 'experience', text: 'User-maintained correction.' } });
  await f.send(submission(b)); await f.settled(3);
  assert.deepEqual(await f.agent.memory.list(), [edited]);
  await f.agent.memory.remove({ id: saved.id, expectedRevision: edited.revision });
  await f.reopen();
  await f.send(submission(a)); await f.settled(4);
  assert.deepEqual(await f.agent.memory.list(), []);
  const results = [{ status: 'applied', count: 1 }, ...Array.from({ length: 3 }, () => ({ status: 'skipped', count: 0 }))];
  assert.deepEqual(f.tasks().map(task => task.state.outcome.result), results);
  await f.agent.close();
  const harness = await Harness.open(await openNodeSqliteStorage(join(f.directory, 'session.sqlite')),
    { models: f.provider.models, registry: createRegistry(), onReport: () => {} }, ctx);
  try {
    for (const [index, task] of f.tasks().entries()) {
      const receipt = await harness.snapshot(AutomaticReceipt, `${task.input.conversationId}/${task.input.requestId}`, ctx);
      assert.deepEqual(receipt, { taskId: task.id, status: results[index]!.status });
    }
  } finally { await harness.close(ctx); }
  await f.reopen();
  assert.deepEqual(f.tasks().map(task => task.state.outcome.result), results);
  assert.equal(f.calls(), 4); // Terminal skips do not schedule another extraction or logical receipt.
  assert.deepEqual(await f.agent.memory.list(), []);
});

test('native automatic update reports one applied write and unchanged evidence reports zero', async t => {
  const f = await fixture(t);
  const id = (await f.agent.snapshot()).conversationId;
  await f.send(submission(id, 'I use Electron')); await f.settled(1);
  await f.send(submission(id, 'We have now switched to Tauri')); await f.settled(2);
  const records = await f.agent.memory.list();
  assert.equal(records.length, 1); assert.equal(records[0]!.revision, 2);
  await f.send(submission(id, 'We have now switched to Tauri')); await f.settled(3);
  assert.deepEqual(await f.agent.memory.list(), records);
  assert.deepEqual(f.tasks().map(task => task.state.outcome.result), [
    { status: 'applied', count: 1 }, { status: 'applied', count: 1 }, { status: 'skipped', count: 0 },
  ]);
});
