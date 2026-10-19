import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { Harness, createRegistry, defineExtension, defineTool } from '@earendil-works/pi-durable';
import type { AgentChange, ConversationId } from '@earendil-works/pi-durable';
import { Type } from '@earendil-works/pi-ai';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { providerFromEnvironment } from '../provider.js';
import { BackgroundTaskError, BackgroundTasksDoc, createBackgroundTaskService, hasBackgroundTaskHistory } from './service.js';
import { TASK_LIMITS, TaskCreateSchema, TaskViewSchema } from '@wivyn/contracts';
import type { TaskCreate } from '@wivyn/contracts';

async function until<T>(operation: () => Promise<T>, done: (value: T) => boolean, attempts = 400): Promise<T> {
  for (let i = 0; i < attempts; i++) { const value = await operation(); if (done(value)) return value; await pause(10); }
  throw new Error('native timeout');
}
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-tasks-'));
  const origin = randomUUID();
  const calls: { messages: { role: string; content: string }[]; tools?: { function: { name: string } }[] }[] = [];
  let hold = true;
  let toolMode = false;
  let effects = 0;
  const server = createServer(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    const input = JSON.parse(body); calls.push(input);
    const last = input.messages.findLast((m: { role: string }) => m.role === 'user').content;
    if (last.includes('FAIL_PROVIDER')) { response.writeHead(401); response.end('private synthetic diagnostic'); return; }
    if (hold && last.includes('HOLD')) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write(`data: ${JSON.stringify({ id: 'partial', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta: { role: 'assistant', content: 'provisional synthetic output' }, finish_reason: null }] })}\n\n`);
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const chunk = (delta: unknown, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    if (toolMode && !input.messages.some((m: { role: string }) => m.role === 'tool')) {
      response.end(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call1', type: 'function', function: { name: 'unsafe_effect', arguments: '{}' } }] }, null) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
    } else response.end(chunk({ role: 'assistant', content: `Answer: ${last}` }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const provider = providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'synthetic' });
  const unsafe = defineTool({ name: 'unsafe_effect', description: 'synthetic effect', parameters: Type.Object({}), replay: 'unsafe', callers: ['model'],
    async execute(_args, _runtime, ctx) { effects++; await new Promise<void>(resolve => ctx.abortSignal!.addEventListener('abort', () => { if (delayToolAbort) releaseAbort = resolve; else resolve(); }, { once: true })); return { output: [{ type: 'text', text: 'synthetic' }] }; },
  });
  const extension = defineExtension({ name: 'fixture', tools: [unsafe] });
  let ready = true;
  let allowed = true;
  let tools = false;
  let failPrepare = false;
  let configurations = 0;
  let authority: string[] = [];
  let explicit = true;
  let honorCeiling = true;
  let delayToolAbort = false;
  let releaseAbort: (() => void) | undefined;
  async function open() {
    const registry = createRegistry(); registry.install(extension);
    const harness = await Harness.open(await openNodeSqliteStorage(join(directory, 'session.sqlite')), { registry, models: ready ? provider.models : providerFromEnvironment({}).models, onReport() {} }, context);
    const root = await harness.root(context);
    const service = createBackgroundTaskService({ harness,
      async registered(tx, id) { return id === origin && (await tx.conversation(root.id)) !== undefined; },
      async configuration(_tx, _origin, ceiling) {
        configurations++;
        if (failPrepare && configurations % 2 === 0) throw new BackgroundTaskError('runtime_unavailable');
        if (!allowed) throw new BackgroundTaskError('policy_denied');
        return ready ? { agent: { model: provider.model!, extensions: [extension], ...(explicit ? { tools: tools ? [unsafe] : [] } : {}) } satisfies AgentChange, permissions: ceiling && honorCeiling ? authority.filter(p => ceiling.permissions.includes(p)) : authority } : null;
      },
    });
    return { harness, root, service };
  }
  return { directory, origin, calls, open, provider, baseUrl: `http://127.0.0.1:${address.port}/v1`,
    permissions(p: string[]) { authority = p; }, ignoreCeiling() { honorCeiling = false; }, inherited() { explicit = false; }, delayAbort() { delayToolAbort = true; }, releaseAbort() { delayToolAbort = false; releaseAbort?.(); }, input: (content = 'synthetic', taskId = randomUUID()): TaskCreate => ({ taskId, conversationId: origin, requestId: randomUUID(), content }),
    release() { hold = false; }, keyless() { ready = false; }, ready() { ready = true; }, revoke() { allowed = false; },
    tools() { tools = true; toolMode = true; }, omittedTool() { tools = false; toolMode = true; }, effects: () => effects, failPrepare() { failPrepare = true; configurations = 0; }, repair() { failPrepare = false; },
    async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, { recursive: true, force: true }); },
  };
}
const completed = (v: { status: string }) => v.status === 'completed';

