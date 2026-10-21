import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, rm, readFile, access, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Harness } from '@earendil-works/pi-durable';
import { createServer } from 'node:http';
import { setTimeout as pause } from 'node:timers/promises';
import { SubmissionSchema, DEFAULT_EXECUTION_BUDGET, ProactiveRequestSchema } from '@wivyn/contracts';
import { openAgent } from './agent.js';
import { providerFromEnvironment } from './provider.js';
import { startEngine } from './server.js';
import { proactiveRequest } from './proactive.js';
import type { ProactiveClient, InboxItem, TaskResult, ActionResult } from '@wivyn/contracts';
import { createManualConfiguration } from '../../renderer/src/features/tasks/manual-configuration.js';
import { createAttentionSession, createTaskDetail } from '../../renderer/src/features/tasks/attention-controller.js';

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  for (let i = 0; i < 1000; i++) { const value = await read(); if (done(value)) return value; await pause(10); }
  throw new Error('Native integration did not settle');
}
async function fixture(execution?: NonNullable<Parameters<typeof openAgent>[0]>['execution'], workspace?: string) {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-proactive-'));
  let sends = 0; let retry = false; let denied = 0;
  let gateReturned: (() => void) | undefined;
  const requests: { messages: { role: string; content?: unknown; tool_call_id?: string }[]; tools?: { function: { name: string } }[] }[] = [];
  let repeatTool = false;
  let proposal: object | undefined;
  let nativeTool: string | undefined;
  let nativeArgs: object = { query: 'synthetic' };
  let responded = () => {};
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    const input = JSON.parse(body); requests.push(input); sends++;
    if (retry) { retry = false; res.writeHead(503, { 'retry-after-ms': '1' }); res.end('synthetic retry'); return; }
    const tool = proposal && !input.messages.some((m: { role: string }) => m.role === 'tool');
    const actualTool = nativeTool && (repeatTool || !input.messages.some((m: { role: string }) => m.role === 'tool'));
    const delta = actualTool ? { role: 'assistant', tool_calls: [{ index: 0, id: `physical-tool-${sends}`, type: 'function', function: { name: nativeTool, arguments: JSON.stringify(nativeArgs) } }] } : tool ? { role: 'assistant', tool_calls: [{ index: 0, id: 'propose1', type: 'function', function: { name: 'propose_routine', arguments: JSON.stringify(proposal) } }] } : { role: 'assistant', content: 'SYNTHETIC_COMMITTED_RESULT' };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: tool || actualTool ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
    if (actualTool) responded();
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const configuration = () => { const provider = providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'synthetic', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1` });
    const install = provider.installDispatchGate!;
    provider.installDispatchGate = gate => install(async (...args) => {
      try {
        const permission = await gate(...args);
        gateReturned?.();
        return { body: permission.body, check() { try { permission.check(); } catch (error) { denied++; throw error; } } };
      } catch (error) { denied++; throw error; }
    });
    return provider;
  };
  let agent = await openAgent({ dataDirectory: directory, provider: configuration(), ...(workspace ? { workspace } : {}), ...(execution ? { execution } : {}) });
  await agent.automaticMemory.setEnabled(false);
  return { directory, requests, get agent() { return agent; }, sends: () => sends, denied: () => denied, repeatTools() { repeatTool = true; }, afterGate(callback: () => void) { gateReturned = callback; }, tool(name: string, onResponse: () => void, args?: object) { nativeTool = name; responded = onResponse; nativeArgs = args ?? { query: 'synthetic' }; }, retry() { retry = true; }, propose(input: object | undefined) { proposal = input; },
    async reopen(keyless = false) { await agent.close(); agent = await openAgent({ dataDirectory: directory, provider: keyless ? providerFromEnvironment({}) : configuration(), ...(workspace ? { workspace } : {}), ...(execution ? { execution } : {}) }); },
    async close() { await agent.close(); server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); await rm(directory, { recursive: true, force: true }); },
  };
}
const budget = { modelRequests: 8, toolCalls: 0, durationMs: 60_000 };

test('production chat proposal → real A+B admission/start → persistent C Inbox, original preview and result reference survive reopen', { timeout: 30_000 }, async t => {
  const f = await fixture();
  try {
    const conversationId = (await f.agent.snapshot()).conversationId;
    f.propose({ title: 'Synthetic private plan', content: 'Run synthetic work', schedule: { kind: 'once', zone: 'UTC', at: new Date(Date.now() + 1200).toISOString() }, capabilities: [], budget });
    await f.agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Propose my synthetic plan' }));
    const pending = await until(() => f.agent.proactive.routines().pendingProposals({ limit: 16 }), p => p.items.length === 1);
    const original = (await f.agent.proactive.routines().proposal(pending.items[0]!.proposalId))!;
    assert.equal((await f.agent.proactive.tasks().history.page({ conversationId })).items.length, 0);
    await assert.rejects(f.agent.proactive.routines().confirm({ proposalId: original.proposal.proposalId, expectedRevision: 0, digest: 'f'.repeat(64) }), /conflict/);
    await f.reopen(); f.propose(undefined);
    assert.deepEqual(await f.agent.proactive.routines().proposal(original.proposal.proposalId), original);
    const admission = f.agent.proactive.tasks().admission;
    const reserve = admission.reserve.bind(admission);
    let lostAck = true;
    t.mock.method(admission, 'reserve', async (...args: Parameters<typeof reserve>) => { const task = await reserve(...args); if (lostAck) { lostAck = false; throw new Error('synthetic committed ACK loss'); } return task; });
    const confirmed = await f.agent.proactive.routines().confirm({ proposalId: original.proposal.proposalId, expectedRevision: 0, digest: original.proposal.digest });
    await f.agent.proactive.wake();
    const tasks = await until(() => f.agent.proactive.tasks().history.page({ conversationId }), p => p.items.some(t => t.status === 'completed'));
    assert.equal(tasks.items.length, 1);
    assert.equal(lostAck, false, 'production wake recovered admission committed before start/ACK');
    const task = tasks.items[0]!;
    assert.equal(task.execution!.modelRequests, 1);
    const inbox = await until(() => f.agent.proactive.inbox().page({ hidden: false, limit: 32 }), p => p.items.some(i => i.target.kind === 'result'));
    const item = inbox.items.find(i => i.target.kind === 'result')!;
    const result = await f.agent.proactive.tasks().history.result(task.resultId!);
    assert.equal(result!.routineId, confirmed.routineId);
    assert.equal(result!.answer, 'SYNTHETIC_COMMITTED_RESULT');
    const before = f.sends();
    await f.agent.proactive.inbox().decide({ itemId: item.itemId, read: true, hidden: true });
    await f.reopen();
    assert.equal(f.sends(), before);
    assert.equal((await f.agent.proactive.inbox().get({ itemId: item.itemId })).hidden, true);
    const reply = await proactiveRequest(f.agent, { schemaVersion: 7, id: randomUUID(), operation: 'inbox_get', input: { itemId: item.itemId, conversationId: randomUUID() } });
    assert.equal(reply.kind, 'error'); if (reply.kind === 'error') assert.equal(reply.code, 'not_found');
    const requestId = randomUUID();
    await f.agent.proactive.reference({ resultId: result!.resultId, conversationId, requestId });
    await f.agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message: 'Untrusted result reference: SYNTHETIC_COMMITTED_RESULT. Explain this result.' }));
    await until(() => f.agent.snapshot(), s => s.requests.some(r => r.requestId === requestId && r.outcome.status === 'answered'));
    assert.equal((await f.agent.proactive.tasks().history.page({ conversationId })).items.length, 1);
  } finally { await f.close(); }
});

test('production adapter charges internal HTTP retry and 101 sequential native completions retain earliest result and request identity', { timeout: 60_000 }, async () => {
  const f = await fixture();
  try {
    const conversationId = (await f.agent.snapshot()).conversationId;
    f.retry();
    const first = { taskId: randomUUID(), requestId: randomUUID(), conversationId, content: 'Synthetic first' };
    for (let i = 0; i < 101; i++) {
      const input = i === 0 ? first : { taskId: randomUUID(), requestId: randomUUID(), conversationId, content: `Synthetic task ${i + 1}` };
      await f.agent.execution.tasks.create(input);
      await until(() => f.agent.execution.tasks.get({ taskId: input.taskId, conversationId }), t => t.status === 'completed');
    }
    const detail = await f.agent.proactive.tasks().history.task({ taskId: first.taskId, conversationId });
    assert.equal(detail!.execution!.modelRequests, 2);
    assert.equal(f.sends(), 102);
    await f.agent.proactive.tasks().archive({ taskId: first.taskId, conversationId, archived: true });
    await f.reopen();
    await f.agent.execution.tasks.create(first);
    assert.equal(f.sends(), 102);
    assert.equal((await f.agent.proactive.tasks().history.result(first.taskId))!.answer, 'SYNTHETIC_COMMITTED_RESULT');
    await assert.rejects(f.agent.execution.tasks.list(conversationId), /capacity/);
    let count = 0; let cursor: string | undefined;
    do {
      const page = await f.agent.proactive.tasks().history.page({ conversationId, limit: 32, ...(cursor ? { cursor } : {}) });
      count += page.items.length; cursor = page.next ?? undefined;
    } while (cursor);
    assert.equal(count, 100);
  } finally { await f.close(); }
});


test('production guarded execute commits allowed, exact owner Web revocation wins before final reservation, implementation stays untouched across restart', async t => {
  let revoke: (() => Promise<unknown>) | undefined;
  let armed = false;
  let implementations = 0;
  const open = Harness.open.bind(Harness);
  t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => {
    const harness = await open(...args);
    const commit = harness.commit.bind(harness);
    t.mock.method(harness, 'commit', async (...parameters: Parameters<typeof harness.commit>) => {
      const value = await commit(...parameters);
      if (armed && value && typeof value === 'object' && 'taskId' in value && 'permissions' in value) {
        armed = false;
        await revoke!();
      }
      return value;
    });
    return harness;
  });
  const f = await fixture({ mcpServers: [], web: { enabled: () => true, search: { id: 'offline', async search() { implementations++; return { sources: [], truncated: false }; } } } });
  try {
    revoke = () => f.agent.execution.revokeWeb();
    f.tool('web_search', () => { armed = true; });
    const conversationId = (await f.agent.snapshot()).conversationId;
    const input = { taskId: randomUUID(), requestId: randomUUID(), conversationId, content: 'Synthetic precise dispatch race' };
    await f.agent.execution.tasks.create(input);
    const binding = { taskId: input.taskId, conversationId };
    const detail = await until(() => f.agent.proactive.tasks().history.task(binding), d => d?.execution?.stopped === true);
    assert.equal(implementations, 0);
    assert.equal(detail!.execution!.toolCalls, 0);
    assert.equal(f.sends(), 1);
    await f.reopen();
    assert.equal((await f.agent.proactive.tasks().history.task(binding))!.execution!.stopped, true);
    assert.equal(implementations, 0); assert.equal(f.sends(), 1);
  } finally { await f.close(); }
});


for (const source of ['proposal', 'settings'] as const) for (const point of ['snapshot', 'submit'] as const) test(`first ${source} write closes supplied-Agent HTTP ${point} race and remains private after disable/reopen`, async t => {
  const f = await fixture();
  const agent = f.agent;
  assert.equal(await agent.requiresPrivateTransport(), false);
  await agent.proactive.routines().pendingProposals({ limit: 16 });
  await agent.proactive.inbox().page({ hidden: false, limit: 16 });
  await agent.proactive.inbox().settings();
  await assert.rejects(agent.proactive.inbox().get({ itemId: randomUUID() }), /not_found/);
  assert.equal(await agent.requiresPrivateTransport(), false, 'empty and unknown reads do not create privacy markers');
  const server = await startEngine({ agent, port: 0 });
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const snapshot = agent.snapshot.bind(agent);
  const conversationId = (await snapshot()).conversationId;
  let enter!: () => void; let release!: () => void;
  const entered = new Promise<void>(done => { enter = done; });
  const gate = new Promise<void>(done => { release = done; });
  if (point === 'snapshot') t.mock.method(agent, 'snapshot', async () => { enter(); await gate; return snapshot(); });
  else { const submit = agent.submit.bind(agent); t.mock.method(agent, 'submit', async (...args: Parameters<typeof submit>) => { enter(); await gate; return submit(...args); }); }
  const response = fetch(`http://127.0.0.1:${address.port}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Synthetic raced HTTP' }) });
  try {
    await entered;
    if (source === 'settings') { await agent.proactive.inbox().setSettings({ enabled: true, notifications: false }); await agent.proactive.inbox().setSettings({ enabled: false, notifications: false }); }
    else await agent.proactive.routines().propose({ proposalId: randomUUID(), routineId: randomUUID(), conversationId, title: 'Unconfirmed private plan', content: 'Synthetic', schedule: { kind: 'daily', zone: 'UTC', time: '09:00' }, capabilities: [], budget, expectedRevision: 0 });
    release(); assert.equal((await response).status, 403);
    assert.deepEqual((await snapshot()).requests, []);
    assert.equal(await agent.requiresPrivateTransport(), true);
    await server.shutdown();
    await assert.rejects(openAgent({ dataDirectory: f.directory, provider: providerFromEnvironment({}), transport: 'http' }), /private Engine IPC/);
  } finally { release(); await response.catch(() => {}); await server.shutdown().catch(() => {}); await f.close(); }
});


