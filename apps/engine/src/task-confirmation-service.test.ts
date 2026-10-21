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
  const proposal = await agent.proactive.routines().propose({ proposalId: randomUUID(), routineId: randomUUID(), conversationId: source, expectedRevision: 0, title: 'Provenance read', content: 'Saved original source', capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 60000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T00:00:00.000Z' } });
  const routine = await agent.proactive.routines().confirm({ proposalId: proposal.proposalId, digest: proposal.digest, expectedRevision: 0 });
  const occurrence = await agent.proactive.routines().runNow({ routineId: routine.routineId, expectedRevision: routine.revision, requestId: randomUUID() });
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
      const { occurrenceGetRequest } = await import('./occurrence-get-service.js');
      const exact = await occurrenceGetRequest(agent, { schemaVersion: 13, id: randomUUID(), operation: 'occurrence_get', input: { conversationId: source, routineId: routine.routineId, occurrenceId: occurrence.occurrenceId } });
      assert.equal(exact.kind, 'error'); if (exact.kind === 'error') assert.equal(exact.code, 'not_found');
      assert.equal(calls, baseline); await agent.close();
      harness = await Harness.open(await openNodeSqliteStorage(join(directory, 'session.sqlite')), { registry: createRegistry(), models: provider.models, onReport() {} }, context);
    }
  } finally {
    await agent.close(); await harness.close(context); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, { recursive: true, force: true });
  }
});

test('configured ordered nondefault review crosses real Main disk custody and private comparison unchanged after complete controller/Engine reopen', async () => {
  const { mkdir } = await import('node:fs/promises');
  const { createTaskCustody } = await import('../../desktop/src/task-confirmations.js');
  const { createManualConfiguration } = await import('../../renderer/src/features/tasks/manual-configuration.js');
  const { DEFAULT_EXECUTION_BUDGET } = await import('@wivyn/contracts');
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-configured-custody-'));
  const workspace = join(directory, 'workspace'); await mkdir(workspace);
  const options = { dataDirectory: join(directory, 'data'), provider: providerFromEnvironment({}), workspace, execution: { mcpServers: [], web: { enabled: () => true, search: { id: 'offline', async search() { throw new Error('inspection_must_not_execute'); } } } } };
  let agent = await openAgent(options); let forwards = 0;
  const ports = {
    async compare(input: import('@wivyn/contracts').ReviewedTaskAdmission) {
      const request = TaskAdmissionCompareRequestSchema.parse({ schemaVersion: 12, id: randomUUID(), operation: 'task_admission_compare', input });
      const reply = validateTaskAdmissionCompareReply(await taskAdmissionCompareRequest(agent, request), request);
      if (reply.kind !== 'task_admission_compare') throw new Error('comparison unavailable'); return reply.value;
    },
    async forward(input: import('@wivyn/contracts').ReviewedTaskAdmission) { forwards++; await agent.proactive.admit(input); throw new Error('lost committed ACK'); },
  };
  try {
    const conversationId = (await agent.snapshot()).conversationId;
    const configuration = createManualConfiguration(() => agent.proactive.capabilities(), DEFAULT_EXECUTION_BUDGET, { conversationId, content: 'Exact ordered custody review 中文', retryOf: null });
    await configuration.refresh(); configuration.field('modelRequests', '2'); configuration.field('toolCalls', '0'); configuration.field('durationMs', '123457');
    const input = configuration.review()!; assert.equal(input.capabilities.length, 2);
    let custody = await createTaskCustody(join(directory, 'confirmations.json'), ports);
    await assert.rejects(custody.confirm(input), /lost committed ACK/);
    const before = await agent.proactive.tasks().history.task({ conversationId, taskId: input.taskId });
    custody.seal(); await custody.drain(); await agent.close(); agent = await openAgent(options);
    custody = await createTaskCustody(join(directory, 'confirmations.json'), ports);
    assert.deepEqual(await custody.read(input), input);
    const proof = await custody.reconcile(input); assert.deepEqual(proof, { input, disposition: 'matched' }); assert.equal(forwards, 1);
    assert.deepEqual(await agent.proactive.tasks().history.task({ conversationId, taskId: input.taskId }), before);
    await assert.rejects(ports.compare({ ...input, capabilities: [...input.capabilities].reverse() }), /comparison unavailable/);
    await assert.rejects(ports.compare({ ...input, budget: { ...input.budget, durationMs: 123458 } }), /comparison unavailable/);
    await agent.execution.revokeWeb(); assert.deepEqual(await custody.reconcile(input), proof);
    await custody.acknowledge(proof); assert.deepEqual(await custody.summaries(), []); assert.equal(forwards, 1);
  } finally { await agent.close(); await rm(directory, { recursive: true, force: true }); }
});