test('real SQLite atomic create, concurrent retries, conflict/binding, independent chat and committed finality', async () => {
  const f = await fixture(); const { harness, root, service } = await f.open();
  try {
    await service.reconcile();
    const input = f.input('HOLD private');
    const [a, b] = await Promise.all([service.create(input), service.create({ ...input, content: '  HOLD private  ' })]);
    assert.equal(a.taskId, b.taskId); assert.equal(a.answer, null);
    await assert.rejects(service.create({ ...input, content: 'changed' }), /conflict/);
    await assert.rejects(service.create({ ...input, taskId: randomUUID() }), /conflict/);
    await assert.rejects(service.get({ ...input, conversationId: randomUUID() }), /invalid_input/);
    await assert.rejects(service.get({ taskId: input.taskId, conversationId: randomUUID() }), /not_found/);
    await root.configure({ model: f.provider.model!, tools: [], extensions: [] }, context);
    const submission = await root.submit({ type: 'input', content: 'independent ordinary chat', requestId: randomUUID() }, context);
    assert.equal((await submission.wait(context)).status, 'done');
    assert.equal((await service.get({ taskId: input.taskId, conversationId: f.origin })).status, 'running');
    const history = await root.context(context); assert.doesNotMatch(JSON.stringify(history), /HOLD private/);
    const doc = await harness.snapshot(BackgroundTasksDoc, context); assert.equal(doc?.tasks.length, 1);
    assert.notEqual(doc?.tasks[0]?.nativeId, root.id);
    const listed = await service.list(f.origin); assert.equal(listed.length, 1); assert.doesNotMatch(JSON.stringify(listed), /nativeId|tools/);
    assert.ok(f.calls.every(call => call.messages.filter(m => m.role === 'user').length === 1));
    await service.cancel({ taskId: input.taskId, conversationId: f.origin });
    const fresh = f.input('completed synthetic'); await service.create(fresh);
    const result = await until(() => service.get({ taskId: fresh.taskId, conversationId: f.origin }), completed);
    assert.equal(result.answer, 'Answer: completed synthetic');
    assert.deepEqual(await service.cancel({ taskId: fresh.taskId, conversationId: f.origin }), result);
  } finally { await harness.close(context); await f.close(); }
});

