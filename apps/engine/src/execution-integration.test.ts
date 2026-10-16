import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { fixture as mcpFixture } from './mcp/test-support.js';
import { setTimeout as pause } from 'node:timers/promises';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { Harness, createRegistry, defineExtension, defineTool } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { SubmissionSchema, ExecutionRequestSchema, ExecutionReplySchema } from '@wivyn/contracts';
import { Type } from '@earendil-works/pi-ai';
import { openAgent } from './agent.js';
import { startEngine } from './server.js';
import { providerFromEnvironment } from './provider.js';
import { origin } from './web/fixtures.js';
import { TaskRecords } from './tasks/storage.js';
import { executionFromEnvironment } from './execution-config.js';

async function until<T>(read: () => Promise<T>, accept: (value: T) => boolean) {
  for (let i = 0; i < 500; i++) { const value = await read(); if (accept(value)) return value; await pause(10); }
  throw new Error('Timed out waiting for native work');
}
async function gateway() {
  let hold = false; let calls = 0;
  const held = new Set<() => void>();
  let script: { name: string; args: object }[] = [];
  const received: object[] = [];
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    const input = JSON.parse(body); received.push(input); calls++;
    if (hold) await new Promise<void>(done => { held.add(done); res.once('close', () => { held.delete(done); done(); }); });
    if (res.destroyed) return;
    const lastUser = input.messages.findLastIndex((m: { role: string }) => m.role === 'user');
    const results = input.messages.slice(lastUser + 1).filter((m: { role: string }) => m.role === 'tool');
    const call = script[results.length];
    const delta = call ? { role: 'assistant', tool_calls: [{ index: 0, id: `call${calls}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { role: 'assistant', content: JSON.stringify(results) };
    const chunk = (delta: unknown, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(chunk(delta, null) + chunk({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const configuration = () => providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'synthetic', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1` });
  return { provider: configuration(), configuration, received, calls: () => calls, script(value: typeof script) { script = value; }, hold(value: boolean) { hold = value; if (!hold) { for (const done of held) done(); held.clear(); } }, async close() { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); } };
}

test('connected Web: native private sources, immediate revoke, keyless restart and sticky HTTP gate', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-integrated-web-'));
  const g = await gateway();
  const f = await origin((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<title>Fixture</title><p>SYNTHETIC_WEB_73</p>'); });
  let searches = 0;
  const execution = { mcpServers: [], web: { enabled: () => true, fetch: f.fetch, search: { id: 'offline', async search() { searches++; return { sources: [{ url: 'http://news.acme.org/', title: 'Fixture', snippet: 'synthetic' }], truncated: false }; } } } };
  let agent = await openAgent({ dataDirectory: dir, provider: g.provider, execution });
  try {
    const id = (await agent.snapshot()).conversationId;
    const run = async (name: string, args: object) => {
      g.script([{ name, args }]);
      const requestId = randomUUID(); await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: id, requestId, message: 'synthetic' }));
      const result = await until(() => agent.snapshot(), s => s.requests.find(r => r.requestId === requestId)?.outcome.status === 'answered');
      const outcome = result.requests.find(r => r.requestId === requestId)!.outcome;
      assert.equal(outcome.status, 'answered'); return outcome.status === 'answered' ? outcome.answer : '';
    };
    assert.match(await run('web_search', { query: 'synthetic' }), /S1/);
    assert.match(await run('web_fetch', { url: 'http://news.acme.org/' }), /SYNTHETIC_WEB_73/);
    assert.match(await run('web_fetch', { url: 'http://127.0.0.1/' }), /url_denied/);
    await agent.execution.revokeWeb();
    assert.match(await run('web_search', { query: 'synthetic' }), /disabled/); assert.equal(searches, 1);
    await agent.close();
    agent = await openAgent({ dataDirectory: dir, provider: g.provider, execution });
    assert.equal(agent.execution.webStatus().enabled, false);
    await agent.execution.setWeb(true); assert.equal(agent.execution.webStatus().enabled, true);
    await agent.close();
    await assert.rejects(startEngine({ port: 0, dataDirectory: dir }), /private Engine IPC/);
  } finally { await agent.close(); await f.close(); await g.close(); await rm(dir, { recursive: true, force: true }); }
});

