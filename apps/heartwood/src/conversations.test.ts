import { outcomes } from './fixtures/outcomes.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { Harness, defineDoc, createRegistry } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { SubmissionSchema } from '@wivyn/accord';
import { openAgent, type Agent } from './agent.js';
import { openAgent as openLegacyAgent } from './fixtures/legacy-agent.js';
import { providerFromEnvironment } from './provider.js';
import { readPending, writePending } from '../../desktop/src/pending.js';

async function until(check: () => Promise<boolean> | boolean) {
  for (let i = 0; i < 400; i++) { if (await check()) return; await pause(10); }
  assert.fail('Timed out waiting for actual Harness settlement');
}
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-conversations-'));
  let held = 'HOLD';
  const calls: { messages: { role: string; content: string }[]; tools?: { function: { name: string } }[] }[] = [];
  const server = createServer(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    const input = JSON.parse(body); calls.push(input);
    const last = input.messages.findLast((message: { role: string }) => message.role === 'user').content;
    if (last.includes(held)) return;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const chunk = (delta: unknown, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'multi', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    response.end(chunk({ role: 'assistant', content: `Answer: ${last}` }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const provider = providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'synthetic' });
  return { directory, provider, calls, release: () => { held = 'NEVER_HOLD'; }, async close() { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); await rm(directory, { recursive: true, force: true }); } };
}
const input = (conversationId: string, message: string, requestId = randomUUID()) => SubmissionSchema.parse({ schemaVersion: 1, conversationId, message, requestId });
async function answered(agent: Agent, id: string) {
  await until(async () => outcomes(await agent.snapshot(id)).every(item => item.outcome.status === 'answered'));
  return agent.snapshot(id);
}

test('native A/B/C isolation, independent work, scoped retries, archived metadata and all-conversation recovery', async () => {
  const f = await fixture();
  let agent = await openAgent({ dataDirectory: f.directory, provider: f.provider });
  try {
    const [a] = (await agent.listConversations()).conversations; assert.ok(a);
    const creationId = randomUUID();
    const [b, duplicate, c] = await Promise.all([agent.createConversation(creationId), agent.createConversation(creationId), agent.createConversation()]);
    assert.deepEqual(duplicate, b);
    assert.equal((await agent.listConversations()).conversations.length, 3);
    const requestId = randomUUID();
    const ai = input(a.conversationId, 'A HOLD', requestId);
    const bi = input(b.conversationId, 'B independent', requestId);
    const ci = input(c.conversationId, 'C isolated', requestId);
    await agent.submit(ai); await until(() => f.calls.length === 1);
    await Promise.all([agent.submit(bi), agent.submit(bi), agent.submit(ci)]);
    const bs = await answered(agent, b.conversationId); const cs = await answered(agent, c.conversationId);
    assert.equal(outcomes(await agent.snapshot(a.conversationId))[0]?.outcome.status, 'pending');
    assert.deepEqual(outcomes(bs)[0]?.outcome, { status: 'answered', answer: 'Answer: B independent' });
    assert.deepEqual(outcomes(cs)[0]?.outcome, { status: 'answered', answer: 'Answer: C isolated' });
    for (const call of f.calls) { assert.equal(call.messages.filter(item => item.role === 'user').length, 1); assert.deepEqual((call.tools ?? []).map(tool => tool.function.name).sort(), ['ask_owner', 'bash', 'edit', 'memory_read', 'memory_search', 'read', 'tool_call', 'tool_search', 'write']); }
    await assert.rejects(agent.submit({ ...bi, message: 'changed' }), /request_id_conflict/);
    await assert.rejects(agent.snapshot(randomUUID()), /unknown_conversation/);
    await assert.rejects(agent.submit(input(randomUUID(), 'Unknown')), /unknown_conversation/);
    await assert.rejects(agent.updateConversation({ action: 'rename', conversationId: b.conversationId, title: '  ' }));
    const renamed = await agent.updateConversation({ action: 'rename', conversationId: b.conversationId, title: '  B saved  ' });
    assert.equal(renamed.title, 'B saved'); assert.ok(renamed.updatedAt >= renamed.createdAt);
    await agent.pins.set({ conversationId: a.conversationId, pinned: true });
    await agent.updateConversation({ action: 'archive', conversationId: a.conversationId, archived: true });
    await agent.updateConversation({ action: 'archive', conversationId: b.conversationId, archived: true });
    await assert.rejects(agent.submit(input(b.conversationId, 'new while archived')), /conversation_archived/);
    await agent.submit(bi); // Existing admission remains retryable when archived.
    const list = await agent.listConversations();
    await agent.close();
    agent = await openAgent({ dataDirectory: f.directory, provider: providerFromEnvironment({}) });
    assert.deepEqual(await agent.listConversations(), list);
    assert.deepEqual(await agent.pins.read(), { revision: 1, conversationIds: [a.conversationId] });
    assert.deepEqual(await agent.createConversation(creationId), list.conversations.find(item => item.conversationId === creationId));
    assert.deepEqual(outcomes(await agent.snapshot(b.conversationId)), outcomes(bs));
    assert.deepEqual(outcomes(await agent.snapshot(c.conversationId)), outcomes(cs));
    assert.equal((await agent.snapshot(a.conversationId)).progress.state, 'awaiting_configuration');
    assert.equal(f.calls.length, 3);
    await agent.close(); f.release();
    agent = await openAgent({ dataDirectory: f.directory, provider: f.provider });
    const recovered = await answered(agent, a.conversationId);
    assert.deepEqual(outcomes(recovered)[0]?.outcome, { status: 'answered', answer: 'Answer: A HOLD' });
    assert.equal(f.calls.length, 4); // Only A replays; B/C committed results are reused.
    await agent.updateConversation({ action: 'archive', conversationId: b.conversationId, archived: false });
    await agent.submit(input(b.conversationId, 'B second'));
    await answered(agent, b.conversationId);
    assert.deepEqual(f.calls.at(-1)!.messages.filter(item => item.role === 'user').map(item => item.content), ['B independent', 'B second']);
    assert.doesNotMatch(JSON.stringify(await agent.snapshot(c.conversationId)), /A HOLD|B independent|B saved/);
    const restored = await agent.listConversations();
    await agent.close();
    agent = await openAgent({ dataDirectory: f.directory, provider: providerFromEnvironment({}) });
    assert.deepEqual(await agent.listConversations(), restored);
    assert.equal(restored.conversations.find(item => item.conversationId === b.conversationId)?.archived, false);
  } finally { await agent.close(); await f.close(); }
});