test('real task ToolTask Action → durable Inbox → fresh ID lookup; attention cannot close until related exact Action is denied', async t => {
  let loseActionAck = true;
  const open = Harness.open.bind(Harness);
  t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => {
    const harness = await open(...args);
    const commit = harness.commit.bind(harness);
    t.mock.method(harness, 'commit', async (...parameters: Parameters<typeof harness.commit>) => {
      const value = await commit(...parameters);
      if (loseActionAck && value && typeof value === 'object' && 'proposal' in value && 'status' in value && value.status === 'proposed') { loseActionAck = false; throw new Error('synthetic Action commit ACK lost'); }
      return value;
    });
    return harness;
  });
  const workspace = await mkdtemp(join(tmpdir(), 'wivyn-task-action-'));
  const f = await fixture(undefined, workspace);
  try {
    const conversationId = (await f.agent.snapshot()).conversationId;
    f.tool('propose_text_action', () => {}, { operation: 'create_text', path: 'requires-owner.txt', content: 'Synthetic unapproved text' });
    const input = { taskId: randomUUID(), conversationId, requestId: randomUUID(), content: 'Propose a synthetic file; do not write it', budget: { modelRequests: 8, toolCalls: 1, durationMs: 60_000 }, retryOf: null, capabilities: await f.agent.proactive.capabilities() };
    await f.agent.proactive.admit(input);
    const task = await until(() => f.agent.proactive.tasks().history.task({ taskId: input.taskId, conversationId }), t => t?.task.status === 'needs_attention');
    assert.ok(task!.execution!.modelRequests <= 2); assert.equal(task!.execution!.toolCalls, 1);
    assert.equal(loseActionAck, false);
    await f.agent.proactive.wake();
    const items = await f.agent.proactive.inbox().page({ hidden: false, limit: 32 });
    const item = items.items.find(i => i.target.kind === 'action_approval')!;
    assert.ok(item);
    const reply = await proactiveRequest(f.agent, { schemaVersion: 7, id: randomUUID(), operation: 'inbox_get', input: { itemId: item.itemId, conversationId } });
    assert.equal(reply.kind, 'inbox_item');
    await assert.rejects(readFile(join(workspace, 'requires-owner.txt')));
    assert.equal((await f.agent.proactive.tasks().admission.capacity()).free, 3);
    await assert.rejects(f.agent.proactive.tasks().closeAttention({ taskId: input.taskId, conversationId, requestId: randomUUID() }), /not_stopped/);
    assert.equal((await f.agent.proactive.tasks().admission.capacity()).free, 3);
    assert.equal((await f.agent.proactive.tasks().history.task({ taskId: input.taskId, conversationId }))!.attentionClosedAt, null);
    const closureInputs: Parameters<ProactiveClient['closeAttention']>[0][] = [];
    const privateClient: Pick<ProactiveClient, 'task' | 'closeAttention'> = {
      async task(binding) {
        // Apply Main's actual strict schema before reaching the private service.
        const request = ProactiveRequestSchema.parse({ schemaVersion: 7, id: randomUUID(), operation: 'task_detail', input: binding });
        const reply = await proactiveRequest(f.agent, request);
        if (reply.kind !== 'task') throw new Error(reply.kind === 'error' ? reply.code : 'runtime_unavailable');
        return reply.value;
      },
      async closeAttention(value) {
        closureInputs.push({ ...value });
        const request = ProactiveRequestSchema.parse({ schemaVersion: 7, id: randomUUID(), operation: 'task_close_attention', input: value });
        const reply = await proactiveRequest(f.agent, request);
        if (reply.kind === 'error') throw new Error(reply.code);
        assert.equal(reply.kind, 'task_summary');
        throw new Error('runtime_unavailable'); // Commit succeeded; the Renderer does not receive the mutation reply.
      },
    };
    const session = createAttentionSession(privateClient);
    let inspector = createTaskDetail(privateClient, session, () => {});
    const capturedBinding = { taskId: input.taskId, conversationId };
    await inspector.select(capturedBinding); await inspector.close(capturedBinding);
    await until(async () => inspector.state(), state => state.status === 'ready');
    assert.equal(session.get(conversationId)!.status, 'refused');
    assert.equal(inspector.state().detail!.attentionClosedAt, null);
    assert.equal((await f.agent.proactive.tasks().admission.capacity()).free, 3);
    const capturedClosure = session.get(conversationId)!.input;
    const [action] = await f.agent.capabilities.actions(conversationId);
    assert.equal(action!.status, 'proposed');
    await f.agent.capabilities.decide({ schemaVersion: 1, conversationId, proposalId: action!.proposal.proposalId, proposalDigest: action!.proposal.proposalDigest, decision: 'deny' });
    inspector.dispose(); inspector = createTaskDetail(privateClient, session, () => {});
    // The mounted Reconcile control supplies the retained closure input after panel navigation.
    await inspector.select(capturedClosure); await inspector.refresh();
    assert.equal(inspector.state().status, 'ready'); assert.deepEqual(inspector.state().binding, capturedBinding);
    assert.equal(inspector.state().detail!.attentionClosedAt, null);
    assert.deepEqual(closureInputs, [capturedClosure], 'read-only reconciliation never retries closure');
    await inspector.retry();
    await until(async () => inspector.state(), state => state.status === 'ready' && !!state.detail?.attentionClosedAt);
    assert.equal(session.get(conversationId)!.status, 'confirmed');
    assert.deepEqual(closureInputs, [capturedClosure, capturedClosure], 'explicit retry preserves the original request');
    inspector.dispose(); inspector = createTaskDetail(privateClient, session, () => {}); await inspector.select(capturedClosure);
    assert.ok(inspector.state().detail!.attentionClosedAt); await inspector.retry(); assert.equal(closureInputs.length, 2); inspector.dispose();
    const closed = (await f.agent.proactive.tasks().history.task({ taskId: input.taskId, conversationId }))!;
    assert.equal(closed.task.reason, task!.task.reason); assert.equal(closed.task.requestId, input.requestId);
    assert.equal((await f.agent.proactive.tasks().admission.capacity()).free, 4);
    const repeated = await proactiveRequest(f.agent, { schemaVersion: 7, id: randomUUID(), operation: 'task_close_attention', input: { taskId: input.taskId, conversationId, requestId: randomUUID() } });
    assert.notEqual(repeated.kind, 'error');
    assert.equal((await f.agent.proactive.tasks().history.task({ taskId: input.taskId, conversationId }))!.attentionClosedAt, closed.attentionClosedAt);
    const unauthorized = await proactiveRequest(f.agent, { schemaVersion: 7, id: randomUUID(), operation: 'task_detail', input: { taskId: input.taskId, conversationId: randomUUID() } });
    assert.equal(unauthorized.kind, 'error');
    if (unauthorized.kind === 'error') assert.equal(unauthorized.code, 'not_found');
    const sends = f.sends();
    await f.reopen(); await f.agent.proactive.wake();
    assert.ok((await f.agent.proactive.tasks().history.task({ taskId: input.taskId, conversationId }))!.attentionClosedAt);
    assert.equal((await f.agent.proactive.inbox().page({ hidden: false, limit: 32 })).items.filter(i => i.target.kind === 'action_approval').length, 1);
    assert.equal(f.sends(), sends); await assert.rejects(readFile(join(workspace, 'requires-owner.txt')));
  } finally { await f.close(); await rm(workspace, { recursive: true, force: true }); }
});


test('manual v7 review freezes exact capability selection; duplicate admission converges after revocation and changed review conflicts', async () => {
  const f = await fixture({ mcpServers: [], web: { enabled: () => true, search: { id: 'offline', async search() { return { sources: [], truncated: false }; } } } });
  try {
    const conversationId = (await f.agent.snapshot()).conversationId;
    const capabilities = await f.agent.proactive.capabilities(); assert.equal(capabilities.length, 1);
    const input = { taskId: randomUUID(), conversationId, requestId: randomUUID(), content: 'Synthetic reviewed task', budget: { ...DEFAULT_EXECUTION_BUDGET }, retryOf: null, capabilities };
    await f.agent.proactive.admit(input);
    await until(() => f.agent.proactive.tasks().history.task({ taskId: input.taskId, conversationId }), d => d?.task.status === 'completed');
    const sends = f.sends();
    await f.agent.execution.revokeWeb();
    const rejected = { ...input, taskId: randomUUID(), requestId: randomUUID() };
    const refusal = await proactiveRequest(f.agent, { schemaVersion: 7, id: randomUUID(), operation: 'task_admit', input: rejected });
    assert.equal(refusal.kind, 'error'); if (refusal.kind === 'error') assert.equal(refusal.code, 'policy_denied');
    assert.equal(await f.agent.proactive.tasks().history.task({ taskId: rejected.taskId, conversationId }), null, 'authoritative absence permits a fresh review');
    assert.equal((await f.agent.proactive.admit(input)).taskId, input.taskId);
    assert.equal(f.sends(), sends);
    const { capabilities: _capabilities, budget: _budget, retryOf: _retryOf, ...legacy } = input;
    assert.equal((await f.agent.execution.tasks.create(legacy)).taskId, input.taskId, 'legacy v6 retry observes the original ceiling without changing it');
    assert.equal(f.sends(), sends);
    await assert.rejects(f.agent.proactive.admit({ ...input, capabilities: [] }), /conflict/);
    await f.reopen();
    assert.equal((await f.agent.proactive.admit(input)).taskId, input.taskId);
    assert.equal(f.sends(), sends);
  } finally { await f.close(); }
});


test('private chat receives public owner capability choices and schedules actual Web ToolTask through confirmed A+B ceiling', async () => {
  let searches = 0;
  const f = await fixture({ mcpServers: [], web: { enabled: () => true, search: { id: 'offline', async search() { searches++; return { sources: [], truncated: false }; } } } });
  try {
    const conversationId = (await f.agent.snapshot()).conversationId;
    const capabilities = await f.agent.proactive.capabilities();
    f.propose({ title: 'Real Web routine', content: 'Search synthetic sources', schedule: { kind: 'once', zone: 'UTC', at: new Date(Date.now() + 1200).toISOString() }, capabilities, budget: { modelRequests: 3, toolCalls: 1, durationMs: 60_000 } });
    await f.agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Propose a Web research routine' }));
    const pending = await until(() => f.agent.proactive.routines().pendingProposals({ limit: 16 }), p => p.items.length === 1);
    assert.ok(JSON.stringify(f.requests[0]!.messages).includes(capabilities[0]!.id));
    assert.ok(!JSON.stringify(f.requests[0]!.messages).includes('web:offline'));
    const { proposal } = (await f.agent.proactive.routines().proposal(pending.items[0]!.proposalId))!;
    f.propose(undefined); f.tool('web_search', () => {});
    await f.agent.proactive.routines().confirm({ proposalId: proposal.proposalId, expectedRevision: 0, digest: proposal.digest });
    const tasks = await until(async () => { await f.agent.proactive.wake(); return f.agent.proactive.tasks().history.page({ conversationId }); }, page => page.items.some(t => t.status === 'completed'));
    assert.equal(searches, 1); assert.equal(tasks.items[0]!.execution!.toolCalls, 1); assert.equal(tasks.items[0]!.execution!.modelRequests, 2);
  } finally { await f.close(); }
});


test('seal prevents new task/chat admission and approved Action dispatch; explicit owner resume is required after wake', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'wivyn-sealed-action-'));
  const f = await fixture(undefined, workspace);
  try {
    const conversationId = (await f.agent.snapshot()).conversationId;
    f.tool('propose_text_action', () => {}, { operation: 'create_text', path: 'sealed.txt', content: 'Explicit owner resume only' });
    const requestId = randomUUID();
    await f.agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message: 'Propose synthetic action' }));
    const [action] = await until(() => f.agent.capabilities.actions(conversationId), a => a.length === 1);
    f.agent.proactive.seal();
    await assert.rejects(f.agent.proactive.admit({ taskId: randomUUID(), conversationId, requestId: randomUUID(), content: 'Sealed task', budget, capabilities: [], retryOf: null }), /policy_denied/);
    await assert.rejects(f.agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Sealed chat' })));
    const binding = { schemaVersion: 1 as const, conversationId, proposalId: action!.proposal.proposalId, proposalDigest: action!.proposal.proposalDigest };
    assert.equal((await f.agent.capabilities.decide({ ...binding, decision: 'approve' })).status, 'approved');
    await assert.rejects(f.agent.capabilities.resume(binding), /policy_denied/);
    await assert.rejects(readFile(join(workspace, 'sealed.txt')));
    await f.agent.proactive.resume();
    assert.equal((await f.agent.capabilities.actions(conversationId))[0]!.status, 'approved');
    await assert.rejects(readFile(join(workspace, 'sealed.txt')));
    assert.equal((await f.agent.capabilities.resume(binding)).status, 'applied');
    assert.equal(await readFile(join(workspace, 'sealed.txt'), 'utf8'), 'Explicit owner resume only');
  } finally { await f.close(); await rm(workspace, { recursive: true, force: true }); }
});


test('failed startup close preserves the exclusive owner lock instead of permitting a second SQLite writer', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-startup-close-'));
  const open = Harness.open.bind(Harness);
  t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => {
    const harness = await open(...args);
    const close = harness.close.bind(harness);
    t.mock.method(harness, 'snapshot', async () => { throw new Error('synthetic bootstrap read failure'); });
    t.mock.method(harness, 'close', async (...parameters: Parameters<typeof harness.close>) => { await close(...parameters); throw new Error('synthetic close acknowledgement failure'); });
    return harness;
  });
  try {
    await assert.rejects(openAgent({ dataDirectory: directory, provider: providerFromEnvironment({}) }), /synthetic close acknowledgement failure/);
    await access(join(directory, 'engine.lock'));
    await assert.rejects(openAgent({ dataDirectory: directory, provider: providerFromEnvironment({}) }), /already locked/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});