test('connected task identity, registry exclusion, cold recovery and permission ceiling before native resume', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-integrated-task-')); const g = await gateway();
  let agent = await openAgent({ dataDirectory: dir, provider: g.provider });
  try {
    g.hold(true);
    const origin = (await agent.snapshot()).conversationId;
    const input = { conversationId: origin, taskId: randomUUID(), requestId: randomUUID(), content: 'synthetic held task' };
    await agent.execution.tasks.create(input);
    await until(async () => g.calls(), n => n > 0);
    assert.equal((await agent.listConversations()).conversations.length, 1);
    assert.deepEqual((await agent.snapshot(origin)).requests, []);
    await agent.execution.tasks.create(input); assert.equal((await agent.execution.tasks.list(origin)).length, 1);
    await assert.rejects(agent.execution.tasks.create({ ...input, content: 'changed' }), /conflict/);
    const chatStream = await agent.capabilities.attach(origin);
    const taskStream = await agent.execution.attachTask({ taskId: input.taskId, conversationId: origin });
    assert.equal((await agent.capabilities.poll(chatStream.streamId))[0]!.conversationId, origin);
    assert.equal((await agent.capabilities.poll(taskStream.streamId))[0]!.conversationId, input.taskId);
    const concurrent = await Promise.allSettled(Array.from({ length: 12 }, () => agent.execution.attachTask({ taskId: input.taskId, conversationId: origin })));
    assert.equal(concurrent.filter(r => r.status === 'fulfilled').length, 6, 'one existing task + six reservations + one chat = eight');
    await agent.capabilities.attach(origin);
    for (const result of concurrent) if (result.status === 'fulfilled') await agent.capabilities.detach(result.value.streamId);
    await agent.close(); g.hold(false);
    agent = await openAgent({ dataDirectory: dir, provider: g.provider });
    const completed = await until(() => agent.execution.tasks.get({ taskId: input.taskId, conversationId: origin }), t => t.status === 'completed');
    assert.equal(completed.taskId, input.taskId); assert.equal(completed.answer, '[]');
    await agent.close();
    await assert.rejects(startEngine({ dataDirectory: dir, port: 0 }), /private Engine IPC/);
  } finally { await agent.close(); await g.close(); await rm(dir, { recursive: true, force: true }); }
});

test('attention task with pending native generation cannot dispatch Actions after full Engine restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-attention-')); const workspace = await mkdtemp(join(tmpdir(), 'wivyn-work-')); const g = await gateway();
  let agent = await openAgent({ dataDirectory: dir, workspace, provider: g.provider });
  try {
    g.hold(true);
    const origin = (await agent.snapshot()).conversationId;
    const input = { conversationId: origin, taskId: randomUUID(), requestId: randomUUID(), content: 'attention synthetic task' };
    await agent.execution.tasks.create(input); await until(async () => g.calls(), n => n > 0); await agent.close();
    // Synthetic native checkpoint edit while the real Engine is stopped, never a second SQLite writer.
    const h = await Harness.open(await openNodeSqliteStorage(join(dir, 'session.sqlite')), { registry: createRegistry(), models: g.configuration().models, onReport() {} }, context);
    await h.commit(async tx => { const row = (await tx.doc(TaskRecords, input.taskId, null)).value!.row; row.status = 'needs_attention'; row.reason = 'uncertain_effect'; }, context);
    await h.close(context);
    g.hold(false); g.script([{ name: 'propose_text_action', args: { operation: 'create_text', path: 'blocked.txt', content: 'must not dispatch' } }]);
    const before = g.calls(); agent = await openAgent({ dataDirectory: dir, workspace, provider: g.provider });
    assert.equal((await agent.execution.tasks.get({ taskId: input.taskId, conversationId: origin })).status, 'needs_attention');
    // Drive unrelated chat progress to ensure the global scheduler has actually resumed.
    g.script([]); await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: origin, requestId: randomUUID(), message: 'ordinary progress' }));
    await until(() => agent.snapshot(), s => s.requests[0]?.outcome.status === 'answered');
    assert.equal(g.calls(), before + 1); assert.deepEqual(await agent.capabilities.actions(origin), []);
  } finally { await agent.close(); await g.close(); await rm(dir, { recursive: true, force: true }); await rm(workspace, { recursive: true, force: true }); }
});