test('unavailable model tool is refused before native execution; a committed answer remains completed through reopen', async () => {
  const f = await fixture(); f.omittedTool(); let opened = await f.open();
  try {
    await opened.service.reconcile();
    const input = f.input('Refuse the omitted synthetic effect');
    const binding = { taskId: input.taskId, conversationId: input.conversationId };
    await opened.service.create(input);
    const result = await until(() => opened.service.get(binding), completed);
    assert.equal(result.answer, `Answer: ${input.content}`); assert.equal(result.reason, 'none');
    assert.equal(f.effects(), 0); assert.equal(f.calls.length, 2);
    for (const request of f.calls) assert.deepEqual(request.tools ?? [], []);
    const refusals = f.calls[1]!.messages.filter(m => m.role === 'tool');
    assert.equal(refusals.length, 1); assert.match(refusals[0]!.content, /not available/);
    const { conversation } = await opened.service.observation(binding);
    const native = await opened.harness.commit(tx => tx.scanTasks({ conversationId: conversation.id }, TASK_LIMITS.nativeTasks), context);
    assert.ok(!native.next); assert.equal(native.items.filter(t => t.kind === 'pi.tool').length, 0);
    await opened.harness.close(context); opened = await f.open(); await opened.service.reconcile();
    assert.deepEqual(await opened.service.get(binding), result);
    await opened.service.create(input);
    assert.equal(f.calls.length, 2); assert.equal(f.effects(), 0);
  } finally { await opened.harness.close(context); await f.close(); }
});

test('native abort confirms cancellation, queued keyless cancel stays local, capacity is bounded', async () => {
  const f = await fixture(); let opened = await f.open();
  try {
    await opened.service.reconcile();
    const input = f.input('HOLD cancel'); await opened.service.create(input);
    await until(async () => f.calls.length, n => n > 0);
    const cancelled = await opened.service.cancel({ taskId: input.taskId, conversationId: f.origin });
    assert.equal(cancelled.status, 'cancelled'); assert.equal(cancelled.cancelRequested, true); assert.equal(cancelled.answer, null);
    await opened.harness.close(context); f.keyless(); opened = await f.open(); await opened.service.reconcile();
    const rows = [];
    for (let i = 0; i < TASK_LIMITS.active; i++) rows.push(await opened.service.create(f.input()));
    assert.ok(rows.every(r => r.status === 'queued' && r.reason === 'provider_unavailable'));
    await assert.rejects(opened.service.create(f.input()), /capacity/);
    assert.equal(f.calls.length, 1);
    assert.equal((await opened.service.cancel({ taskId: rows[0]!.taskId, conversationId: f.origin })).status, 'cancelled');
    await opened.service.create(f.input());
  } finally { await opened.harness.close(context); await f.close(); }
});

test('cold Harness reopen reconfigures identity, recovers only unfinished admission, and preserves committed answer', async () => {
  const f = await fixture(); let opened = await f.open();
  try {
    await opened.service.reconcile();
    const done = f.input('saved'); await opened.service.create(done);
    const saved = await until(() => opened.service.get({ taskId: done.taskId, conversationId: f.origin }), completed);
    const pending = f.input('HOLD restart'); await opened.service.create(pending);
    await until(async () => f.calls.length, n => n === 2);
    await opened.harness.close(context); f.keyless(); opened = await f.open(); await opened.service.reconcile();
    assert.deepEqual(await opened.service.get({ taskId: done.taskId, conversationId: f.origin }), saved);
    assert.equal(f.calls.length, 2);
    await opened.harness.close(context); f.ready(); f.release(); opened = await f.open(); await opened.service.reconcile();
    assert.equal((await until(() => opened.service.get({ taskId: pending.taskId, conversationId: f.origin }), completed)).answer, 'Answer: HOLD restart');
    assert.equal(f.calls.length, 3);
    await opened.service.create(pending); assert.equal(f.calls.length, 3);
    assert.equal((await opened.harness.snapshot(BackgroundTasksDoc, context))?.tasks.length, 2);
  } finally { await opened.harness.close(context); await f.close(); }
});