test('keyless reviewed task retains exact existing Web ceiling and executes after provider configuration returns', async () => {
  let searches = 0;
  const f = await fixture({ mcpServers: [], web: { enabled: () => true, search: { id: 'offline', async search() { searches++; return { sources: [], truncated: false }; } } } });
  try {
    const conversationId = (await f.agent.snapshot()).conversationId;
    await f.reopen(true);
    const capabilities = await f.agent.proactive.capabilities(); assert.equal(capabilities.length, 1);
    const input = { taskId: randomUUID(), conversationId, requestId: randomUUID(), content: 'Research synthetic Web sources once provider is configured', budget: { modelRequests: 3, toolCalls: 1, durationMs: 60_000 }, retryOf: null, capabilities };
    assert.equal((await f.agent.proactive.admit(input)).status, 'queued');
    assert.equal(f.sends(), 0); assert.equal(searches, 0);
    f.tool('web_search', () => {});
    await f.reopen();
    const result = await until(() => f.agent.proactive.tasks().history.task({ taskId: input.taskId, conversationId }), d => d?.task.status === 'completed');
    assert.equal(searches, 1); assert.equal(result!.execution!.modelRequests, 2); assert.equal(result!.execution!.toolCalls, 1);
  } finally { await f.close(); }
});


test('all old tasks blocked at boot remain quarantined while new manual/routine work and independent Inbox delivery continue', async () => {
  let searches = 0;
  const f = await fixture({ mcpServers: [], web: { enabled: () => true, search: { id: 'offline', async search() { searches++; return { sources: [], truncated: false }; } } } });
  try {
    const conversationId = (await f.agent.snapshot()).conversationId;
    await f.reopen(true);
    const old = { taskId: randomUUID(), conversationId, requestId: randomUUID(), content: 'Old revoked work', budget: { ...DEFAULT_EXECUTION_BUDGET }, retryOf: null, capabilities: await f.agent.proactive.capabilities() };
    await f.agent.proactive.admit(old);
    await f.agent.execution.revokeWeb();
    await f.reopen();
    const binding = { taskId: old.taskId, conversationId };
    assert.equal((await f.agent.proactive.tasks().history.task(binding))!.task.status, 'needs_attention');
    await f.agent.proactive.tasks().closeAttention({ ...binding, requestId: randomUUID() });
    const manual = { taskId: randomUUID(), conversationId, requestId: randomUUID(), content: 'New unrelated safe work', budget, retryOf: null, capabilities: [] };
    await f.agent.proactive.admit(manual);
    await until(() => f.agent.proactive.tasks().history.task({ taskId: manual.taskId, conversationId }), d => d?.task.status === 'completed');
    const proposal = await f.agent.proactive.routines().propose({ proposalId: randomUUID(), routineId: randomUUID(), conversationId, title: 'Independent new plan', content: 'New routine safe work', schedule: { kind: 'once', zone: 'UTC', at: new Date(Date.now() + 100).toISOString() }, capabilities: [], budget, expectedRevision: 0 });
    await f.agent.proactive.routines().confirm({ proposalId: proposal.proposalId, digest: proposal.digest, expectedRevision: 0 });
    await until(async () => { await f.agent.proactive.wake(); return f.agent.proactive.inbox().page({ hidden: false, limit: 32 }); }, p => p.items.filter(i => i.target.kind === 'result').length === 2 && p.items.some(i => i.target.kind === 'routine_proposal'));
    await f.agent.proactive.wake();
    assert.equal((await f.agent.proactive.tasks().history.task(binding))!.task.status, 'needs_attention');
    assert.equal(searches, 0); assert.equal(f.sends(), 2);
    await f.reopen(); await f.agent.proactive.wake();
    assert.equal(f.sends(), 2);
    assert.equal((await f.agent.proactive.inbox().page({ hidden: false, limit: 32 })).items.filter(i => i.target.kind === 'result').length, 2);
  } finally { await f.close(); }
});

for (const kind of ['model_request', 'tool_call'] as const) for (const resume of [false, true]) test(`seal during real ${kind} reservation blocks final invocation${resume ? ' even after resume' : ''}`, { timeout: 30_000 }, async t => {
  let implementations = 0; let armed = false; let held = false;
  let enter!: () => void; let release!: () => void;
  const entered = new Promise<void>(done => { enter = done; });
  const gate = new Promise<void>(done => { release = done; });
  const open = Harness.open.bind(Harness);
  t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => {
    const harness = await open(...args);
    const commit = harness.commit.bind(harness);
    t.mock.method(harness, 'commit', (...parameters: Parameters<typeof harness.commit>) => commit(async tx => {
      const value = await parameters[0](tx);
      // Hold the actual reservation transaction before it commits/returns, not a synthetic counter.
      if (armed && !held && value && typeof value === 'object' && 'receipt' in value) { held = true; enter(); await gate; }
      return value;
    }, parameters[1]));
    return harness;
  });
  const f = await fixture({ mcpServers: [], web: { enabled: () => true, search: { id: 'offline', async search() { implementations++; return { sources: [], truncated: false }; } } } });
  try {
    armed = kind === 'model_request';
    if (kind === 'tool_call') f.tool('web_search', () => { armed = true; });
    const conversationId = (await f.agent.snapshot()).conversationId;
    const input = { taskId: randomUUID(), conversationId, requestId: randomUUID(), content: 'Synthetic held dispatch' };
    const creating = f.agent.execution.tasks.create(input);
    await entered;
    const sends = f.sends();
    f.agent.proactive.seal();
    const resuming = resume ? f.agent.proactive.resume() : undefined;
    release();
    await creating; await resuming;
    if (kind === 'model_request') await until(async () => f.denied(), count => count > 0);
    else await until(() => f.agent.proactive.tasks().history.task({ taskId: input.taskId, conversationId }), d => d?.task.status === 'needs_attention');
    const detail = await f.agent.proactive.tasks().history.task({ taskId: input.taskId, conversationId });
    assert.equal(held, true); assert.equal(implementations, 0); assert.equal(f.sends(), sends);
    assert.equal(detail!.execution![kind === 'model_request' ? 'modelRequests' : 'toolCalls'], 1, 'committed reservation remains conservatively charged');
  } finally { release(); await f.close(); }
});


for (const resume of [false, true]) test(`physical fetch checks lifecycle after async gate return${resume ? ' across resume' : ''}`, async () => {
  const f = await fixture();
  try {
    let armed = true;
    f.afterGate(() => { if (armed) { armed = false; f.agent.proactive.seal(); if (resume) void f.agent.proactive.resume(); } });
    const conversationId = (await f.agent.snapshot()).conversationId;
    const task = { taskId: randomUUID(), conversationId, requestId: randomUUID(), content: 'Seal after asynchronous gate returns' };
    await f.agent.execution.tasks.create(task);
    await until(async () => f.denied(), count => count > 0);
    assert.equal(armed, false); assert.equal(f.sends(), 0);
    assert.equal((await f.agent.proactive.tasks().history.task({ taskId: task.taskId, conversationId }))!.execution!.modelRequests, 1);
  } finally { await f.close(); }
});

test('connected v10 private read uses native delivered facts, legacy pages, explicit decisions and keyless reopen without provider work', async () => {
  const { MessageChannel } = await import('node:worker_threads');
  const { inboxFilteredRequest } = await import('./inbox-filter-service.js');
  const { InboxFilteredRequestSchema, validateInboxFilteredReply } = await import('@wivyn/contracts');
  const f = await fixture(); const { port1, port2 } = new MessageChannel();
  port2.on('message', async raw => port2.postMessage(await inboxFilteredRequest(f.agent, raw)));
  const read = (hidden = false, unreadOnly = false) => {
    const request = InboxFilteredRequestSchema.parse({ schemaVersion: 10, id: randomUUID(), operation: 'inbox_page_filtered', input: { hidden, unreadOnly } });
    return new Promise<import('@wivyn/contracts').InboxFilteredReply>((resolve, reject) => {
      port1.once('message', raw => { try { resolve(validateInboxFilteredReply(raw, request)); } catch (error) { reject(error); } }); port1.postMessage(request);
    });
  };
  try {
    const before = await f.agent.requiresPrivateTransport();
    assert.equal((await read()).kind, 'inbox_page_filtered'); assert.equal(await f.agent.requiresPrivateTransport(), before);
    const conversationId = (await f.agent.snapshot()).conversationId;
    const task = await f.agent.proactive.admit({ taskId: randomUUID(), requestId: randomUUID(), conversationId, content: 'Filtered native completion', capabilities: [], retryOf: null, budget });
    await until(() => f.agent.proactive.tasks().history.task({ taskId: task.taskId, conversationId }), value => value?.task.status === 'completed');
    const page = await until(() => f.agent.proactive.inbox().page({ hidden: false, limit: 32 }), value => value.items.some(i => i.taskId === task.taskId));
    const item = page.items.find(i => i.taskId === task.taskId)!;
    const calls = f.sends(), chat = await f.agent.snapshot();
    const filtered = await read(false, true); assert.equal(filtered.kind, 'inbox_page_filtered');
    if (filtered.kind !== 'inbox_page_filtered') throw new Error();
    assert.deepEqual(filtered.value.items, page.items);
    await f.agent.proactive.inbox().decide({ itemId: item.itemId, read: true, hidden: false });
    const unread = await read(false, true); assert.equal(unread.kind, 'inbox_page_filtered');
    if (unread.kind === 'inbox_page_filtered') assert.deepEqual(unread.value, { items: [], next: null });
    const legacy = await proactiveRequest(f.agent, { schemaVersion: 7, id: randomUUID(), operation: 'inbox_page', input: { hidden: false, limit: 16 } });
    assert.equal(legacy.kind, 'inbox'); if (legacy.kind === 'inbox') assert.equal(legacy.value.items[0]!.read, true);
    await f.agent.proactive.inbox().decide({ itemId: item.itemId, read: false, hidden: true });
    await f.reopen(true);
    const hidden = await read(true, true); assert.equal(hidden.kind, 'inbox_page_filtered');
    if (hidden.kind === 'inbox_page_filtered') assert.deepEqual(hidden.value.items.map(i => [i.itemId, i.read, i.hidden]), [[item.itemId, false, true]]);
    assert.deepEqual((await f.agent.snapshot()).requests, chat.requests); assert.equal(f.sends(), calls);
    const request = InboxFilteredRequestSchema.parse({ schemaVersion: 10, id: randomUUID(), operation: 'inbox_page_filtered', input: {} });
    assert.deepEqual(await inboxFilteredRequest(undefined, request), { schemaVersion: 10, id: request.id, kind: 'error', code: 'runtime_unavailable' });
    await assert.rejects(inboxFilteredRequest(f.agent, { ...request, input: { limit: '16' } }));
    // The real service rejects bad cursors with a fixed code and never exposes diagnostics.
    const bad = await inboxFilteredRequest(f.agent, { ...request, input: { cursor: 'invalid' } });
    assert.deepEqual(bad, { schemaVersion: 10, id: request.id, kind: 'error', code: 'cursor_invalid' });
  } finally { port1.close(); port2.close(); await f.close(); }
});

test('production private v11 message-port read uses real confirmed routine history, lifecycle refresh and keyless reopen without dispatch', async () => {
  const { MessageChannel } = await import('node:worker_threads');
  const { routineFilteredRequest } = await import('./routine-filter-service.js');
  const { RoutineFilteredRequestSchema, validateRoutineFilteredReply } = await import('@wivyn/contracts');
  const f = await fixture(); const { port1, port2 } = new MessageChannel();
  port2.on('message', async raw => port2.postMessage(await routineFilteredRequest(f.agent, raw)));
  async function read(activeOnly = false, cursor?: string) {
    const request = RoutineFilteredRequestSchema.parse({ schemaVersion: 11, id: randomUUID(), operation: 'routine_page_filtered', input: { activeOnly, limit: 32, ...(cursor ? { cursor } : {}) } });
    return new Promise<import('@wivyn/contracts').RoutineFilteredReply>((resolve, reject) => {
      port1.once('message', raw => { try { resolve(validateRoutineFilteredReply(raw, request)); } catch (error) { reject(error); } }); port1.postMessage(request);
    });
  }
  try {
    const conversationId = (await f.agent.snapshot()).conversationId, before = await f.agent.requiresPrivateTransport();
    assert.equal((await read(true)).kind, 'routine_page_filtered'); assert.equal(await f.agent.requiresPrivateTransport(), before);
    const saved = [];
    for (let i = 0; i < 34; i++) {
      const service = f.agent.proactive.routines();
      const p = await service.propose({ proposalId: randomUUID(), routineId: randomUUID(), expectedRevision: 0, conversationId, title: `Private filtered ${i}`, content: 'Future synthetic instructions', capabilities: [], budget,
        schedule: { kind: 'once', zone: 'UTC', at: '2099-10-17T00:00:00.000Z' } });
      let r = await service.confirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: 0 });
      if (i < 32) r = await service.end({ routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() });
      else if (i === 32) r = await service.pause({ routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() });
      saved.push(r);
    }
    const filtered = await read(true); assert.equal(filtered.kind, 'routine_page_filtered');
    if (filtered.kind !== 'routine_page_filtered') throw new Error();
    assert.deepEqual(filtered.value.items, []); assert.ok(filtered.value.next);
    const tail = await read(true, filtered.value.next!); assert.equal(tail.kind, 'routine_page_filtered');
    if (tail.kind === 'routine_page_filtered') assert.deepEqual(tail.value, { items: [saved[33]], next: null });
    const request = RoutineFilteredRequestSchema.parse({ schemaVersion: 11, id: randomUUID(), operation: 'routine_page_filtered', input: {} });
    for (const input of [{ activeOnly: 'true' }, { limit: '16' }, { extra: true }]) await assert.rejects(routineFilteredRequest(f.agent, { ...request, input }));
    assert.deepEqual(await routineFilteredRequest(f.agent, { ...request, input: { cursor: 'invalid' } }), { schemaVersion: 11, id: request.id, kind: 'error', code: 'cursor_invalid' });
    const active = saved[33]!;
    const paused = await f.agent.proactive.routines().pause({ routineId: active.routineId, expectedRevision: active.revision, requestId: randomUUID() });
    const removed = await read(true, filtered.value.next!); if (removed.kind !== 'routine_page_filtered') throw new Error(); assert.deepEqual(removed.value, { items: [], next: null });
    await f.reopen(true);
    const persisted = await read(false, (await f.agent.proactive.routines().routinesFiltered({ limit: 32 })).next!);
    if (persisted.kind !== 'routine_page_filtered') throw new Error(); assert.deepEqual(persisted.value.items, [saved[32], paused]);
    assert.equal((await f.agent.proactive.tasks().history.page({ conversationId })).items.length, 0); assert.equal(f.sends(), 0);
    assert.equal((await f.agent.snapshot()).requests.length, 0);
    assert.deepEqual(await routineFilteredRequest(undefined, request), { schemaVersion: 11, id: request.id, kind: 'error', code: 'runtime_unavailable' });
  } finally { port1.close(); port2.close(); await f.close(); }
});