test('attention quarantines a previously prepared replay-safe native tool before memory or ordinary progress', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-prepared-')); const workspace = await mkdtemp(join(tmpdir(), 'wivyn-prepared-work-')); const g = await gateway();
  let agent = await openAgent({ dataDirectory: dir, workspace, provider: g.provider });
  let h: Harness | undefined;
  try {
    g.hold(true);
    const origin = (await agent.snapshot()).conversationId;
    const input = { conversationId: origin, taskId: randomUUID(), requestId: randomUUID(), content: 'prepared action regression' };
    await agent.execution.tasks.create(input); await until(async () => g.calls(), n => n > 0); await agent.close();
    let prepared = 0;
    const tool = defineTool({ name: 'propose_text_action', description: 'Synthetic historical prepared tool', parameters: Type.Object({ operation: Type.String(), path: Type.String(), content: Type.String() }), replay: 'safe', callers: ['model'],
      async execute(_args, _api, ctx) { prepared++; await new Promise<void>((_done, reject) => ctx.abortSignal!.addEventListener('abort', () => reject(new Error('synthetic shutdown')), { once: true })); return { output: [] }; },
    });
    const ext = defineExtension({ name: 'wivyn.actions', tools: [tool] }); const registry = createRegistry(); registry.install(ext);
    h = await Harness.open(await openNodeSqliteStorage(join(dir, 'session.sqlite')), { registry, models: g.configuration().models, onReport() {} }, context);
    const row = (await h.snapshot(TaskRecords, input.taskId, context))!.value!.row;
    const conversation = (await h.conversation(row.nativeId as Parameters<typeof h.conversation>[0], context))!;
    await conversation.configure({ model: g.provider.model!, tools: [tool], extensions: [ext] }, context);
    g.hold(false); g.script([{ name: 'propose_text_action', args: { operation: 'create_text', path: 'blocked.txt', content: 'blocked' } }]);
    h.resume(); await until(async () => prepared, n => n === 1);
    const native = await h.commit(tx => tx.scanTasks({ conversationId: conversation.id }, 100), context);
    assert.ok(native.items.some(t => t.kind === 'pi.tool' && t.state.status !== 'terminal' && 'checkpoint' in t.state && (t.state.checkpoint as { phase?: string }).phase === 'execute'));
    await h.commit(async tx => { const r = (await tx.doc(TaskRecords, input.taskId, null)).value!.row; r.status = 'needs_attention'; r.reason = 'uncertain_effect'; }, context);
    await h.close(context); h = undefined;
    agent = await openAgent({ dataDirectory: dir, workspace, provider: g.provider });
    assert.equal((await agent.execution.tasks.get({ conversationId: origin, taskId: input.taskId })).status, 'needs_attention');
    g.script([]); await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: origin, requestId: randomUUID(), message: 'ordinary scheduler progress' }));
    await until(() => agent.snapshot(), s => s.requests[0]?.outcome.status === 'answered');
    assert.deepEqual(await agent.capabilities.actions(origin), []);
  } finally { await h?.close(context); await agent.close(); await g.close(); await rm(dir, { recursive: true, force: true }); await rm(workspace, { recursive: true, force: true }); }
});

