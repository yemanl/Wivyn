import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAgent } from './agent.js';
import { providerFromEnvironment } from './provider.js';
import { TaskAdmissionCompareRequestSchema, validateTaskAdmissionCompareReply } from '@wivyn/contracts';
import { taskAdmissionCompareRequest } from './task-confirmation-service.js';

test('production private comparison roundtrip: keyless absent/admitted, full-review proof, unchanged lifecycle and full reopen', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-task-compare-'));
  let agent = await openAgent({ dataDirectory: directory, provider: providerFromEnvironment({}) });
  try {
    const origin = (await agent.snapshot()).conversationId;
    const input = { conversationId: origin, taskId: randomUUID(), requestId: randomUUID(), content: 'Exact private reviewed task', budget: { modelRequests: 4, toolCalls: 3, durationMs: 9000 }, capabilities: [], retryOf: null };
    const request = () => TaskAdmissionCompareRequestSchema.parse({ schemaVersion: 12, id: randomUUID(), operation: 'task_admission_compare', input });
    let req = request(); let reply = validateTaskAdmissionCompareReply(await taskAdmissionCompareRequest(agent, req), req);
    assert.equal(reply.kind, 'task_admission_compare'); if (reply.kind !== 'task_admission_compare') return; assert.equal(reply.value.disposition, 'absent');
    await agent.proactive.admit(input);
    const binding = { taskId: input.taskId, conversationId: origin }; const before = await agent.proactive.tasks().history.task(binding);
    req = request(); reply = validateTaskAdmissionCompareReply(await taskAdmissionCompareRequest(agent, req), req);
    assert.equal(reply.kind, 'task_admission_compare'); if (reply.kind !== 'task_admission_compare') return; assert.deepEqual(reply.value, { input, disposition: 'matched' });
    assert.deepEqual(await agent.proactive.tasks().history.task(binding), before);
    for (const change of [{ ...input, content: 'edited' }, { ...input, capabilities: [{ id: randomUUID(), label: 'New grant cannot prove old review' }] }]) {
      const changed = TaskAdmissionCompareRequestSchema.parse({ ...req, input: change }); const result = await taskAdmissionCompareRequest(agent, changed);
      assert.equal(result.kind, 'error');
    }
    await agent.close(); agent = await openAgent({ dataDirectory: directory, provider: providerFromEnvironment({}) });
    req = request(); reply = validateTaskAdmissionCompareReply(await taskAdmissionCompareRequest(agent, req), req);
    assert.equal(reply.kind, 'task_admission_compare'); if (reply.kind === 'task_admission_compare') assert.equal(reply.value.disposition, 'matched');
    assert.deepEqual(await agent.proactive.tasks().history.task(binding), before);
    assert.equal((await agent.listConversations()).conversations.length, 1);
  } finally { await agent.close(); await rm(directory, { recursive: true, force: true }); }
});

test('production source registration refuses owned/forked native chats despite exact public registry and ledger mapping', async () => {
  const { createServer } = await import('node:http');
  const { Harness, createRegistry, defineDoc } = await import('@earendil-works/pi-durable');
  const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
  const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-source-provenance-'));
  let calls = 0;
  let ownerDispatched!: () => void; let ownerFailed!: (error: Error) => void;
  const ownerRequest = new Promise<void>((resolve, reject) => { ownerDispatched = resolve; ownerFailed = reject; });
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk; calls++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (JSON.parse(body).messages.some((message: { role: string; content: unknown }) => message.role === 'user' && message.content === 'HOLD native source owner')) {
      res.write(': synthetic owner held\n\n'); ownerDispatched(); return;
    }
    res.end(`data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: 'Native provenance answer' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const provider = providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'synthetic' });
  // These tokens reopen the existing app documents; no upstream table access.
  const Index = defineDoc<{ conversations: { conversationId: string; nativeId: number; title: string; createdAt: string; updatedAt: string; archived: boolean }[] }>({ kind: 'wivyn.conversations', version: 1, scope: 'session', initial: () => ({ conversations: [] }) });
  const Ledger = defineDoc<{ conversationId: string; requests: { requestId: string; message: string }[] }>({ kind: 'wivyn.admissions', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ conversationId: randomUUID(), requests: [] }) });
  let agent = await openAgent({ dataDirectory: directory, provider: providerFromEnvironment({}) });
  const source = (await agent.createConversation()).conversationId;
  await agent.close();
  let harness = await Harness.open(await openNodeSqliteStorage(join(directory, 'session.sqlite')), { registry: createRegistry(), models: provider.models, onReport() {} }, context);
  try {
    const root = await harness.root(context); await root.configure({ model: provider.model! }, context);
    const requestId = randomUUID(); await root.submit({ type: 'input', content: 'Synthetic native metadata seed', requestId }, context); await root.waitForIdle(context);
    const seed = await harness.commit(async tx => ({ submission: await tx.submissionByRequest(root.id, requestId) }), context);
    assert.ok(seed.submission?.type === 'input' && seed.submission.status === 'done');
    const answer = seed.submission.answer;
    const fork = await harness.commit(async tx => {
      const result = await tx.forkConversation(root.id, answer, { ownership: { kind: 'ownerless' } });
      (await tx.doc(Ledger, result.id)).conversationId = source; return result;
    }, context);
    const deadline = setTimeout(() => ownerFailed(new Error('Synthetic native owner did not dispatch')), 5000);
    try {
      await root.submit({ type: 'input', content: 'HOLD native source owner', requestId: randomUUID() }, context);
      await ownerRequest;
    } finally { clearTimeout(deadline); }
    const activeTasks = await harness.commit(tx => tx.scanTasks({ conversationId: root.id }, 32), context);
    const owner = activeTasks.items.find(task => task.state.status !== 'terminal'); assert.ok(owner);
    const child = await harness.createConversation({ ownership: { kind: 'task', taskId: owner.id }, init: async (tx, nativeId) => { (await tx.doc(Ledger, nativeId)).conversationId = source; } }, context);
    for (const target of [child, fork]) {
      await harness.commit(async tx => { (await tx.doc(Index)).conversations.find(e => e.conversationId === source)!.nativeId = target.id; }, context);
      await harness.close(context);
      agent = await openAgent({ dataDirectory: directory, provider: providerFromEnvironment({}) });
      const input = { conversationId: source, taskId: randomUUID(), requestId: randomUUID(), content: 'Registered public ID cannot prove ordinary native ownership', capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 60000 }, retryOf: null };
      const request = TaskAdmissionCompareRequestSchema.parse({ schemaVersion: 12, id: randomUUID(), operation: 'task_admission_compare', input });
      const baseline = calls; const reply = await taskAdmissionCompareRequest(agent, request);
      assert.equal(reply.kind, 'error'); if (reply.kind === 'error') assert.equal(reply.code, 'not_found');
      assert.equal(calls, baseline); await agent.close();
      harness = await Harness.open(await openNodeSqliteStorage(join(directory, 'session.sqlite')), { registry: createRegistry(), models: provider.models, onReport() {} }, context);
    }
  } finally {
    await agent.close(); await harness.close(context); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, { recursive: true, force: true });
  }
});