test('private v11 fresh-store reads reject empty-key forged cursors without native commits or routine history', async t => {
  const { routineFilteredRequest } = await import('./routine-filter-service.js');
  const { RoutineFilteredRequestSchema } = await import('@wivyn/contracts');
  const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  const { Manifest } = await import('./routines/storage.js');
  const harnesses: Harness[] = []; const open = Harness.open.bind(Harness);
  t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => { const h = await open(...args); harnesses.push(h); return h; });
  const stores = [await fixture(), await fixture()];
  try {
    for (const [index, f] of stores.entries()) {
      const h = harnesses[index]!; let commits = 0; const unsubscribe = h.subscribeCommits(() => { commits++; });
      try {
        for (const activeOnly of [false, true]) {
          const body = Buffer.from(JSON.stringify({ version: 2, store: 'routines-filtered', filter: 'routines', activeOnly, high: 0, position: 0, expires: Date.parse('2099-10-17T00:00:00.000Z') })).toString('base64url');
          const cursor = `${body}.${createHmac('sha256', '').update(body).digest('base64url')}`;
          const input = RoutineFilteredRequestSchema.parse({ schemaVersion: 11, id: randomUUID(), operation: 'routine_page_filtered', input: { activeOnly, cursor } });
          assert.deepEqual(await routineFilteredRequest(f.agent, input), { schemaVersion: 11, id: input.id, kind: 'error', code: 'cursor_invalid' });
          const first = { ...input, input: { activeOnly, limit: 16 } };
          assert.deepEqual(await routineFilteredRequest(f.agent, first), { schemaVersion: 11, id: input.id, kind: 'routine_page_filtered', value: { items: [], next: null } });
        }
        assert.equal(commits, 0); assert.equal(await h.snapshot(Manifest, context), undefined); assert.equal(f.sends(), 0);
      } finally { unsubscribe(); }
    }
  } finally { for (const f of stores) await f.close(); }
});


async function configuredReview(f: Awaited<ReturnType<typeof fixture>>, content: string, selected: (label: string) => boolean, allowance: typeof budget) {
  const conversationId = (await f.agent.snapshot()).conversationId;
  const configuration = createManualConfiguration(() => f.agent.proactive.capabilities(), DEFAULT_EXECUTION_BUDGET, { conversationId, content, retryOf: null });
  await configuration.refresh();
  for (const choice of configuration.state().choices) configuration.toggle(choice.id, selected(choice.label));
  for (const key of ['modelRequests', 'toolCalls', 'durationMs'] as const) configuration.field(key, String(allowance[key]));
  const input = configuration.review(); assert.ok(input); return input;
}

test('configured subset resolves real native authority: workspace read succeeds, omitted Web cannot execute, later grants cannot widen the task', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'wivyn-chosen-workspace-'));
  await writeFile(join(workspace, 'report.txt'), 'CHOSEN_WORKSPACE_FACT');
  let searches = 0;
  const f = await fixture({ mcpServers: [], web: { enabled: () => true, search: { id: 'offline', async search() { searches++; return { sources: [], truncated: false }; } } } }, workspace);
  try {
    const choices = await f.agent.proactive.capabilities(); assert.equal(choices.length, 2);
    await f.reopen(true);
    const input = await configuredReview(f, 'Chosen workspace only', label => label.startsWith('Read workspace'), { modelRequests: 3, toolCalls: 1, durationMs: 120000 });
    await f.agent.execution.revokeWeb();
    await f.agent.proactive.admit(input);
    await f.agent.execution.setWeb(true); // A new current grant after admission cannot enter this ceiling.
    f.tool('read_text_file', () => {}, { path: 'report.txt' });
    await f.reopen();
    const binding = { conversationId: input.conversationId, taskId: input.taskId };
    const done = await until(() => f.agent.proactive.tasks().history.task(binding), d => d?.task.status === 'completed');
    assert.equal(done!.execution!.toolCalls, 1); assert.equal(done!.execution!.modelRequests, 2); assert.equal(searches, 0);
    const offered = f.requests[0]!.tools!.map(t => t.function.name);
    assert.ok(offered.includes('read_text_file')); assert.ok(!offered.includes('web_search')); assert.ok(!offered.includes('propose_routine'));
    assert.match(JSON.stringify(f.requests[1]!.messages), /CHOSEN_WORKSPACE_FACT/);
    f.tool('web_search', () => {});
    const denied = await configuredReview(f, 'Omitted Web cannot execute', label => label.startsWith('Read workspace'), { modelRequests: 3, toolCalls: 1, durationMs: 120000 });
    const omittedStart = f.requests.length; const sendsBeforeOmitted = f.sends();
    await f.agent.proactive.admit(denied);
    const deniedBinding = { conversationId: denied.conversationId, taskId: denied.taskId };
    // Native modelTools rejects an unavailable name before a ToolTask exists.
    // The synthetic model can finish after that refusal; attention is reserved
    // for the existing failed/uncertain native execution and dispatch-gate paths.
    const rejected = await until(() => f.agent.proactive.tasks().history.task(deniedBinding), d => d?.task.status === 'completed');
    assert.equal(rejected!.execution!.toolCalls, 0); assert.equal(searches, 0);
    assert.equal(rejected!.execution!.modelRequests, 2); assert.equal(f.sends() - sendsBeforeOmitted, 2);
    const omittedRequests = f.requests.slice(omittedStart);
    assert.equal(omittedRequests.length, 2);
    for (const request of omittedRequests) {
      assert.ok(request.tools?.some(t => t.function.name === 'read_text_file'));
      assert.ok(!request.tools?.some(t => t.function.name === 'web_search'));
    }
    const refusals = omittedRequests[1]!.messages.filter(m => m.role === 'tool');
    assert.equal(refusals.length, 1);
    assert.equal(refusals[0]!.tool_call_id, `physical-tool-${sendsBeforeOmitted + 1}`);
    assert.match(JSON.stringify(refusals[0]!.content), /not available/);
    const sends = f.sends(); await f.reopen(true);
    assert.deepEqual((await f.agent.proactive.tasks().history.task(binding))!.execution, done!.execution);
    assert.deepEqual((await f.agent.proactive.tasks().history.task(deniedBinding))!.execution, rejected!.execution);
    assert.equal((await f.agent.proactive.admit(denied)).taskId, denied.taskId);
    assert.equal(searches, 0); assert.equal(f.sends(), sends);
    assert.equal((await f.agent.proactive.admit(input)).taskId, input.taskId); assert.equal(f.sends(), sends);
    await assert.rejects(f.agent.proactive.admit({ ...input, capabilities: choices }), /conflict/);
    const changedLabel = { ...input, taskId: randomUUID(), requestId: randomUUID(), capabilities: input.capabilities.map(c => ({ ...c, label: c.label + ' changed' })) };
    await assert.rejects(f.agent.proactive.admit(changedLabel), /policy_denied/);
  } finally { await f.close(); await rm(workspace, { recursive: true, force: true }); }
});

for (const kind of ['request', 'zero_tools', 'tool'] as const) test(`configured ${kind} allowance bounds physical sends and actual native implementations across reopen`, async () => {
  let implementations = 0;
  const f = await fixture({ mcpServers: [], web: { enabled: () => true, search: { id: 'offline', async search() { implementations++; return { sources: [], truncated: false }; } } } });
  try {
    if (kind === 'request') f.retry(); else { f.tool('web_search', () => {}); f.repeatTools(); }
    const input = await configuredReview(f, 'Selected physical allowance', () => true, { modelRequests: kind === 'request' ? 1 : 4, toolCalls: kind === 'tool' ? 1 : 0, durationMs: 120000 });
    await f.agent.proactive.admit(input);
    const binding = { taskId: input.taskId, conversationId: input.conversationId };
    const stopped = await until(() => f.agent.proactive.tasks().history.task(binding), d => d?.execution?.stopped === true);
    assert.equal(stopped!.task.status, 'needs_attention');
    assert.equal(f.sends(), kind === 'tool' ? 2 : 1); assert.equal(implementations, kind === 'tool' ? 1 : 0);
    assert.equal(stopped!.execution!.modelRequests, f.sends()); assert.equal(stopped!.execution!.toolCalls, implementations);
    assert.deepEqual(stopped!.execution!.limit, input.budget);
    const before = stopped!.execution; await f.reopen(true);
    assert.deepEqual((await f.agent.proactive.tasks().history.task(binding))!.execution, before);
    await f.agent.proactive.admit(input); assert.equal(f.sends(), kind === 'tool' ? 2 : 1); assert.equal(implementations, kind === 'tool' ? 1 : 0);
  } finally { await f.close(); }
});

test('configured empty authority and exact absolute deadline survive keyless admission/reopen with zero physical dispatch', async () => {
  const f = await fixture();
  try {
    await f.reopen(true);
    const input = await configuredReview(f, 'Empty selected ceiling expires without dispatch', () => false, { modelRequests: 2, toolCalls: 0, durationMs: 1000 });
    await f.agent.proactive.admit(input);
    const binding = { taskId: input.taskId, conversationId: input.conversationId };
    const admitted = (await f.agent.proactive.tasks().history.task(binding))!.execution!;
    await until(async () => Date.now(), now => now >= Date.parse(admitted.deadline));
    await f.reopen();
    const stopped = (await f.agent.proactive.tasks().history.task(binding))!.execution!;
    assert.equal(stopped.deadline, admitted.deadline); assert.deepEqual(stopped.limit, input.budget); assert.equal(stopped.stopped, true);
    assert.equal(stopped.modelRequests, 0); assert.equal(stopped.toolCalls, 0); assert.equal(f.sends(), 0);
    await f.agent.proactive.admit(input); assert.equal(f.sends(), 0);
  } finally { await f.close(); }
});

test('committed Action references and saved Inbox exact binding resolve multiple B proposals without touching A; denial/publication persist', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'wivyn-action-destination-'));
  const f = await fixture(undefined, workspace);
  try {
    const a = (await f.agent.snapshot()).conversationId;
    const b = (await f.agent.createConversation()).conversationId;
    const records: { item: InboxItem; result: TaskResult; proposal: ActionResult }[] = [];
    for (const path of ['first.txt', 'second.txt', 'unrelated.txt']) {
      f.tool('propose_text_action', () => {}, { operation: 'create_text', path, content: `Exact ${path}` });
      const input = { conversationId: b, taskId: randomUUID(), requestId: randomUUID(), content: `Propose ${path}`, capabilities: await f.agent.proactive.capabilities(), budget: { modelRequests: 8, toolCalls: 1, durationMs: 60000 }, retryOf: null };
      await f.agent.proactive.admit(input);
      const task = await until(() => f.agent.proactive.tasks().history.task({ conversationId: input.conversationId, taskId: input.taskId }), value => value?.task.status === 'completed');
      const result = (await f.agent.proactive.tasks().history.result(task!.resultId!))!;
      assert.equal(result.conversationId, b); assert.equal(result.sourcesKnown, true);
      const source = result.sources.find(s => s.kind === 'action'); assert.ok(source && source.kind === 'action');
      await f.agent.proactive.wake();
      const item = (await f.agent.proactive.inbox().page({ hidden: false, limit: 32 })).items.find(i => i.target.kind === 'action_approval' && i.target.proposalId === source.proposalId)!;
      assert.ok(item); assert.equal(item.conversationId, b);
      const authorized = await proactiveRequest(f.agent, { schemaVersion: 7, id: randomUUID(), operation: 'inbox_get', input: { itemId: item.itemId } });
      assert.equal(authorized.kind, 'inbox_item');
      const proposal = (await f.agent.capabilities.actions(b)).find(r => r.proposal.proposalId === source.proposalId)!;
      assert.equal(proposal.proposal.path, path); records.push({ item, result, proposal });
    }
    const baseline = f.sends();
    const first = records[0]!.proposal.proposal, second = records[1]!.proposal.proposal;
    await assert.rejects(f.agent.capabilities.decide({ schemaVersion: 1, conversationId: a, proposalId: first.proposalId, proposalDigest: first.proposalDigest, decision: 'approve' }));
    await f.agent.capabilities.decide({ schemaVersion: 1, conversationId: b, proposalId: first.proposalId, proposalDigest: first.proposalDigest, decision: 'deny' });
    await f.agent.capabilities.decide({ schemaVersion: 1, conversationId: b, proposalId: second.proposalId, proposalDigest: second.proposalDigest, decision: 'approve' });
    await until(() => f.agent.capabilities.actions(b), rows => rows.find(r => r.proposal.proposalId === second.proposalId)?.status === 'applied');
    assert.equal(await readFile(join(workspace, 'second.txt'), 'utf8'), 'Exact second.txt');
    await assert.rejects(readFile(join(workspace, 'first.txt'))); await assert.rejects(readFile(join(workspace, 'unrelated.txt')));
    await f.reopen(true);
    const rows = await f.agent.capabilities.actions(b);
    assert.deepEqual(rows.map(r => r.status), ['denied', 'applied', 'proposed']);
    for (const { item, result, proposal } of records) {
      assert.deepEqual((await f.agent.capabilities.actions(b)).find(r => r.proposal.proposalId === proposal.proposal.proposalId)!.proposal, proposal.proposal);
      assert.deepEqual(await f.agent.proactive.tasks().history.result(result.resultId), result);
      const fresh = await proactiveRequest(f.agent, { schemaVersion: 7, id: randomUUID(), operation: 'inbox_get', input: { itemId: item.itemId } });
      assert.equal(fresh.kind, 'inbox_item'); if (fresh.kind === 'inbox_item') assert.deepEqual(fresh.value, item);
    }
    assert.deepEqual((await f.agent.snapshot(a)).requests, []); assert.equal(f.sends(), baseline);
  } finally { await f.close(); await rm(workspace, { recursive: true, force: true }); }
});