test('native A/B answers with a withheld client ACK close twice, release storage ownership and reopen without chat replay', { timeout: 15_000 }, async () => {
  const f = await fixture();
  let agent = await openAgent({ dataDirectory: f.directory, provider: f.provider });
  let releaseAck!: () => void;
  const ackGate = new Promise<void>(done => { releaseAck = done; });
  let withheld: Promise<unknown> | undefined;
  try {
    const a = (await agent.snapshot()).conversationId;
    const b = (await agent.createConversation()).conversationId;
    const ai = input(a, 'A waiting for ACK'), bi = input(b, 'B commits before A timeout');
    const journal = join(f.directory, 'desktop-pending.json');
    await writePending(journal, [ai]);
    let ackSettled = false;
    // The Engine commits normally. Only the client's admission reply is held,
    // matching the failing Electron journey's lost-ACK boundary, not model work.
    withheld = agent.submit(ai).then(async reply => { await ackGate; ackSettled = true; return reply; });
    await until(() => f.calls.some(call => call.messages.some(message => message.role === 'user' && message.content === ai.message)));
    await agent.submit(bi);
    const saved = [await answered(agent, a), await answered(agent, b)];
    assert.equal(ackSettled, false);
    assert.deepEqual(await readPending(journal), [ai]);
    for (const [index, request] of [ai, bi].entries()) {
      assert.deepEqual(outcomes(saved[index]!), [{ requestId: request.requestId, message: request.message, durable: true, outcome: { status: 'answered', answer: 'Answer: ' + request.message } }]);
    }
    const chatCalls = () => f.calls.filter(call => call.messages.some(message => message.role === 'user' && [ai.message, bi.message].includes(message.content)));
    assert.equal(chatCalls().length, 2);
    // Exercise the first full shutdown while A's client still lacks its reply.
    agent.proactive.seal();
    await agent.close();
    await assert.rejects(stat(join(f.directory, 'engine.lock')), { code: 'ENOENT' });
    assert.equal(ackSettled, false);
    releaseAck(); await withheld;
    // Default automatic memory remains enabled. Configured reopen, exact reads
    // and the second shutdown must not replay either committed chat request.
    agent = await openAgent({ dataDirectory: f.directory, provider: f.provider });
    for (const [index, id] of [a, b].entries()) assert.deepEqual(outcomes(await agent.snapshot(id)), outcomes(saved[index]!));
    assert.deepEqual(await readPending(journal), [ai]);
    agent.proactive.seal();
    await agent.close();
    await assert.rejects(stat(join(f.directory, 'engine.lock')), { code: 'ENOENT' });
    assert.equal(chatCalls().length, 2);
    const settledCalls = f.calls.length;
    agent = await openAgent({ dataDirectory: f.directory, provider: providerFromEnvironment({}) });
    for (const [index, id] of [a, b].entries()) assert.deepEqual(outcomes(await agent.snapshot(id)), outcomes(saved[index]!));
    await agent.close();
    await assert.rejects(stat(join(f.directory, 'engine.lock')), { code: 'ENOENT' });
    assert.equal(f.calls.length, settledCalls, 'keyless reads and close cannot dispatch any provider work');
  } finally {
    releaseAck(); await withheld;
    await agent.close(); await f.close();
  }
});