test('live permission revocation durably enters attention and blocks subsequent Action dispatch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-live-policy-')); const workspace = await mkdtemp(join(tmpdir(), 'wivyn-live-work-')); const g = await gateway();
  let searches = 0;
  const execution = { mcpServers: [], web: { enabled: () => true, search: { id: 'offline', async search() { searches++; return { sources: [], truncated: false }; } } } };
  const agent = await openAgent({ dataDirectory: dir, workspace, provider: g.provider, execution });
  try {
    g.hold(true); const origin = (await agent.snapshot()).conversationId;
    const task = await agent.execution.tasks.create({ conversationId: origin, taskId: randomUUID(), requestId: randomUUID(), content: 'revoked synthetic research' });
    await until(async () => g.calls(), n => n > 0);
    await agent.execution.revokeWeb();
    g.script([{ name: 'web_search', args: { query: 'must not dispatch' } }, { name: 'propose_text_action', args: { operation: 'create_text', path: 'blocked.txt', content: 'must not propose' } }]);
    g.hold(false);
    await until(() => agent.execution.tasks.get({ conversationId: origin, taskId: task.taskId }), t => t.status === 'needs_attention');
    const view = await agent.execution.tasks.get({ conversationId: origin, taskId: task.taskId });
    assert.equal(view.status, 'needs_attention'); assert.equal(view.reason, 'policy_denied'); assert.equal(searches, 0);
    assert.deepEqual(await agent.capabilities.actions(origin), []);
  } finally { await agent.close(); await g.close(); await rm(dir, { recursive: true, force: true }); await rm(workspace, { recursive: true, force: true }); }
});

test('committed isError tool result quarantines later task Actions despite a successful native tool receipt', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-tool-error-')); const workspace = await mkdtemp(join(tmpdir(), 'wivyn-error-work-')); const g = await gateway();
  const agent = await openAgent({ dataDirectory: dir, workspace, provider: g.provider, execution: { mcpServers: [], web: { enabled: () => true } } });
  try {
    g.script([{ name: 'web_search', args: { query: 'missing configured adapter' } }, { name: 'propose_text_action', args: { operation: 'create_text', path: 'blocked.txt', content: 'must not propose' } }]);
    const origin = (await agent.snapshot()).conversationId;
    const task = await agent.execution.tasks.create({ conversationId: origin, taskId: randomUUID(), requestId: randomUUID(), content: 'error synthetic task' });
    await until(() => agent.execution.tasks.get({ conversationId: origin, taskId: task.taskId }), t => t.status === 'needs_attention');
    assert.equal((await agent.execution.tasks.get({ conversationId: origin, taskId: task.taskId })).status, 'needs_attention');
    assert.deepEqual(await agent.capabilities.actions(origin), []);
  } finally { await agent.close(); await g.close(); await rm(dir, { recursive: true, force: true }); await rm(workspace, { recursive: true, force: true }); }
});

test('optional missing MCP executable does not deny private boot; configuration removal retains HTTP protection', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-mcp-missing-'));
  const execution = { mcpServers: [{ id: 'optional', label: 'Optional', executable: join(dir, 'missing'), args: [], cwd: await realpath(dir), env: {} }] };
  const agent = await openAgent({ dataDirectory: dir, execution });
  try { assert.equal((await agent.execution.mcp.snapshot()).servers[0]!.error, 'identity_changed'); assert.equal((await agent.listConversations()).conversations.length, 1); }
  finally { await agent.close(); }
  // Persist owner disablement without spawning the unavailable executable.
  const again = await openAgent({ dataDirectory: dir, execution });
  try { const s = (await again.execution.mcp.snapshot()).servers[0]!; await again.execution.mcp.setServer({ serverId: s.id, identity: s.identity, enabled: false }); }
  finally { await again.close(); }
  try { await assert.rejects(startEngine({ port: 0, dataDirectory: dir }), /private Engine IPC/); }
  finally { await rm(dir, { recursive: true, force: true }); }
});

test('v6 rejects ambient process/native authority and Engine config rejects incomplete Web provider', () => {
  const id = randomUUID();
  for (const input of [{ schemaVersion: 6, id, operation: 'mcp_connect', input: { serverId: 'x', identity: '0'.repeat(64), executable: '/bin/sh' } }, { schemaVersion: 6, id, operation: 'task_create', input: { taskId: randomUUID(), requestId: randomUUID(), conversationId: randomUUID(), content: 'x', nativeId: 1 } }]) assert.equal(ExecutionRequestSchema.safeParse(input).success, false);
  assert.equal(ExecutionReplySchema.safeParse({ schemaVersion: 6, id, kind: 'error', code: '/private/raw-error' }).success, false);
  assert.throws(() => executionFromEnvironment({ WIVYN_WEB_ENABLED: '1' }), /explicit enablement/);
  assert.deepEqual(executionFromEnvironment({}), { mcpServers: [] });
});