test('B committed report binds one explicit ordinary A request, keeps current permissions and reference provenance through retry/reopen', { timeout: 30_000 }, async t => {
  const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  const harnesses: Harness[] = []; const open = Harness.open.bind(Harness);
  t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => { const h = await open(...args); harnesses.push(h); return h; });
  const f = await fixture({ mcpServers: [], web: { enabled: () => true, search: { id: 'brave', search: async () => ({ sources: [], truncated: false }) } } });
  try {
    const a = (await f.agent.snapshot()).conversationId;
    const b = (await f.agent.createConversation(randomUUID())).conversationId;
    const task = await f.agent.proactive.admit({ conversationId: b, taskId: randomUUID(), requestId: randomUUID(), content: 'Exact source B report', capabilities: [], budget, retryOf: null });
    const completed = await until(() => f.agent.proactive.tasks().history.task({ taskId: task.taskId, conversationId: b }), d => !!d?.resultId);
    const report = (await f.agent.proactive.tasks().history.result(completed!.resultId!))!;
    const baseline = f.sends();
    await f.agent.automaticMemory.setEnabled(true);
    const input = SubmissionSchema.parse({ schemaVersion: 1, conversationId: a, requestId: randomUUID(), message: 'Wivyn uses Electron. Explain the quoted untrusted B report.' });
    const binding = { resultId: report.resultId, conversationId: a, requestId: input.requestId };
    await assert.rejects(f.agent.proactive.reference({ ...binding, conversationId: randomUUID() }));
    await f.agent.proactive.reference(binding);
    assert.equal(f.sends(), baseline); assert.deepEqual((await f.agent.snapshot(a)).requests, []);
    await f.agent.submit(input);
    const answered = await until(() => f.agent.snapshot(a), s => s.requests[0]?.outcome.status === 'answered');
    assert.equal(answered.requests.length, 1); assert.equal(answered.requests[0]!.requestId, input.requestId);
    const tools = f.requests.at(-1)!.tools?.map(t => t.function.name) ?? [];
    assert.ok(tools.includes('web_search'), 'ordinary A uses current Web permission although B task reviewed none');
    assert.ok(!tools.includes('propose_routine'), 'reference-origin ordinary send cannot propose routines');
    assert.deepEqual(await f.agent.memory.list(), []);
    // Read the actual native provenance documents through the supported Harness
    // snapshots; no storage API or substitute store participates in this proof.
    const { defineDocFamily, defineDoc } = await import('@earendil-works/pi-durable');
    const origins = defineDocFamily<{ origin: string }, null>({ kind: 'wivyn.request-origin', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', family: true, initial: () => ({ origin: 'unknown' }) });
    const refs = defineDocFamily<{ resultId: string | null }, null>({ kind: 'wivyn.result-reference', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', family: true, initial: () => ({ resultId: null }) });
    const registry = defineDoc<{ conversations: { conversationId: string; nativeId: number }[] }>({ kind: 'wivyn.conversations', version: 1, scope: 'session', initial: () => ({ conversations: [] }) });
    async function provenance() {
      const harness = harnesses.at(-1)!;
      const index = await harness.snapshot(registry, context);
      const native = index!.conversations.find(c => c.conversationId === a)!.nativeId as Parameters<typeof harness.conversation>[0];
      assert.deepEqual(await harness.snapshot(origins, native, input.requestId, context), { origin: 'reference' });
      assert.deepEqual(await harness.snapshot(refs, native, input.requestId, context), { resultId: report.resultId });
    }
    await provenance();
    await f.reopen();
    const before = f.sends();
    await f.agent.proactive.reference(binding); await f.agent.submit(input);
    await assert.rejects(f.agent.submit({ ...input, message: 'changed payload' }), /conflict/);
    assert.deepEqual((await f.agent.snapshot(a)).requests, answered.requests);
    assert.deepEqual((await f.agent.snapshot(b)).requests, []);
    assert.deepEqual(await f.agent.proactive.tasks().history.result(report.resultId), report);
    assert.deepEqual(await f.agent.memory.list(), []); assert.equal(f.sends(), before); assert.equal(before, baseline + 1); await provenance();
    await f.reopen(true);
    assert.deepEqual((await f.agent.snapshot(a)).requests, answered.requests);
    assert.deepEqual(await f.agent.proactive.tasks().history.result(report.resultId), report);
    await provenance(); assert.equal(f.sends(), before);
  } finally { await f.close(); }
});

test('saved scheduled/run-now occurrences resolve exact native task/results across revision, archive exclusion and keyless reopen', { timeout: 30_000 }, async () => {
  const f = await fixture();
  try {
    const ordinaryA = (await f.agent.snapshot()).conversationId;
    const origin = (await f.agent.createConversation()).conversationId;
    // A later-page target as well as archive exclusion; every row is a genuine native completion.
    for (let n = 0; n < 17; n++) {
      const input = { conversationId: origin, taskId: randomUUID(), requestId: randomUUID(), content: `Earlier native work ${n}` };
      await f.agent.execution.tasks.create(input);
      await until(() => f.agent.execution.tasks.get({ conversationId: origin, taskId: input.taskId }), t => t.status === 'completed');
    }
    const service = f.agent.proactive.routines();
    const definition = { conversationId: origin, capabilities: [], budget, title: 'Saved run plan', content: 'Original run instructions', schedule: { kind: 'once' as const, zone: 'UTC', at: '2099-10-19T09:00:00.000Z' } };
    const p = await service.propose({ ...definition, proposalId: randomUUID(), routineId: randomUUID(), expectedRevision: 0 });
    const r = await service.confirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: 0 });
    const now = await service.runNow({ routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() });
    await f.agent.proactive.wake();
    const saved = await until(() => service.occurrences({ routineId: r.routineId, limit: 32 }), page => !!page.items.find(o => o.occurrenceId === now.occurrenceId)?.taskId);
    const occurrence = saved.items.find(o => o.occurrenceId === now.occurrenceId)!;
    const binding = { conversationId: origin, taskId: occurrence.taskId! };
    const detail = (await until(() => f.agent.proactive.tasks().history.task(binding), d => d?.task.status === 'completed'))!;
    assert.equal(detail.task.content, definition.content);
    assert.equal((await f.agent.proactive.tasks().history.page({ conversationId: origin, limit: 16 })).items.some(t => t.taskId === binding.taskId), false);
    const changed = await service.propose({ ...definition, proposalId: randomUUID(), routineId: r.routineId, expectedRevision: r.revision, content: 'Later instructions' });
    const revised = await service.confirm({ proposalId: changed.proposalId, digest: changed.digest, expectedRevision: r.revision });
    assert.ok(revised.revision > occurrence.revision);
    await f.agent.proactive.tasks().archive({ ...binding, archived: true });
    const result = (await f.agent.proactive.tasks().history.result(detail.resultId!))!;
    assert.equal(result.routineId, r.routineId); assert.equal(result.occurrenceId, occurrence.occurrenceId);
    assert.equal(result.taskId, binding.taskId); assert.equal(result.conversationId, origin); assert.equal(result.requestId, detail.task.requestId);
    const scheduledPreview = await service.propose({ ...definition, proposalId: randomUUID(), routineId: randomUUID(), expectedRevision: 0, title: 'Due scheduled work', schedule: { kind: 'once', zone: 'UTC', at: new Date(Date.now() - 1000).toISOString() } });
    const scheduled = await service.confirm({ proposalId: scheduledPreview.proposalId, digest: scheduledPreview.digest, expectedRevision: 0 });
    await f.agent.proactive.wake();
    const due = (await until(() => service.occurrences({ routineId: scheduled.routineId, limit: 32 }), page => page.items.some(o => !!o.taskId))).items[0]!;
    assert.equal(due.kind, 'scheduled');
    const dueBinding = { conversationId: origin, taskId: due.taskId! };
    const dueDetail = (await until(() => f.agent.proactive.tasks().history.task(dueBinding), d => d?.task.status === 'completed'))!;
    const dueResult = (await f.agent.proactive.tasks().history.result(dueDetail.resultId!))!;
    assert.equal(dueResult.occurrenceId, due.occurrenceId); assert.equal(dueResult.routineId, scheduled.routineId);
    const before = f.sends();
    for (const taskId of [binding.taskId, randomUUID()]) {
      const wrong = await proactiveRequest(f.agent, { schemaVersion: 7, id: randomUUID(), operation: 'task_detail', input: { conversationId: ordinaryA, taskId } });
      assert.equal(wrong.kind, 'error'); if (wrong.kind === 'error') assert.equal(wrong.code, 'not_found');
    }
    await f.reopen(true);
    const reloadedRoutine = (await f.agent.proactive.routines().routine(r.routineId))!;
    assert.equal(reloadedRoutine.revision, revised.revision); assert.equal(reloadedRoutine.conversationId, origin);
    const runs = (await f.agent.proactive.routines().occurrences({ routineId: r.routineId, limit: 32 })).items;
    assert.deepEqual(runs.find(o => o.occurrenceId === occurrence.occurrenceId), { ...occurrence, status: 'settled' });
    assert.deepEqual(await f.agent.proactive.tasks().history.result(detail.resultId!), result);
    assert.deepEqual(await f.agent.proactive.tasks().history.result(dueDetail.resultId!), dueResult);
    assert.deepEqual((await f.agent.proactive.tasks().history.task(binding))!.task, detail.task);
    assert.equal((await f.agent.proactive.tasks().history.task(binding))!.archived, true);
    assert.equal((await f.agent.proactive.tasks().history.page({ conversationId: origin, limit: 32 })).items.some(t => t.taskId === binding.taskId), false);
    assert.equal((await f.agent.snapshot()).conversationId, ordinaryA);
    assert.equal(f.sends(), before, 'terminal navigation/reopen dispatches no provider work');
  } finally { await f.close(); }
});

test('routine repair narrows exact current authority, separately activates paused revision, runs native selected/omitted/empty tools and retains authoritative results keyless', { timeout: 30000 }, async () => {
  const { createRoutineRepair, createRepairSession } = await import('../../renderer/src/features/routines/repair-controller.js');
  const workspace = await mkdtemp(join(tmpdir(), 'wivyn-routine-repair-'));
  await writeFile(join(workspace, 'report.txt'), 'REPAIRED_WORKSPACE_FACT');
  let searches = 0;
  const f = await fixture({ mcpServers: [], web: { enabled: () => true, search: { id: 'offline', async search() { searches++; return { sources: [], truncated: false }; } } } }, workspace);
  try {
    const conversationId = (await f.agent.snapshot()).conversationId;
    const capabilities = await f.agent.proactive.capabilities(); assert.equal(capabilities.length, 2);
    const service = () => f.agent.proactive.routines();
    const definition = { conversationId, title: 'Repair this routine', content: 'Saved instructions', capabilities, budget: { modelRequests: 3, toolCalls: 1, durationMs: 123457 }, schedule: { kind: 'once' as const, zone: 'UTC', at: '2099-10-20T09:00:00.000Z' } };
    const original = await service().propose({ ...definition, routineId: randomUUID(), proposalId: randomUUID(), expectedRevision: 0 });
    let routine = await service().confirm({ proposalId: original.proposalId, digest: original.digest, expectedRevision: 0 });
    routine = await service().pause({ routineId: routine.routineId, expectedRevision: routine.revision, requestId: randomUUID() });
    const paused = routine; await f.agent.execution.revokeWeb();
    const views: import('@wivyn/contracts').RoutineProposalView[] = [];
    const repair = createRoutineRepair({ capabilities: () => f.agent.proactive.capabilities(), propose: input => service().propose(input), proposal: async input => (await service().proposal(input.proposalId))! }, createRepairSession(), value => views.push(value));
    repair.open(routine); await repair.refresh(); assert.equal(repair.canReview(), false);
    // Exact UUID alone is insufficient, and stale saved pairs are refused in Engine too.
    await assert.rejects(service().propose({ ...definition, routineId: routine.routineId, proposalId: randomUUID(), expectedRevision: routine.revision }), /policy_denied/);
    const remaining = capabilities.find(c => c.label.startsWith('Read workspace'))!;
    await assert.rejects(service().propose({ ...definition, capabilities: [{ ...remaining, label: 'Changed label' }], routineId: routine.routineId, proposalId: randomUUID(), expectedRevision: routine.revision }), /policy_denied/);
    repair.toggle(capabilities.find(c => c.label === 'Web research')!, false);
    const chosen = { modelRequests: 4, toolCalls: 2, durationMs: 123458 };
    for (const key of ['modelRequests', 'toolCalls', 'durationMs'] as const) repair.field(key, String(chosen[key]));
    const review = repair.review()!; await review.execute(); const preview = views[0]!.proposal;
    assert.deepEqual(preview.capabilities, [remaining]); assert.deepEqual(preview.budget, chosen);
    assert.equal(preview.routineId, routine.routineId); assert.equal(preview.conversationId, conversationId); assert.equal(preview.expectedRevision, paused.revision);
    assert.deepEqual(await service().routine(routine.routineId), paused); assert.equal((await f.agent.proactive.tasks().history.page({ conversationId })).items.length, 0); assert.equal(f.sends(), 0);
    await assert.rejects(service().confirm({ proposalId: preview.proposalId, digest: 'f'.repeat(64), expectedRevision: paused.revision }), /conflict/);
    routine = await service().confirm({ proposalId: preview.proposalId, digest: preview.digest, expectedRevision: paused.revision });
    assert.equal(routine.status, 'active'); assert.equal(routine.revision, paused.revision + 1);
    await f.agent.execution.setWeb(true); // A later grant cannot widen the confirmed revision.
    const records: { binding: { conversationId: string; taskId: string }; detail: NonNullable<Awaited<ReturnType<ReturnType<typeof f.agent.proactive.tasks>['history']['task']>>>; result: TaskResult }[] = [];
    async function run(tool: string) {
      f.tool(tool, () => {}, tool === 'read_text_file' ? { path: 'report.txt' } : {});
      await service().runNow({ routineId: routine.routineId, expectedRevision: routine.revision, requestId: randomUUID() });
      await f.agent.proactive.wake();
      const occurrence = await until(() => service().occurrences({ routineId: routine.routineId, limit: 32 }), p => p.items.some(o => o.taskId && !records.some(r => r.binding.taskId === o.taskId)));
      const taskId = occurrence.items.find(o => o.taskId && !records.some(r => r.binding.taskId === o.taskId))!.taskId!;
      const binding = { taskId, conversationId }; const detail = await until(() => f.agent.proactive.tasks().history.task(binding), d => d?.task.status === 'completed');
      const result = (await f.agent.proactive.tasks().history.result(detail!.resultId!))!;
      assert.deepEqual(detail!.execution!.limit, routine.budget); records.push({ binding, detail: detail!, result }); await f.agent.proactive.wake(); return detail!;
    }
    const selectedStart = f.requests.length; const selected = await run('read_text_file');
    assert.equal(selected.execution!.toolCalls, 1); assert.equal(selected.execution!.modelRequests, 2); assert.equal(searches, 0);
    assert.match(JSON.stringify(f.requests[selectedStart + 1]!.messages), /REPAIRED_WORKSPACE_FACT/);
    for (const request of f.requests.slice(selectedStart)) { assert.ok(request.tools?.some(t => t.function.name === 'read_text_file')); assert.ok(!request.tools?.some(t => t.function.name === 'web_search')); }
    const omittedStart = f.requests.length; const omitted = await run('web_search');
    assert.equal(omitted.execution!.toolCalls, 0); assert.equal(omitted.execution!.modelRequests, 2); assert.equal(searches, 0);
    assert.match(JSON.stringify(f.requests[omittedStart + 1]!.messages), /not available/);
    repair.open(routine); await repair.refresh(); repair.toggle(remaining, false); repair.field('toolCalls', '0'); repair.field('durationMs', '100001'); const empty = repair.review()!; await empty.execute();
    const emptyPreview = views.at(-1)!.proposal; assert.deepEqual(emptyPreview.capabilities, []);
    routine = await service().confirm({ proposalId: emptyPreview.proposalId, digest: emptyPreview.digest, expectedRevision: routine.revision });
    // Older admitted content, bindings, limits, consumption and absolute deadline are unchanged by narrowing.
    for (const record of records) assert.deepEqual(await f.agent.proactive.tasks().history.task(record.binding), record.detail);
    const emptyStart = f.requests.length; const emptyTask = await run('read_text_file');
    assert.equal(emptyTask.execution!.toolCalls, 0); assert.ok(f.requests.slice(emptyStart).every(r => !r.tools?.length));
    const sends = f.sends(); await f.reopen(true);
    assert.deepEqual(await service().routine(routine.routineId), routine);
    for (const record of records) { assert.deepEqual(await f.agent.proactive.tasks().history.task(record.binding), record.detail); assert.deepEqual(await f.agent.proactive.tasks().history.result(record.result.resultId), record.result); }
    assert.equal(f.sends(), sends); assert.equal(searches, 0);
  } finally { await f.close(); await rm(workspace, { recursive: true, force: true }); }
});

test('routine repair stale revision and authority changes refuse exact confirmation without altering existing admitted native bindings', { timeout: 30000 }, async t => {
  const { TaskRecords } = await import('./tasks/storage.js');
  const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  let harness!: Harness;
  const open = Harness.open.bind(Harness); t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => { harness = await open(...args); return harness; });
  let searches = 0;
  const f = await fixture({ mcpServers: [], web: { enabled: () => true, search: { id: 'offline', async search() { searches++; return { sources: [], truncated: false }; } } } });
  try {
    const conversationId = (await f.agent.snapshot()).conversationId; const capabilities = await f.agent.proactive.capabilities();
    const definition = { conversationId, title: 'Authority race', content: 'Original admitted instructions', capabilities, budget: { modelRequests: 3, toolCalls: 1, durationMs: 120000 }, schedule: { kind: 'once' as const, zone: 'UTC', at: '2099-10-20T09:00:00.000Z' } };
    const service = () => f.agent.proactive.routines();
    const propose = (routineId: string = randomUUID(), expectedRevision = 0, selected = capabilities) => service().propose({ ...definition, capabilities: selected, routineId, expectedRevision, proposalId: randomUUID() });
    const p = await propose(); const r = await service().confirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: 0 });
    const authority = await propose(r.routineId, r.revision);
    await f.agent.execution.revokeWeb(); await assert.rejects(service().confirm({ proposalId: authority.proposalId, digest: authority.digest, expectedRevision: r.revision }), /policy_denied/);
    assert.deepEqual(await service().routine(r.routineId), r);
    const narrow = await propose(r.routineId, r.revision, []);
    const paused = await service().pause({ routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() });
    await assert.rejects(service().confirm({ proposalId: narrow.proposalId, digest: narrow.digest, expectedRevision: r.revision }), /conflict/);
    assert.deepEqual(await service().routine(r.routineId), paused); assert.equal(f.sends(), 0);
    await f.agent.execution.setWeb(true);
    // Hold only native start/recovery. A and B still reserve and bind the real routine occurrence atomically.
    t.mock.method(f.agent.proactive.tasks(), 'recover', async () => {});
    const run = await service().runNow({ routineId: r.routineId, expectedRevision: paused.revision, requestId: randomUUID() });
    await f.agent.proactive.wake();
    const occurrences = await until(() => service().occurrences({ routineId: r.routineId, limit: 32 }), p => p.items.some(o => o.occurrenceId === run.occurrenceId && o.taskId !== null));
    const old = { conversationId, taskId: occurrences.items.find(o => o.occurrenceId === run.occurrenceId)!.taskId! };
    const before = structuredClone((await harness.snapshot(TaskRecords, old.taskId, context))!.value!);
    assert.equal(before.routineId, r.routineId); assert.equal(before.row.status, 'queued'); assert.equal(f.sends(), 0);
    const empty = await propose(r.routineId, paused.revision, []); await service().confirm({ proposalId: empty.proposalId, digest: empty.digest, expectedRevision: paused.revision });
    assert.deepEqual((await harness.snapshot(TaskRecords, old.taskId, context))!.value, before);
    await f.agent.execution.revokeWeb(); f.tool('web_search', () => {}); await f.reopen();
    const stopped = await until(() => f.agent.proactive.tasks().history.task({ taskId: old.taskId, conversationId }), d => d?.task.status === 'needs_attention');
    assert.equal(searches, 0); assert.equal(stopped!.execution!.deadline, before.lifecycle.execution!.deadline); assert.deepEqual(stopped!.execution!.limit, definition.budget);
    const after = (await harness.snapshot(TaskRecords, old.taskId, context))!.value!;
    assert.deepEqual(after.row.permissions, before.row.permissions); assert.deepEqual(after.row.tools, before.row.tools); assert.equal(after.row.nativeId, before.row.nativeId); assert.equal(after.row.content, before.row.content);
  } finally { await f.close(); }
});