test('crash gap after registry commit before submit recovers same hidden conversation exactly once', async () => {
  const f = await fixture(); let opened = await f.open();
  try {
    await opened.service.reconcile(); f.failPrepare();
    const input = f.input('gap'); await assert.rejects(opened.service.create(input), /runtime_unavailable/);
    const before = await opened.harness.snapshot(BackgroundTasksDoc, context); assert.equal(before?.tasks.length, 1); assert.equal(f.calls.length, 0);
    await opened.harness.close(context); f.repair(); opened = await f.open(); await opened.service.reconcile();
    await until(() => opened.service.get({ taskId: input.taskId, conversationId: f.origin }), completed);
    await opened.service.create(input);
    assert.equal((await opened.harness.snapshot(BackgroundTasksDoc, context))?.tasks[0]?.nativeId, before?.tasks[0]?.nativeId);
    assert.equal(f.calls.length, 1);
    const native = await opened.harness.commit(tx => tx.scanConversations({}, 10), context);
    assert.equal(native.items.length, 2, 'root and one hidden task; no orphan conversation');
  } finally { await opened.harness.close(context); await f.close(); }
});

test('unsafe tool interruption is quarantined before resume, never called twice or mistaken for committed success', async () => {
  const f = await fixture(); f.tools(); let opened = await f.open();
  try {
    await opened.service.reconcile();
    const input = f.input('unsafe synthetic'); await opened.service.create(input);
    await until(async () => f.effects(), n => n === 1);
    await opened.harness.close(context); opened = await f.open();
    await opened.service.reconcile();
    const result = await opened.service.get({ taskId: input.taskId, conversationId: f.origin });
    assert.equal(result.status, 'needs_attention'); assert.equal(result.reason, 'uncertain_effect'); assert.equal(result.answer, null);
    assert.equal(f.effects(), 1); assert.equal(f.calls.length, 1);
    await opened.service.create(input); assert.equal(f.effects(), 1);
  } finally { await opened.harness.close(context); await f.close(); }
});

test('explicit capability snapshot cannot expand on restart; revoked policy fails closed', async () => {
  const f = await fixture(); let opened = await f.open();
  try {
    await opened.service.reconcile(); const input = f.input('HOLD narrow'); await opened.service.create(input);
    await until(async () => f.calls.length, n => n === 1);
    await opened.harness.close(context); f.tools(); f.release(); opened = await f.open(); await opened.service.reconcile();
    await until(() => opened.service.get({ taskId: input.taskId, conversationId: f.origin }), completed);
    assert.equal(f.effects(), 0); assert.ok(f.calls.every(c => !c.tools?.length));
    await opened.harness.close(context); f.revoke(); opened = await f.open(); await opened.service.reconcile();
    await assert.rejects(opened.service.create(f.input()), /policy_denied/);
  } finally { await opened.harness.close(context); await f.close(); }
});

test('corrupt registry and unknown fields fail closed without reset or admission', async () => {
  const f = await fixture(); const { harness, service } = await f.open();
  try {
    await service.reconcile(); const input = f.input('HOLD corruption'); await service.create(input);
    await harness.commit(async tx => { const doc = await tx.doc(BackgroundTasksDoc); doc.tasks.push(JSON.parse(JSON.stringify(doc.tasks[0]!))); }, context);
    await assert.rejects(service.list(f.origin), /corrupt_registry/);
    await assert.rejects(service.create(f.input()), /corrupt_registry/);
    assert.equal((await harness.snapshot(BackgroundTasksDoc, context))?.tasks.length, 2);
    assert.equal(TaskCreateSchema.safeParse({ ...input, nativeId: 10 }).success, false);
    assert.equal(TaskViewSchema.safeParse({ ...input, schemaVersion: 1, status: 'completed', cancelRequested: false, reason: 'none', answer: null, nativeId: 10 }).success, false);
  } finally { await harness.close(context); await f.close(); }
});