test('upgrade from pre-change root SQLite + legacy journal preserves exact UUID, order, answers and pending retry idempotently', async () => {
  const f = await fixture();
  let legacy = await openLegacyAgent({ dataDirectory: f.directory, provider: f.provider });
  let agent: Agent | undefined;
  try {
    const root = (await legacy.snapshot()).conversationId;
    const committed = input(root, 'Legacy committed'); await legacy.submit(committed);
    await until(async () => (await legacy.snapshot()).requests[0]?.outcome.status === 'answered');
    const pending = input(root, 'Legacy HOLD'); await legacy.submit(pending);
    await until(() => f.calls.length === 2);
    const absent = input(root, 'Legacy absent admission');
    const journal = join(f.directory, 'desktop-pending.json');
    await writeFile(journal, JSON.stringify(absent), { mode: 0o600 });
    const before = await legacy.snapshot(); await legacy.close();
    for (let n = 0; n < 2; n++) {
      agent = await openAgent({ dataDirectory: f.directory, provider: providerFromEnvironment({}) });
      assert.equal((await agent.listConversations()).conversations[0]?.conversationId, root);
      assert.deepEqual(await agent.pins.read(), { revision: 0, conversationIds: [] });
      assert.deepEqual(outcomes(await agent.snapshot()), before.requests);
      assert.deepEqual(await readPending(journal), [absent]);
      await agent.close(); agent = undefined;
    }
    agent = await openAgent({ dataDirectory: f.directory, provider: providerFromEnvironment({}) });
    await agent.pins.set({ conversationId: root, pinned: true });
    await agent.close();
    agent = await openAgent({ dataDirectory: f.directory, provider: providerFromEnvironment({}) });
    assert.deepEqual(await agent.pins.read(), { revision: 1, conversationIds: [root] });
    assert.deepEqual(outcomes(await agent.snapshot()), before.requests);
    assert.equal(f.calls.length, 2);
    await agent.close();
    f.release(); agent = await openAgent({ dataDirectory: f.directory, provider: f.provider });
    await agent.submit((await readPending(journal))[0]!); await agent.submit(absent);
    const result = await answered(agent, root);
    assert.deepEqual(outcomes(result).map(item => item.requestId), [committed.requestId, pending.requestId, absent.requestId]);
    assert.deepEqual(outcomes(result)[0], before.requests[0]);
    assert.equal(f.calls.length, 4);
    const other = await agent.createConversation();
    const second = input(other.conversationId, 'Other pending');
    await writePending(journal, [absent, second]);
    assert.deepEqual(await readPending(journal), [absent, second]);
    if (process.platform !== 'win32') assert.equal((await stat(journal)).mode & 0o777, 0o600);
    await assert.rejects(writePending(journal, [absent, { ...absent, requestId: randomUUID() as typeof absent.requestId }]));
    assert.deepEqual(await readPending(journal), [absent, second]);
    await writeFile(journal, '{broken'); await assert.rejects(readPending(journal));
    assert.equal(await readFile(journal, 'utf8'), '{broken');
  } finally { await agent?.close(); await legacy.close(); await f.close(); }
});