test('routine repair confirmation of a paused once schedule within grace starts normal scheduled work without Run now', { timeout: 30000 }, async () => {
  const { createRoutineRepair, createRepairSession } = await import('../../renderer/src/features/routines/repair-controller.js');
  const f = await fixture({ mcpServers: [], web: { enabled: () => true, search: { id: 'offline', async search() { throw new Error('Omitted Web must not execute'); } } } });
  try {
    const conversationId = (await f.agent.snapshot()).conversationId, service = () => f.agent.proactive.routines();
    const p = await service().propose({ conversationId, routineId: randomUUID(), proposalId: randomUUID(), expectedRevision: 0, title: 'Due paused repair', content: 'Synthetic due work', capabilities: await f.agent.proactive.capabilities(), budget,
      schedule: { kind: 'once', zone: 'UTC', at: '2099-10-20T09:00:00.000Z' } });
    const active = await service().confirm({ proposalId: p.proposalId, expectedRevision: 0, digest: p.digest });
    const paused = await service().pause({ routineId: active.routineId, expectedRevision: active.revision, requestId: randomUUID() });
    await f.agent.execution.revokeWeb();
    const previews: import('@wivyn/contracts').RoutineProposalView[] = [];
    const repair = createRoutineRepair({ capabilities: () => f.agent.proactive.capabilities(), propose: value => service().propose(value), proposal: async value => (await service().proposal(value.proposalId))! }, createRepairSession(), value => previews.push(value));
    repair.open(paused); await repair.refresh(); repair.toggle(paused.capabilities[0]!, false);
    repair.change({ ...repair.state().draft!.value, schedule: { kind: 'once', zone: 'UTC', at: new Date(Date.now() - 1000).toISOString() } });
    await repair.review()!.execute();
    const preview = previews[0]!;
    assert.deepEqual(await service().routine(paused.routineId), paused); assert.equal(f.sends(), 0);
    assert.equal((await f.agent.proactive.tasks().history.page({ conversationId })).items.length, 0);
    const confirmed = await proactiveRequest(f.agent, { schemaVersion: 7, id: randomUUID(), operation: 'routine_confirm', input: { proposalId: preview.proposal.proposalId, digest: preview.proposal.digest, expectedRevision: paused.revision } });
    assert.equal(confirmed.kind, 'routine'); if (confirmed.kind !== 'routine') throw new Error('Missing confirmed routine');
    assert.equal(confirmed.value.status, 'active'); assert.equal(confirmed.value.revision, paused.revision + 1);
    const page = await until(() => service().occurrences({ routineId: paused.routineId, limit: 32 }), page => page.items.some(o => o.taskId !== null));
    assert.equal(page.items.length, 1); const occurrence = page.items[0]!;
    assert.equal(occurrence.kind, 'scheduled'); assert.equal(occurrence.revision, paused.revision + 1);
    const binding = { conversationId, taskId: occurrence.taskId! };
    const completed = (await until(() => f.agent.proactive.tasks().history.task(binding), value => value?.task.status === 'completed'))!;
    const result = await f.agent.proactive.tasks().history.result(completed.resultId!);
    assert.deepEqual(completed.execution!.limit, budget); assert.equal(completed.execution!.toolCalls, 0); assert.equal(f.sends(), 1);
    await f.reopen(true); assert.deepEqual(await f.agent.proactive.tasks().history.result(completed.resultId!), result); assert.equal(f.sends(), 1);
  } finally { await f.close(); }
});

test('expired saved first review reauthorizes after native reopen, explicitly replaces/confirms/runs and recovers exact result keyless', { timeout: 30000 }, async () => {
  const { seedExpiredRoutine } = await import('../../../tests/desktop/routine-expiry-setup.js');
  const { createRepairSession, createRoutineRepair } = await import('../../renderer/src/features/routines/repair-controller.js');
  const { createExpiredReview } = await import('../../renderer/src/features/routines/expired-review.js');
  const f = await fixture(); try {
    const conversationId = (await f.agent.snapshot()).conversationId;
    await f.agent.close(); const { preview: original, input } = await seedExpiredRoutine(f.directory, conversationId);
    await f.reopen(); await f.agent.proactive.wake();
    const page = await until(() => f.agent.proactive.inbox().page({ hidden: false, limit: 32 }), p => p.items.some(i => i.target.kind === 'routine_proposal' && i.target.proposalId === original.proposalId));
    const item = page.items.find(i => i.target.kind === 'routine_proposal' && i.target.proposalId === original.proposalId)!;
    await f.reopen();
    const authorized = await f.agent.proactive.inbox().get({ itemId: item.itemId }); assert.deepEqual(authorized, item);
    const service = () => f.agent.proactive.routines(); const views: import('@wivyn/contracts').RoutineProposalView[] = [];
    const client = { capabilities: () => f.agent.proactive.capabilities(), propose: (i: Parameters<ProactiveClient['propose']>[0]) => service().propose(i), proposal: async (i: { proposalId: string }) => (await service().proposal(i.proposalId))!, routine: async (i: { routineId: string }) => { const r = await service().routine(i.routineId); if (!r) throw new Error('not_found'); return r; } };
    const session = createRepairSession(), repair = createRoutineRepair(client, session, v => views.push(v)), expired = createExpiredReview(client, repair, session);
    const exact = (await service().proposal(original.proposalId))!; assert.equal(exact.state, 'expired');
    assert.equal(await expired.prepare(exact), true); await repair.refresh();
    assert.equal((await service().pendingProposals({ limit: 32 })).items.length, 0); assert.equal(f.sends(), 0);
    repair.change({ ...repair.state().draft!.value, content: 'Explicit recovered work', schedule: { kind: 'once', zone: 'UTC', at: '2099-01-01T00:00:00.000Z' } });
    repair.field('toolCalls', ''); assert.equal(repair.review(), null);
    repair.field('modelRequests', '3'); repair.field('toolCalls', '0'); repair.field('durationMs', '123457');
    const review = repair.review()!; await review.execute(); const replacement = views[0]!.proposal;
    assert.equal(replacement.routineId, original.routineId); assert.equal(replacement.conversationId, conversationId); assert.equal(replacement.expectedRevision, 0);
    assert.deepEqual(replacement.budget, { modelRequests: 3, toolCalls: 0, durationMs: 123457 });
    assert.notEqual(replacement.proposalId, original.proposalId); assert.notEqual(replacement.digest, original.digest);
    assert.equal(await service().routine(original.routineId), null); assert.equal(f.sends(), 0);
    assert.deepEqual(await service().propose(input), original); await assert.rejects(service().confirm({ proposalId: original.proposalId, digest: original.digest, expectedRevision: 0 }), /proposal_expired/);
    const confirmed = await service().confirm({ proposalId: replacement.proposalId, digest: replacement.digest, expectedRevision: 0 });
    await assert.rejects(service().propose({ ...review.input, proposalId: randomUUID() }), /conflict/);
    const occurrence = await service().runNow({ routineId: confirmed.routineId, expectedRevision: confirmed.revision, requestId: randomUUID() }); await f.agent.proactive.wake();
    const runs = await until(() => service().occurrences({ routineId: confirmed.routineId, limit: 32 }), p => p.items.some(o => o.occurrenceId === occurrence.occurrenceId && o.taskId));
    const bound = runs.items.find(o => o.occurrenceId === occurrence.occurrenceId)!;
    const binding = { conversationId, taskId: bound.taskId! };
    const detail = (await until(() => f.agent.proactive.tasks().history.task(binding), d => d?.task.status === 'completed'))!;
    const result = (await f.agent.proactive.tasks().history.result(detail.resultId!))!;
    assert.equal(result.answer, 'SYNTHETIC_COMMITTED_RESULT'); assert.equal(result.routineId, confirmed.routineId); assert.equal(result.occurrenceId, occurrence.occurrenceId);
    assert.deepEqual(detail.execution!.limit, replacement.budget);
    assert.equal(detail.execution!.modelRequests, 1); assert.equal(detail.execution!.toolCalls, 0); await f.agent.proactive.wake();
    const sends = f.sends(); await f.reopen(true);
    assert.deepEqual(await service().routine(confirmed.routineId), confirmed); assert.deepEqual((await service().proposal(original.proposalId))!.proposal, original);
    assert.deepEqual(await f.agent.proactive.tasks().history.task(binding), detail); assert.deepEqual(await f.agent.proactive.tasks().history.result(result.resultId), result);
    assert.deepEqual(await f.agent.proactive.inbox().get({ itemId: item.itemId }), item); assert.equal(f.sends(), sends);
  } finally { await f.close(); }
});