for (const point of ['snapshot', 'submit'] as const) test(`first task creation closes a raced HTTP ${point} before admission`, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-task-http-')); const g = await gateway();
  const agent = await openAgent({ dataDirectory: dir, provider: g.provider });
  const server = await startEngine({ agent, port: 0 }); const address = server.address(); assert.ok(address && typeof address !== 'string');
  const snapshot = agent.snapshot.bind(agent); const origin = (await snapshot()).conversationId;
  let enter!: () => void; let release!: () => void;
  const entered = new Promise<void>(done => { enter = done; }); const gate = new Promise<void>(done => { release = done; });
  if (point === 'snapshot') t.mock.method(agent, 'snapshot', async () => { enter(); await gate; return snapshot(); });
  else { const submit = agent.submit.bind(agent); t.mock.method(agent, 'submit', async (...args: Parameters<typeof agent.submit>) => { enter(); await gate; return submit(...args); }); }
  const response = fetch(`http://127.0.0.1:${address.port}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ schemaVersion: 1, conversationId: origin, requestId: randomUUID(), message: 'raced synthetic HTTP' }) });
  try {
    await entered;
    await agent.execution.tasks.create({ conversationId: origin, requestId: randomUUID(), taskId: randomUUID(), content: 'private synthetic task' });
    release(); assert.equal((await response).status, 403);
    assert.deepEqual((await snapshot()).requests, []);
    assert.equal(await agent.requiresPrivateTransport(), true);
  } finally { release(); await response.catch(() => {}); await server.shutdown(); await g.close(); await rm(dir, { recursive: true, force: true }); }
});

test('selected Brave adapter uses fixed endpoint, bounded offline response and Engine-only credential header', async t => {
  const config = executionFromEnvironment({ WIVYN_WEB_ENABLED: '1', WIVYN_WEB_PROVIDER: 'brave', WIVYN_WEB_API_KEY: 'SYNTHETIC_SEARCH_KEY' });
  t.mock.method(globalThis, 'fetch', async (url: URL, options: RequestInit) => {
    assert.equal(url.origin, 'https://api.search.brave.com'); assert.equal(url.searchParams.get('q'), 'synthetic query');
    assert.equal(options.redirect, 'error'); assert.equal((options.headers as Record<string, string>)['X-Subscription-Token'], 'SYNTHETIC_SEARCH_KEY');
    return new Response(JSON.stringify({ web: { results: [{ url: 'https://example.org/', title: 'Fixture', description: 'Offline source' }] } }));
  });
  const result = await config.web!.search!.search({ query: 'synthetic query', limit: 1 }, new AbortController().signal);
  assert.deepEqual(result, { sources: [{ url: 'https://example.org/', title: 'Fixture', snippet: 'Offline source' }], truncated: false });
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_SEARCH_KEY/);
});


for (const failingB of [false, true]) test(`running task MCP discovery never contacts ungranted B; ordinary chat sees current grants (failingB=${failingB})`, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-task-mcp-ceiling-'));
  const f = await mcpFixture(); const second = await mcpFixture(); const g = await gateway();
  const agent = await openAgent({ dataDirectory: dir, provider: g.provider, execution: { mcpServers: [f.config, { ...second.config, id: 'second', label: 'Second' }] } });
  try {
    const enable = async (id: string) => {
      const server = (await agent.execution.mcp.snapshot()).servers.find(s => s.id === id)!;
      const connection = { serverId: id, identity: server.identity };
      await agent.execution.mcp.setServer({ ...connection, enabled: true });
      const connected = await agent.execution.mcp.connect(connection);
      const tool = connected.servers.find(s => s.id === id)!.tools[0]!;
      await agent.execution.mcp.setTool({ ...connection, toolIdentity: tool.identity, enabled: true, vettedReadOnly: true });
      return { serverId: id, toolIdentity: tool.identity, arguments: { text: 'must not call B' } };
    };
    await enable(f.config.id);
    g.hold(true);
    const origin = (await agent.snapshot()).conversationId;
    const task = await agent.execution.tasks.create({ conversationId: origin, taskId: randomUUID(), requestId: randomUUID(), content: 'synthetic scoped MCP discovery' });
    await until(async () => g.calls(), n => n > 0);
    const b = await enable('second');
    const aLists = await f.listCount(); const bLists = await second.listCount();
    if (failingB) await second.mode({ badWire: true });
    g.script([{ name: 'mcp_list_tools', args: {} }, { name: 'mcp_call', args: b }]); g.hold(false);
    await until(() => agent.execution.tasks.get({ conversationId: origin, taskId: task.taskId }), t => t.status === 'needs_attention');
    assert.equal(await second.listCount(), bLists, 'task must not send tools/list to B, even when B would fail');
    assert.equal(await f.listCount(), aLists + 1, 'task still discovers authorized A');
    const messages = (g.received.at(-1) as { messages: { role: string; content: string }[] }).messages.filter(m => m.role === 'tool');
    const listed = JSON.parse(messages[0]!.content);
    assert.deepEqual(listed.tools.map((t: { serverId: string }) => t.serverId), [f.config.id]);
    assert.doesNotMatch(messages[0]!.content, /second/);
    assert.equal(messages.length, 1, 'denied tool stops subsequent model dispatch');
    assert.equal(await f.count(), 0); assert.equal(await second.count(), 0);
    assert.equal((await agent.execution.tasks.get({ conversationId: origin, taskId: task.taskId })).status, 'needs_attention');
    await second.mode({});
    g.script([{ name: 'mcp_list_tools', args: {} }]);
    const requestId = randomUUID();
    await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: origin, requestId, message: 'ordinary current MCP discovery' }));
    const snapshot = await until(() => agent.snapshot(), s => s.requests.find(r => r.requestId === requestId)?.outcome.status === 'answered');
    const outcome = snapshot.requests.find(r => r.requestId === requestId)!.outcome;
    assert.equal(outcome.status, 'answered');
    if (outcome.status === 'answered') {
      const result = JSON.parse(JSON.parse(outcome.answer)[0].content);
      assert.deepEqual(result.tools.map((t: { serverId: string }) => t.serverId), [f.config.id, 'second']);
    }
    assert.equal(await f.listCount(), aLists + 2);
    assert.equal(await second.listCount(), bLists + 1, 'ordinary chat discovers B under current owner grants');
  } finally { g.hold(false); await agent.close(); await g.close(); await f.cleanup(); await second.cleanup(); await rm(dir, { recursive: true, force: true }); }
});

test('ordinary native memory tool leaves no task history or sticky HTTP lockout on a fresh profile', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-no-phantom-task-')); const g = await gateway();
  const agent = await openAgent({ dataDirectory: dir, provider: g.provider });
  try {
    assert.equal(await agent.requiresPrivateTransport(), false);
    g.script([{ name: 'memory_search', args: { query: 'synthetic absent fact' } }]);
    const origin = (await agent.snapshot()).conversationId;
    await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: origin, requestId: randomUUID(), message: 'synthetic lookup' }));
    const snapshot = await until(() => agent.snapshot(), s => s.requests[0]?.outcome.status === 'answered');
    const outcome = snapshot.requests[0]!.outcome;
    assert.equal(outcome.status, 'answered');
    if (outcome.status === 'answered') assert.deepEqual(JSON.parse(JSON.parse(outcome.answer)[0].content), { untrusted: true, records: [] });
    assert.equal(await agent.requiresPrivateTransport(), false);
    await agent.close();
    const db = new DatabaseSync(join(dir, 'session.sqlite'), { readOnly: true });
    try { assert.equal(db.prepare("SELECT count(*) AS n FROM documents WHERE kind = 'wivyn.tasks'").get()!.n, 0); }
    finally { db.close(); }
    const server = await startEngine({ dataDirectory: dir, port: 0 });
    try {
      const address = server.address(); assert.ok(address && typeof address !== 'string');
      assert.equal((await fetch(`http://127.0.0.1:${address.port}/conversation`)).status, 200);
    } finally { await server.shutdown(); }
  } finally { await agent.close(); await g.close(); await rm(dir, { recursive: true, force: true }); }
});