test('full process SIGKILL and cold SQLite restart recover one public identity without duplicate admission', async () => {
  const f = await fixture(); const input = f.input('HOLD process restart');
  const child = spawn(process.execPath, ['--import', 'tsx', '--conditions=development', new URL('./cold-process.ts', import.meta.url).pathname, f.directory, f.baseUrl, JSON.stringify(input)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = ''; child.stderr.on('data', chunk => { stderr += chunk; });
  const exit = once(child, 'exit');
  let opened: Awaited<ReturnType<typeof f.open>> | undefined;
  try {
    // Cold TS/process startup shares CPU with isolated Electron and parallel worktrees.
    await until(async () => { if (child.exitCode !== null) throw new Error(stderr); return f.calls.length; }, n => n === 1, 2_000);
    child.kill('SIGKILL'); await exit;
    f.release(); opened = await f.open(); await opened.service.reconcile();
    const result = await until(() => opened!.service.get({ taskId: input.taskId, conversationId: f.origin }), completed);
    assert.equal(result.answer, 'Answer: HOLD process restart');
    await opened.service.create(input);
    assert.equal(f.calls.length, 2, 'interrupted provider call may repeat; admission must not');
    const persisted = await opened.harness.snapshot(BackgroundTasksDoc, context);
    assert.equal(persisted?.tasks.length, 1);
    const entries = await opened.harness.commit(tx => tx.scanEntries({ conversationId: persisted!.tasks[0]!.nativeId as ConversationId }, 20), context);
    assert.equal(entries.items.filter(e => e.kind === 'pi.user').length, 1, 'one committed native admission across process death');
    assert.equal((await opened.harness.commit(tx => tx.scanConversations({}, 10), context)).items.length, 2);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exit; await opened?.harness.close(context); await f.close();
  }
});

test('unsafe cancellation remains requested until native idle and requires manual inspection', async () => {
  const f = await fixture(); f.tools(); f.delayAbort(); const { harness, service } = await f.open();
  try {
    await service.reconcile(); const input = f.input('unsafe cancel'); await service.create(input);
    await until(async () => f.effects(), n => n === 1);
    let settled = false;
    const cancellation = service.cancel({ taskId: input.taskId, conversationId: f.origin }).then(v => { settled = true; return v; });
    const pending = await until(() => service.get({ taskId: input.taskId, conversationId: f.origin }), v => v.cancelRequested);
    assert.equal(pending.status, 'needs_attention'); assert.equal(settled, false);
    f.releaseAbort(); const result = await cancellation;
    assert.equal(result.status, 'needs_attention'); assert.equal(result.reason, 'uncertain_effect'); assert.equal(f.effects(), 1);
  } finally { f.releaseAbort(); await harness.close(context); await f.close(); }
});

test('rejects inherited tool authority; hidden native binding cannot be retargeted to ordinary chat', async () => {
  const f = await fixture(); const { harness, root, service } = await f.open();
  try {
    assert.equal(await hasBackgroundTaskHistory(harness), false);
    await service.reconcile(); assert.equal(await hasBackgroundTaskHistory(harness), false);
    const input = f.input('HOLD binding'); await service.create(input);
    const row = (await harness.snapshot(BackgroundTasksDoc, context))!.tasks[0]!;
    assert.deepEqual(await harness.commit(tx => service.resolveNative(tx, row.nativeId as typeof root.id), context), { taskId: input.taskId, conversationId: f.origin, tools: [], permissions: [] });
    assert.equal(await harness.commit(tx => service.resolveNative(tx, root.id), context), null);
    f.inherited(); await assert.rejects(service.create(f.input()), /policy_denied/);
    await harness.commit(async tx => { (await tx.doc(BackgroundTasksDoc)).tasks[0]!.nativeId = root.id; }, context);
    await assert.rejects(service.get({ taskId: input.taskId, conversationId: f.origin }), /corrupt_registry/);
  } finally { await harness.close(context); await f.close(); }
});

test('provider failures project fixed status without private diagnostics or provisional answers', async () => {
  const f = await fixture(); const { harness, service } = await f.open();
  try {
    await service.reconcile(); const input = f.input('FAIL_PROVIDER', '47c56c64-237c-401a-986e-505c1d2eaf8a'); await service.create(input);
    const result = await until(() => service.get({ taskId: input.taskId, conversationId: f.origin }), r => r.status === 'failed');
    assert.equal(result.reason, 'native_failed'); assert.equal(result.answer, null);
    assert.equal(result.taskId, input.taskId);
    assert.deepEqual(result, { ...input, schemaVersion: 1, status: 'failed', cancelRequested: false, reason: 'native_failed', answer: null });
    assert.doesNotMatch(JSON.stringify(result), /private synthetic diagnostic/);
    assert.equal(TaskViewSchema.safeParse({ ...result, status: 'completed' }).success, false);
  } finally { await harness.close(context); await f.close(); }
});

test('keyless cancellation marks native work without accidentally resuming unrelated pending work', async () => {
  const f = await fixture(); let opened = await f.open();
  try {
    await opened.service.reconcile(); const a = f.input('HOLD A'); const b = f.input('HOLD B');
    await opened.service.create(a); await opened.service.create(b);
    await until(async () => f.calls.length, n => n === 2);
    await opened.harness.close(context); f.keyless(); opened = await f.open(); await opened.service.reconcile();
    const cancelled = await opened.service.cancel({ taskId: a.taskId, conversationId: f.origin });
    assert.equal(cancelled.cancelRequested, true); assert.equal(cancelled.status, 'running');
    assert.equal((await opened.service.get({ taskId: b.taskId, conversationId: f.origin })).status, 'running');
    assert.equal(f.calls.length, 2);
    await opened.harness.close(context); f.ready(); f.release(); opened = await f.open(); await opened.service.reconcile();
    assert.equal((await opened.service.get({ taskId: a.taskId, conversationId: f.origin })).status, 'cancelled');
    await until(() => opened.service.get({ taskId: b.taskId, conversationId: f.origin }), completed);
    assert.equal(f.calls.length, 3);
  } finally { await opened.harness.close(context); await f.close(); }
});

test('non-tool permission ceilings reject broadened bridge authority on restart', async () => {
  const f = await fixture(); f.permissions(['mcp:server/read']); let opened = await f.open();
  try {
    await opened.service.reconcile(); const input = f.input('HOLD permissions'); await opened.service.create(input);
    await until(async () => f.calls.length, n => n === 1);
    await opened.harness.close(context); f.permissions(['mcp:server/read', 'mcp:server/write']); f.ignoreCeiling(); opened = await f.open();
    await opened.service.reconcile();
    const result = await opened.service.get({ taskId: input.taskId, conversationId: f.origin });
    assert.equal(result.status, 'needs_attention'); assert.equal(result.reason, 'policy_denied'); assert.equal(f.calls.length, 1);
    assert.deepEqual((await opened.harness.snapshot(BackgroundTasksDoc, context))!.tasks[0]!.permissions, ['mcp:server/read']);
  } finally { await opened.harness.close(context); await f.close(); }
});

test('retention never evicts tasks: total registry cap rejects new identities but preserves exact retries', async () => {
  const f = await fixture(); f.keyless(); const { harness, service } = await f.open();
  try {
    await service.reconcile(); const inputs: TaskCreate[] = [];
    for (let i = 0; i < TASK_LIMITS.records; i++) {
      const input = f.input(`task ${i}`); inputs.push(input); await service.create(input);
      const result = await service.cancel({ taskId: input.taskId, conversationId: f.origin });
      assert.equal(result.status, 'cancelled'); assert.equal(result.reason, 'none');
    }
    await assert.rejects(service.create(f.input()), /capacity/);
    assert.equal((await service.create(inputs[0]!)).status, 'cancelled');
    assert.equal((await service.list(f.origin)).length, TASK_LIMITS.records); assert.equal(f.calls.length, 0);
    assert.equal((await harness.commit(tx => tx.scanConversations({}, TASK_LIMITS.records + 2), context)).items.length, TASK_LIMITS.records + 1);
  } finally { await harness.close(context); await f.close(); }
});