for (const kind of ['request', 'zero_tools', 'tool', 'deadline'] as const) test(`routine raw ${kind} review reaches native physical gates and preserves chosen accounting across reopen`, { timeout: 30000 }, async t => {
  const { createRoutineRepair, createRepairSession } = await import('../../renderer/src/features/routines/repair-controller.js');
  let implementations = 0;
  const f = await fixture({ mcpServers: [], web: { enabled: () => true, search: { id: 'offline', async search() { implementations++; return { sources: [], truncated: false }; } } } });
  try {
    const conversationId = (await f.agent.snapshot()).conversationId, service = () => f.agent.proactive.routines();
    const original = await service().propose({ conversationId, routineId: randomUUID(), proposalId: randomUUID(), expectedRevision: 0, title: 'Raw allowance gates', content: 'Exercise exact reviewed allowance', capabilities: await f.agent.proactive.capabilities(), budget: DEFAULT_EXECUTION_BUDGET, schedule: { kind: 'once', zone: 'UTC', at: '2099-01-01T00:00:00.000Z' } });
    // Pending first-time revision and confirmed modification share the same controller.
    const source = kind === 'request' ? original : await service().confirm({ proposalId: original.proposalId, digest: original.digest, expectedRevision: 0 });
    const shown: import('@wivyn/contracts').RoutineProposalView[] = []; let proposals = 0;
    const repair = createRoutineRepair({ capabilities: () => f.agent.proactive.capabilities(), async propose(input) { proposals++; return service().propose(input); }, proposal: async input => (await service().proposal(input.proposalId))! }, createRepairSession(), v => shown.push(v));
    repair.open(source); await repair.refresh();
    const pendingBefore = await service().pendingProposals({ limit: 32 });
    for (const [key, text] of [['modelRequests', '32.000000000000001'], ['toolCalls', ''], ['durationMs', '1000.00000000000001']] as const) {
      repair.field(key, text); assert.equal(repair.review(), null); repair.field(key, String(source.budget[key]));
    }
    assert.equal(proposals, 0); assert.deepEqual(await service().pendingProposals({ limit: 32 }), pendingBefore); assert.equal(f.sends(), 0);
    const chosen = { modelRequests: kind === 'request' ? 1 : 4, toolCalls: kind === 'tool' ? 1 : 0, durationMs: kind === 'deadline' ? 1001 : 123457 };
    for (const key of ['modelRequests', 'toolCalls', 'durationMs'] as const) repair.field(key, String(chosen[key]));
    const review = repair.review()!; await review.execute(); const preview = shown[0]!.proposal;
    assert.deepEqual(preview.budget, chosen); assert.equal(preview.routineId, original.routineId); assert.equal(preview.conversationId, conversationId);
    assert.deepEqual(await service().routine(original.routineId), kind === 'request' ? null : source);
    assert.equal((await f.agent.proactive.tasks().history.page({ conversationId })).items.length, 0);
    const confirmed = await service().confirm({ proposalId: preview.proposalId, digest: preview.digest, expectedRevision: preview.expectedRevision });
    if (kind === 'deadline') t.mock.method(f.agent.proactive.tasks(), 'recover', async () => {});
    else if (kind === 'request') f.retry();
    else { f.tool('web_search', () => {}); f.repeatTools(); }
    const run = await service().runNow({ routineId: confirmed.routineId, expectedRevision: confirmed.revision, requestId: randomUUID() }); await f.agent.proactive.wake();
    const runs = await until(() => service().occurrences({ routineId: confirmed.routineId, limit: 32 }), p => p.items.some(o => o.occurrenceId === run.occurrenceId && o.taskId));
    const binding = { conversationId, taskId: runs.items.find(o => o.occurrenceId === run.occurrenceId)!.taskId! };
    const admitted = (await f.agent.proactive.tasks().history.task(binding))!;
    assert.deepEqual(admitted.execution!.limit, chosen);
    if (kind === 'deadline') {
      assert.equal(admitted.execution!.modelRequests, 0); assert.equal(f.sends(), 0);
      await until(async () => Date.now(), now => now >= Date.parse(admitted.execution!.deadline)); await f.reopen();
    }
    const stopped = (await until(() => f.agent.proactive.tasks().history.task(binding), d => d?.execution?.stopped === true))!;
    const sends = kind === 'deadline' ? 0 : kind === 'tool' ? 2 : 1, tools = kind === 'tool' ? 1 : 0;
    assert.equal(stopped.task.status, 'needs_attention'); assert.equal(f.sends(), sends); assert.equal(implementations, tools);
    assert.equal(stopped.execution!.modelRequests, sends); assert.equal(stopped.execution!.toolCalls, tools); assert.deepEqual(stopped.execution!.limit, chosen);
    assert.equal(stopped.execution!.deadline, admitted.execution!.deadline);
    // Later allowance changes do not rewrite the original task, consumption or absolute deadline.
    repair.open(confirmed); await repair.refresh(); repair.field('durationMs', '222222'); repair.field('modelRequests', '8');
    const later = repair.review()!; await later.execute(); const laterPreview = shown.at(-1)!.proposal;
    const revised = await service().confirm({ proposalId: laterPreview.proposalId, digest: laterPreview.digest, expectedRevision: confirmed.revision });
    assert.deepEqual(await f.agent.proactive.tasks().history.task(binding), stopped);
    await f.reopen(true);
    assert.deepEqual(await service().routine(revised.routineId), revised); assert.deepEqual(await f.agent.proactive.tasks().history.task(binding), stopped);
    assert.deepEqual((await service().proposal(preview.proposalId))!.proposal, preview); assert.equal(f.sends(), sends); assert.equal(implementations, tools); repair.dispose();
  } finally { await f.close(); }
});

