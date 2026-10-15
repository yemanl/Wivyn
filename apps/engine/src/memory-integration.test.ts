import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdmissionError, openAgent, PrivateTransportRequiredError } from './agent.js';
import { SubmissionSchema } from '@wivyn/contracts';
import { createServer } from 'node:http';
import { startEngine } from './server.js';
import { providerFromEnvironment } from './provider.js';

const provider = () => providerFromEnvironment({});
const payload = () => ({ id: randomUUID(), category: 'decision' as const, scope: { kind: 'project' as const, projectKey: ' Wivyn ' }, text: ' Wivyn uses Pi Durable and TypeScript. ', source: { kind: 'manual' as const } });

test('keyless Engine memory validates registered provenance, retry identity, revisions and sticky privacy after reopen', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-memory-agent-'));
  let agent = await openAgent({ dataDirectory: directory, provider: provider() });
  try {
    assert.equal(await agent.requiresPrivateTransport(), false);
    const a = (await agent.listConversations()).conversations[0]!;
    const b = await agent.createConversation();
    const input = { ...payload(), source: { kind: 'manual' as const, conversationId: b.conversationId } };
    await assert.rejects(agent.memory.create({ ...payload(), source: { kind: 'manual', conversationId: randomUUID() } }), { code: 'unknown_conversation' });
    assert.equal(await agent.requiresPrivateTransport(), false);
    const saved = await agent.memory.create(input);
    assert.equal(saved.source.conversationId, b.conversationId);
    assert.deepEqual(saved.scope, { kind: 'project', projectKey: 'Wivyn' });
    assert.deepEqual(await agent.memory.create(input), saved);
    await assert.rejects(agent.memory.create({ ...input, text: 'different' }), { code: 'conflict' });
    assert.equal(await agent.requiresPrivateTransport(), true);
    assert.equal((await agent.snapshot(a.conversationId)).requests.length, 0);
    assert.equal((await agent.snapshot(b.conversationId)).requests.length, 0);
    const edits = await Promise.allSettled([1, 2].map(n => agent.memory.update({ id: saved.id, expectedRevision: 1, patch: { text: `Wivyn updated ${n}` } })));
    assert.equal(edits.filter(item => item.status === 'fulfilled').length, 1);
    assert.equal((await agent.memory.get(saved.id))?.revision, 2);
    await assert.rejects(agent.memory.remove({ id: saved.id, expectedRevision: 1 }), { code: 'conflict' });
    await agent.memory.remove({ id: saved.id, expectedRevision: 2 });
    assert.equal(await agent.memory.get(saved.id), null);
    assert.equal(await agent.requiresPrivateTransport(), true);
    await agent.close();
    await assert.rejects(openAgent({ dataDirectory: directory, provider: provider(), transport: 'http' }), PrivateTransportRequiredError);
    agent = await openAgent({ dataDirectory: directory, provider: provider() });
    assert.deepEqual(await agent.memory.list(), []);
    assert.equal(await agent.requiresPrivateTransport(), true);
    // Supplied Agent must be checked now, not against its initial empty-store state.
    await assert.rejects(startEngine({ agent, port: 0 }), PrivateTransportRequiredError);
  } finally { await agent.close(); await rm(directory, { recursive: true, force: true }); }
});