test('invalid persisted registry fails closed without replacing history or IDs', async () => {
  const f = await fixture();
  const agent = await openAgent({ dataDirectory: f.directory, provider: providerFromEnvironment({}) });
  const root = (await agent.snapshot()).conversationId;
  await agent.close();
  const token = defineDoc<{ conversations: [] }>({ kind: 'wivyn.conversations', version: 1, scope: 'session', initial: () => ({ conversations: [] }) });
  const harness = await Harness.open(await openNodeSqliteStorage(join(f.directory, 'rings.sqlite')), { models: providerFromEnvironment({}).models, registry: createRegistry() }, BACKGROUND_CONTEXT);
  await harness.commit(async tx => { (await tx.doc(token)).conversations = []; }, BACKGROUND_CONTEXT);
  await harness.close(BACKGROUND_CONTEXT);
  try {
    await assert.rejects(openAgent({ dataDirectory: f.directory, provider: providerFromEnvironment({}) }));
    const reopened = await Harness.open(await openNodeSqliteStorage(join(f.directory, 'rings.sqlite')), { models: providerFromEnvironment({}).models, registry: createRegistry() }, BACKGROUND_CONTEXT);
    assert.deepEqual(await reopened.snapshot(token, BACKGROUND_CONTEXT), { conversations: [] });
    const ledger = defineDoc<{ conversationId: string }>({ kind: 'wivyn.admissions', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ conversationId: '' }) });
    assert.equal((await reopened.snapshot(ledger, (await reopened.root(BACKGROUND_CONTEXT)).id, BACKGROUND_CONTEXT))?.conversationId, root);
    await reopened.close(BACKGROUND_CONTEXT);
  } finally { await f.close(); }
});

test('two independently pending native tasks recover across reopen, including archived work, without replaying committed C', async () => {
  const f = await fixture();
  let agent = await openAgent({ dataDirectory: f.directory, provider: f.provider });
  try {
    const a = (await agent.snapshot()).conversationId;
    const b = (await agent.createConversation()).conversationId;
    const c = (await agent.createConversation()).conversationId;
    const ai = input(a, 'A HOLD independently'); const bi = input(b, 'B HOLD independently');
    await Promise.all([agent.submit(ai), agent.submit(bi), agent.submit(input(c, 'C already committed'))]);
    const cs = await answered(agent, c); await until(() => f.calls.length === 3);
    await agent.updateConversation({ action: 'archive', conversationId: a, archived: true });
    await agent.close();
    agent = await openAgent({ dataDirectory: f.directory, provider: providerFromEnvironment({}) });
    for (const id of [a, b]) {
      const snapshot = await agent.snapshot(id);
      assert.equal(outcomes(snapshot)[0]?.outcome.status, 'pending');
      assert.equal(snapshot.progress.state, 'awaiting_configuration');
    }
    assert.equal(f.calls.length, 3); await agent.close(); f.release();
    agent = await openAgent({ dataDirectory: f.directory, provider: f.provider });
    await Promise.all([agent.submit(ai), agent.submit(bi)]);
    for (const [id, message] of [[a, ai.message], [b, bi.message]] as const) {
      const result = await answered(agent, id);
      assert.equal(outcomes(result).length, 1);
      assert.deepEqual(outcomes(result)[0]?.outcome, { status: 'answered', answer: `Answer: ${message}` });
    }
    assert.deepEqual(outcomes(await agent.snapshot(c)), outcomes(cs));
    assert.equal(f.calls.length, 5);
  } finally { await agent.close(); await f.close(); }
});

test('strict v1 HTTP stays root-only after native conversations are added privately', async () => {
  const { startEngine } = await import('./server.js');
  const f = await fixture();
  const agent = await openAgent({ dataDirectory: f.directory, provider: f.provider });
  const root = (await agent.snapshot()).conversationId;
  const second = await agent.createConversation();
  const server = await startEngine({ port: 0, agent });
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const url = `http://127.0.0.1:${address.port}`;
    const secondInput = input(second.conversationId, 'Private second conversation');
    const post = (body: unknown) => fetch(url + '/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const rejected = await post(secondInput);
    assert.equal(rejected.status, 404); assert.deepEqual(await rejected.json(), { error: 'unknown_conversation' });
    assert.equal((await fetch(url + '/conversations')).status, 404);
    assert.equal((await (await fetch(url + '/conversation')).json()).conversationId, root);
    assert.equal((await post(input(root, 'Root diagnostic'))).status, 202);
    await answered(agent, root);
    assert.deepEqual(outcomes(await agent.snapshot(second.conversationId)), []);
  } finally { await server.shutdown(); await agent.close(); await f.close(); }
});