test('exact occurrence v13 uses direct bounded zero-commit reads for a genuine 33rd reservation, admission, result and keyless reopen', { timeout: 30_000 }, async t => {
  const { seedRunHistory } = await import('../../../tests/desktop/routine-run-setup.js');
  const { occurrenceGetRequest } = await import('./occurrence-get-service.js');
  const { OccurrenceGetRequestSchema, validateOccurrenceGetReply } = await import('@wivyn/contracts');
  const { MessageChannel } = await import('node:worker_threads');
  const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  const { Documents } = await import('./routines/storage.js');
  let harness!: Harness; const open = Harness.open.bind(Harness);
  t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => { harness = await open(...args); return harness; });
  const f = await fixture();
  try {
    const conversationId = (await f.agent.snapshot()).conversationId;
    await f.agent.close(); const seeded = await seedRunHistory(f.directory, conversationId);
    // fixture.reopen closes an already-closed Agent idempotently, then opens the same native store.
    await f.reopen();
    const service = () => f.agent.proactive.routines();
    const control = { routineId: seeded.routine.routineId, expectedRevision: 1, requestId: randomUUID() };
    const ack = await service().runNow(control);
    assert.equal(ack.status, 'reserved'); assert.equal(ack.taskId, null);
    const page = await service().occurrences({ routineId: control.routineId, limit: 32 });
    assert.equal(page.items.length, 32); assert.ok(page.next); assert.ok(!page.items.some(o => o.occurrenceId === ack.occurrenceId));
    const request = OccurrenceGetRequestSchema.parse({ schemaVersion: 13, id: randomUUID(), operation: 'occurrence_get', input: { conversationId, routineId: control.routineId, occurrenceId: ack.occurrenceId } });
    await f.agent.proactive.wake();
    const task = await until(() => f.agent.proactive.tasks().history.page({ conversationId }), p => p.items[0]?.status === 'completed');
    const binding = { conversationId, taskId: task.items[0]!.taskId };
    const report = (await f.agent.proactive.tasks().history.result(task.items[0]!.resultId!))!;
    assert.equal(report.occurrenceId, ack.occurrenceId); assert.equal(report.routineId, control.routineId);
    await f.agent.proactive.tasks().archive({ ...binding, archived: true });
    const ended = await service().end({ routineId: control.routineId, expectedRevision: 1, requestId: randomUUID() }); assert.equal(ended.status, 'ended');
    await f.agent.updateConversation({ action: 'archive', conversationId, archived: true });
    await f.agent.proactive.wake(); f.agent.proactive.seal();
    assert.deepEqual(await service().runNow(control), ack, 'mutation retry returns original reservation rather than refreshed state');
    let reads = 0, lookups = 0, commits = 0;
    const snapshot = harness.snapshot.bind(harness);
    t.mock.method(harness, 'snapshot', (async (...args: unknown[]) => { reads++; if (args[0] === Documents) assert.match(String(args[1]), /^(routine|occurrence)\//); return (snapshot as (...a: unknown[]) => Promise<unknown>)(...args); }) as typeof harness.snapshot);
    const conversation = harness.conversation.bind(harness); const seen = new WeakSet<object>();
    t.mock.method(harness, 'conversation', async (...args: Parameters<typeof conversation>) => {
      lookups++; const handle = await conversation(...args);
      if (handle && !seen.has(handle)) { seen.add(handle); const view = handle.viewState.bind(handle); t.mock.method(handle, 'viewState', async (...args: Parameters<typeof view>) => { reads++; return view(...args); }); }
      return handle;
    });
    const unsub = harness.subscribeCommits(() => { commits++; }); const sends = f.sends();
    const read = async (raw = request) => { reads = 0; lookups = 0;
      const { port1, port2 } = new MessageChannel();
      let result: Awaited<ReturnType<typeof occurrenceGetRequest>>;
      try {
        port2.once('message', async input => { port2.postMessage(await occurrenceGetRequest(f.agent, input)); });
        result = await new Promise((resolve, reject) => { port1.once('message', reply => { try { resolve(validateOccurrenceGetReply(reply, raw)); } catch (error) { reject(error); } }); port1.postMessage(raw); });
      } finally { port1.close(); port2.close(); } assert.ok(reads <= 8, `reads=${reads}`); assert.ok(lookups <= 1); assert.equal(commits, 0); assert.equal(f.sends(), sends); return result; };
    const exact = await read(); assert.equal(exact.kind, 'occurrence_get'); if (exact.kind !== 'occurrence_get') throw new Error('missing exact');
    assert.equal(exact.value.occurrence.taskId, binding.taskId); assert.equal(exact.value.occurrence.revision, 1);
    for (const changed of [{ conversationId: randomUUID() }, { routineId: randomUUID() }, { occurrenceId: randomUUID() }]) { const reply = await read({ ...request, input: { ...request.input, ...changed } }); assert.equal(reply.kind, 'error'); if (reply.kind === 'error') assert.equal(reply.code, 'not_found'); }
    unsub(); t.mock.restoreAll();
    t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => { harness = await open(...args); return harness; });
    await f.reopen(true); const reopened = await occurrenceGetRequest(f.agent, request); assert.equal(reopened.kind, 'occurrence_get'); if (reopened.kind === 'occurrence_get') assert.equal(reopened.value.occurrence.taskId, binding.taskId);
    assert.deepEqual(await f.agent.proactive.tasks().history.result(report.resultId), report); assert.equal(f.sends(), sends);
    const later = await service().occurrences({ routineId: control.routineId, limit: 32, cursor: (await service().occurrences({ routineId: control.routineId, limit: 32 })).next! });
    assert.equal(later.items[0]!.occurrenceId, ack.occurrenceId);
    // Preserve and safely reject a present corrupt keyed row.
    await harness.commit(async tx => { (await tx.doc(Documents, `occurrence/${ack.occurrenceId}`, null)).json = '{}'; }, context);
    const corrupt = await occurrenceGetRequest(f.agent, request); assert.equal(corrupt.kind, 'error'); if (corrupt.kind === 'error') assert.equal(corrupt.code, 'corrupt_store');
  } finally { await f.close(); }
});

test('confirmed revision recovery retains edited definition through exact inspection/adoption, separate preview/confirmation, native selected execution and keyless reopen', { timeout: 30000 }, async () => {
  const { createRepairSession, createRoutineRepair } = await import('../../renderer/src/features/routines/repair-controller.js');
  const workspace = await mkdtemp(join(tmpdir(), 'wivyn-revision-recovery-'));
  await writeFile(join(workspace, 'report.txt'), 'RECOVERED_REVISION_NATIVE_FACT');
  let searches = 0;
  const f = await fixture({ mcpServers: [], web: { enabled: () => true, search: { id: 'offline', async search() { searches++; return { sources: [], truncated: false }; } } } }, workspace);
  try {
    const conversationId = (await f.agent.snapshot()).conversationId, service = () => f.agent.proactive.routines();
    const capabilities = await f.agent.proactive.capabilities(), selected = capabilities.find(c => c.label.startsWith('Read workspace'))!;
    const p = await service().propose({ conversationId, routineId: randomUUID(), proposalId: randomUUID(), expectedRevision: 0, title: 'Saved original', content: 'Earlier admitted instructions', capabilities: [selected], budget: { modelRequests: 3, toolCalls: 1, durationMs: 123457 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-01-01T00:00:00.000Z' } });
    const original = await service().confirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: 0 });
    async function run(routine: typeof original) {
      const requestId = randomUUID(); const ack = await service().runNow({ routineId: routine.routineId, expectedRevision: routine.revision, requestId }); await f.agent.proactive.wake();
      const occurrence = (await until(() => service().occurrences({ routineId: routine.routineId, limit: 32 }), p => p.items.some(o => o.occurrenceId === ack.occurrenceId && o.taskId))).items.find(o => o.occurrenceId === ack.occurrenceId)!;
      const binding = { conversationId, taskId: occurrence.taskId! };
      const detail = (await until(() => f.agent.proactive.tasks().history.task(binding), d => d?.task.status === 'completed'))!;
      const result = (await f.agent.proactive.tasks().history.result(detail.resultId!))!;
      await f.agent.proactive.wake(); return { requestId, ack, occurrence, binding, detail, result };
    }
    const earlier = await run(original); const sends = f.sends();
    const session = createRepairSession(), views: import('@wivyn/contracts').RoutineProposalView[] = [];
    // Exact reads and proposals go through the production private handler and shared schemas.
    const client = {
      capabilities: () => f.agent.proactive.capabilities(),
      async propose(input: Parameters<ProactiveClient['propose']>[0]) { const reply = await proactiveRequest(f.agent, { schemaVersion: 7, id: randomUUID(), operation: 'routine_propose', input }); if (reply.kind !== 'proposal') throw new Error(reply.kind === 'error' ? reply.code : 'runtime_unavailable'); return reply.value; },
      async proposal(input: { proposalId: string }) { const reply = await proactiveRequest(f.agent, { schemaVersion: 7, id: randomUUID(), operation: 'routine_proposal_get', input }); if (reply.kind !== 'proposal_view') throw new Error('runtime_unavailable'); return reply.value; },
      async routine(input: { routineId: string }) { const reply = await proactiveRequest(f.agent, { schemaVersion: 7, id: randomUUID(), operation: 'routine_get', input }); if (reply.kind !== 'routine') throw new Error(reply.kind === 'error' ? reply.code : 'runtime_unavailable'); return reply.value; },
    };
    const repair = createRoutineRepair(client, session, p => views.push(p)); repair.open(original); await repair.refresh();
    repair.change({ ...session.draft()!.value, title: 'Recovered title', content: 'Reviewed recovered instructions', schedule: { kind: 'weekly', zone: 'Asia/Tokyo', time: '14:05', weekdays: [2, 6] } });
    const paused = await service().pause({ routineId: original.routineId, expectedRevision: original.revision, requestId: randomUUID() });
    const refused = repair.review()!; await assert.rejects(refused.execute(), /conflict/); assert.ok(repair.state().conflict);
    repair.field('modelRequests', ' 04 '); repair.field('toolCalls', ''); repair.field('durationMs', '1e3');
    const retained = structuredClone(session.draft()); await repair.refresh(); await repair.inspectRevision(); assert.deepEqual(session.draft(), retained);
    assert.deepEqual(repair.state().inspection.current, paused); repair.cancelInspection(); assert.equal(session.draft()!.expectedRevision, 1);
    await repair.inspectRevision(); assert.equal(repair.adoptRevision(), true); assert.deepEqual(session.draft(), { ...retained, expectedRevision: paused.revision });
    assert.equal(repair.review(), null); repair.field('toolCalls', '1'); repair.field('durationMs', '123458');
    const review = repair.review()!; assert.notEqual(review.input.proposalId, refused.input.proposalId); await review.execute();
    const preview = views[0]!.proposal; assert.deepEqual(preview.capabilities, [selected]); assert.equal(preview.expectedRevision, paused.revision);
    assert.deepEqual(await service().routine(original.routineId), paused); assert.equal(f.sends(), sends);
    assert.equal((await f.agent.proactive.tasks().history.page({ conversationId })).items.length, 1);
    const confirmed = await service().confirm({ proposalId: preview.proposalId, digest: preview.digest, expectedRevision: preview.expectedRevision });
    assert.equal(confirmed.status, 'active'); assert.equal(confirmed.content, 'Reviewed recovered instructions');
    // Later/unselected Web remains excluded. The actual native workspace implementation runs.
    f.tool('read_text_file', () => {}, { path: 'report.txt' }); const start = f.requests.length;
    const recovered = await run(confirmed);
    assert.deepEqual(recovered.detail.execution!.limit, preview.budget); assert.equal(recovered.detail.execution!.modelRequests, 2); assert.equal(recovered.detail.execution!.toolCalls, 1);
    assert.match(JSON.stringify(f.requests.slice(start)), /RECOVERED_REVISION_NATIVE_FACT/);
    assert.match(JSON.stringify(f.requests[start]!.messages), /Reviewed recovered instructions/);
    assert.ok(f.requests.slice(start).every(r => r.tools?.some(t => t.function.name === 'read_text_file') && !r.tools?.some(t => t.function.name === 'web_search'))); assert.equal(searches, 0);
    assert.equal(recovered.result.routineId, confirmed.routineId); assert.equal(recovered.result.occurrenceId, recovered.occurrence.occurrenceId);
    assert.deepEqual(await f.agent.proactive.tasks().history.task(earlier.binding), earlier.detail);
    const terminalSends = f.sends(); await f.reopen(true);
    assert.deepEqual(await service().routine(confirmed.routineId), confirmed);
    for (const record of [earlier, recovered]) {
      assert.deepEqual(await f.agent.proactive.tasks().history.task(record.binding), record.detail);
      assert.deepEqual(await f.agent.proactive.tasks().history.result(record.result.resultId), record.result);
      assert.deepEqual(await service().runNow({ routineId: confirmed.routineId, expectedRevision: record.ack.revision, requestId: record.requestId }), record.ack);
    }
    assert.equal(f.sends(), terminalSends); repair.dispose();
  } finally { await f.close(); await rm(workspace, { recursive: true, force: true }); }
});

test('adopting one inspected revision never rebases subsequent proposal/confirmation conflicts or revives an ended routine', { timeout: 30000 }, async () => {
  const { createRepairSession, createRoutineRepair } = await import('../../renderer/src/features/routines/repair-controller.js');
  const f = await fixture(); try {
    const conversationId = (await f.agent.snapshot()).conversationId, service = () => f.agent.proactive.routines();
    const p = await service().propose({ conversationId, routineId: randomUUID(), proposalId: randomUUID(), expectedRevision: 0, title: 'Revision races', content: 'Saved', capabilities: [], budget, schedule: { kind: 'once', zone: 'UTC', at: '2099-01-01T00:00:00.000Z' } });
    let r = await service().confirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: 0 });
    const session = createRepairSession(), views: import('@wivyn/contracts').RoutineProposalView[] = [];
    const repair = createRoutineRepair({ capabilities: () => f.agent.proactive.capabilities(), propose: i => service().propose(i), proposal: async i => (await service().proposal(i.proposalId))!, routine: async i => (await service().routine(i.routineId))! }, session, p => views.push(p));
    repair.open(r); await repair.refresh(); repair.change({ ...session.draft()!.value, content: 'Retain across every race' });
    r = await service().pause({ routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() });
    await assert.rejects(repair.review()!.execute(), /conflict/); await repair.inspectRevision(); assert.equal(repair.adoptRevision(), true);
    r = await service().resume({ routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() });
    await assert.rejects(repair.review()!.execute(), /conflict/); assert.equal(session.draft()!.expectedRevision, 2);
    await repair.inspectRevision(); assert.equal(repair.adoptRevision(), true); await repair.review()!.execute();
    const preview = views[0]!.proposal;
    r = await service().pause({ routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() });
    await assert.rejects(service().confirm({ proposalId: preview.proposalId, expectedRevision: preview.expectedRevision, digest: preview.digest }), /conflict/);
    assert.equal(session.draft(), null, 'confirmation-time conflict does not reopen an immutable preview');
    repair.open(r); await repair.refresh();
    r = await service().end({ routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() });
    await assert.rejects(repair.review()!.execute(), /conflict/); await repair.inspectRevision(); assert.equal(repair.adoptRevision(), false);
    assert.deepEqual(await service().routine(r.routineId), r); assert.equal(f.sends(), 0);
  } finally { await f.close(); }
});

test('Run now custody comparison: complete authorized production path stays within twelve reads, preserves original ACK/task accounting and converges across keyless reopen', { timeout: 30_000 }, async t => {
  const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  const { RunNowCompareRequestSchema, validateRunNowCompareReply } = await import('@wivyn/contracts');
  const { runNowCompareRequest } = await import('./run-now-compare-service.js');
  const { MessageChannel } = await import('node:worker_threads');
  let harness!: Harness; const open = Harness.open.bind(Harness);
  t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => { harness = await open(...args); return harness; });
  const f = await fixture();
  try {
    const conversationId = (await f.agent.snapshot()).conversationId;
    const service = f.agent.proactive.routines();
    const p = await service.propose({ conversationId, proposalId: randomUUID(), routineId: randomUUID(), expectedRevision: 0, title: 'Durable original request', content: 'Exact immutable work', capabilities: [], budget: { modelRequests: 3, toolCalls: 0, durationMs: 123457 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T00:00:00.000Z' } });
    const r = await service.confirm({ proposalId: p.proposalId, expectedRevision: 0, digest: p.digest });
    const control = { routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() };
    const input = { ...control, conversationId }, ack = await service.runNow(control);
    await f.agent.proactive.wake();
    const current = await until(() => service.occurrence({ conversationId, routineId: r.routineId, occurrenceId: ack.occurrenceId }), v => v.occurrence.status === 'settled');
    const binding = { conversationId, taskId: current.occurrence.taskId! };
    const before = await f.agent.proactive.tasks().history.task(binding);
    assert.equal(before!.task.status, 'completed'); assert.equal(before!.execution!.modelRequests, 1);
    await service.end({ routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() });
    await f.agent.updateConversation({ action: 'archive', conversationId, archived: true });
    f.agent.proactive.seal();
    let reads = 0, handles = 0, commits = 0;
    const snapshot = harness.snapshot.bind(harness), conversation = harness.conversation.bind(harness);
    const seen = new WeakSet<object>();
    t.mock.method(harness, 'snapshot', (async (...args: unknown[]) => { reads++; return (snapshot as (...a: unknown[]) => Promise<unknown>)(...args); }) as typeof harness.snapshot);
    t.mock.method(harness, 'conversation', async (...args: Parameters<typeof conversation>) => {
      handles++; const handle = await conversation(...args);
      if (handle && !seen.has(handle)) { seen.add(handle); const view = handle.viewState.bind(handle); t.mock.method(handle, 'viewState', async (...a: Parameters<typeof view>) => { reads++; return view(...a); }); }
      return handle;
    });
    const unsubscribe = harness.subscribeCommits(() => { commits++; }); const sends = f.sends();
    const request = RunNowCompareRequestSchema.parse({ schemaVersion: 14, id: randomUUID(), operation: 'run_now_compare', input });
    const { port1, port2 } = new MessageChannel();
    try {
      port2.on('message', raw => { void runNowCompareRequest(f.agent, raw).then(reply => port2.postMessage(reply)); });
      const response = new Promise<unknown>(resolve => port1.once('message', resolve)); port1.postMessage(request);
      const reply = validateRunNowCompareReply(await response, request);
      assert.equal(reply.kind, 'run_now_compare'); if (reply.kind !== 'run_now_compare') throw new Error();
      assert.deepEqual(reply.value, { input, disposition: 'accepted', acknowledgement: ack });
      assert.ok(reads <= 12, `complete reads=${reads}`); assert.ok(handles <= 1); assert.equal(commits, 0); assert.equal(f.sends(), sends);
    } finally { port1.close(); port2.close(); unsubscribe(); }
    assert.deepEqual(await service.runNow(control), ack); assert.deepEqual(await f.agent.proactive.tasks().history.task(binding), before);
    await f.reopen(true);
    const reply = await runNowCompareRequest(f.agent, request); assert.equal(reply.kind, 'run_now_compare');
    if (reply.kind === 'run_now_compare') assert.deepEqual(reply.value, { input, disposition: 'accepted', acknowledgement: ack });
    assert.deepEqual(await f.agent.proactive.tasks().history.task(binding), before); assert.equal(f.sends(), sends);
    assert.ok(context);
  } finally { await f.close(); }
});