test('HTTP adapter checks memory gained after startup on every request and after deletion', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-memory-http-'));
  const agent = await openAgent({ dataDirectory: directory, provider: provider() });
  const server = await startEngine({ agent, port: 0 });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}`;
  try {
    assert.equal((await fetch(url + '/conversation')).status, 200);
    const saved = await agent.memory.create(payload());
    for (const path of ['/health', '/conversation', '/memory']) {
      const reply = await fetch(url + path);
      assert.equal(reply.status, 403);
      assert.deepEqual(await reply.json(), { error: 'private_transport_required' });
    }
    await agent.memory.remove({ id: saved.id, expectedRevision: 1 });
    assert.equal((await fetch(url + '/conversation')).status, 403);
  } finally { await server.shutdown(); await rm(directory, { recursive: true, force: true }); }
});

test('HTTP-mode Agent cannot gain memory through its management port', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-memory-http-write-'));
  const agent = await openAgent({ dataDirectory: directory, provider: provider(), transport: 'http' });
  try { await assert.rejects(agent.memory.create(payload()), PrivateTransportRequiredError); }
  finally { await agent.close(); await rm(directory, { recursive: true, force: true }); }
});

test('corrupt memory blocks both private and HTTP startup without overwriting the native document', async () => {
  const { Harness, createRegistry, defineDoc } = await import('@earendil-works/pi-durable');
  const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
  const { BACKGROUND_CONTEXT: ctx } = await import('@earendil-works/chord/context');
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-memory-corrupt-'));
  const corrupt = defineDoc({ kind: 'wivyn.memory.store', version: 1, scope: 'session', initial: () => ({ entries: [] }) });
  const open = () => openNodeSqliteStorage(join(directory, 'session.sqlite')).then(storage => Harness.open(storage, { models: provider().models, registry: createRegistry(), onReport: () => {} }, ctx));
  let harness = await open();
  try {
    await harness.commit(async tx => { await tx.doc(corrupt); }, ctx);
    await harness.close(ctx);
    for (const transport of ['private', 'http'] as const) await assert.rejects(openAgent({ dataDirectory: directory, provider: provider(), transport }), { code: 'corrupt_store' });
    harness = await open();
    assert.deepEqual(await harness.snapshot(corrupt, ctx), { entries: [] });
  } finally { await harness.close(ctx); await rm(directory, { recursive: true, force: true }); }
});

test('ever-memory HTTP rejection happens before pending native model work resumes', async () => {
  const { createServer } = await import('node:http');
  const { SubmissionSchema } = await import('@wivyn/contracts');
  const { setTimeout: pause } = await import('node:timers/promises');
  let calls = 0;
  const gateway = createServer(async (request, _response) => { for await (const _chunk of request) { /* Drain the synthetic request. */ } calls++; });
  await new Promise<void>(done => gateway.listen(0, '127.0.0.1', done));
  const address = gateway.address(); assert.ok(address && typeof address !== 'string');
  const configured = providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'offline-fixture-key' });
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-memory-pending-'));
  const agent = await openAgent({ dataDirectory: directory, provider: configured });
  try {
    const conversationId = (await agent.snapshot()).conversationId;
    const saved = await agent.memory.create(payload());
    await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, requestId: randomUUID(), conversationId, message: 'Synthetic pending memory-bearing context' }));
    for (let i = 0; calls === 0 && i < 500; i++) await pause(10);
    assert.equal(calls, 1);
    await agent.memory.remove({ id: saved.id, expectedRevision: 1 });
    await agent.close();
    await assert.rejects(openAgent({ dataDirectory: directory, provider: configured, transport: 'http' }), PrivateTransportRequiredError);
    assert.equal(calls, 1);
  } finally {
    await agent.close(); gateway.closeAllConnections();
    await new Promise<void>(done => gateway.close(() => done()));
    await rm(directory, { recursive: true, force: true });
  }
});

for (const gatePoint of ['snapshot', 'submit'] as const) test(`HTTP admission rejects first memory saved during ${gatePoint}`, { timeout: 15_000 }, async t => {
  let calls = 0;
  const gateway = createServer((_request, response) => { calls++; response.writeHead(500).end(); });
  await new Promise<void>(done => gateway.listen(0, '127.0.0.1', done));
  const address = gateway.address(); assert.ok(address && typeof address !== 'string');
  const configured = providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'offline-fixture-key' });
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-memory-http-race-'));
  let agent = await openAgent({ dataDirectory: directory, provider: configured });
  const server = await startEngine({ agent, port: 0 });
  const listener = server.address(); assert.ok(listener && typeof listener !== 'string');
  const snapshot = agent.snapshot.bind(agent);
  const input = SubmissionSchema.parse({ schemaVersion: 1, conversationId: (await snapshot()).conversationId, requestId: randomUUID(), message: 'Synthetic raced HTTP admission' });
  let entered!: () => void;
  let release!: () => void;
  const paused = new Promise<void>(done => { entered = done; });
  const gate = new Promise<void>(done => { release = done; });
  if (gatePoint === 'snapshot') t.mock.method(agent, 'snapshot', async () => { entered(); await gate; return snapshot(); });
  else {
    const submit = agent.submit.bind(agent);
    t.mock.method(agent, 'submit', async (...args: Parameters<typeof agent.submit>) => { entered(); await gate; return submit(...args); });
  }
  const request = fetch(`http://127.0.0.1:${listener.port}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  try {
    await paused;
    assert.equal(await agent.requiresPrivateTransport(), false);
    const saved = await agent.memory.create(payload());
    release();
    const reply = await request;
    assert.equal(reply.status, 403);
    assert.deepEqual(await reply.json(), { error: 'private_transport_required' });
    assert.deepEqual((await snapshot()).requests, []);
    assert.equal(calls, 0);
    assert.ok(saved.source.kind === 'manual');
    assert.deepEqual(await agent.memory.create({ id: saved.id, category: saved.category, scope: saved.scope, text: saved.text, source: saved.source }), saved);
    // Private admission remains usable, while even HTTP retries must obey sticky privacy.
    await agent.submit(input);
    await agent.memory.remove({ id: saved.id, expectedRevision: 1 });
    await assert.rejects(agent.submit(input, 'http'), error => error instanceof AdmissionError && error.status === 403 && error.code === 'private_transport_required');
    await server.shutdown();
    agent = await openAgent({ dataDirectory: directory, provider: provider() });
    assert.equal((await agent.snapshot()).requests.length, 1);
    assert.equal((await agent.snapshot()).requests[0]?.requestId, input.requestId);
    assert.equal(await agent.requiresPrivateTransport(), true);
  } finally {
    release(); await request.catch(() => {});
    if (server.listening) await server.shutdown();
    await agent.close(); gateway.closeAllConnections();
    await new Promise<void>(done => gateway.close(() => done()));
    await rm(directory, { recursive: true, force: true });
  }
});
