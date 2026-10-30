import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { Harness, createRegistry, defineDoc, defineExtension, defineTool } from '@earendil-works/pi-durable';
import type { ConversationId, TaskId, Tx } from '@earendil-works/pi-durable';
import { Type } from '@earendil-works/pi-ai';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { DEFAULT_EXECUTION_BUDGET, TaskSummarySchema } from '@wivyn/accord';
import type { TaskCreate } from '@wivyn/accord';
import { providerFromEnvironment } from '../provider.js';
import { createBackgroundTaskService, BackgroundTasksDoc, hasBackgroundTaskHistory } from './service.js';
import { createTaskLifecycleService } from './lifecycle.js';
import { TaskManifestDoc, TaskRecords, TaskCatalog, TaskIdentities, TaskOrigins, TaskLifecycleError, migrateTaskStorage } from './storage.js';
import { decode, encode, filterDigest } from './pagination.js';

async function until<T>(op: () => Promise<T>, done: (v: T) => boolean) {
  for (let i = 0; i < 500; i++) { const v = await op(); if (done(v)) return v; await pause(5); } throw new Error('synthetic timeout');
}
async function fixture(nativeTools = false) {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-lifecycle-'));
  const origin = randomUUID(); let ready = true; let allowed = true; let calls = 0; let clock = Date.now(); let actionSafe = false; const received: string[] = [];
  const server = createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    calls++; const text = JSON.parse(body).messages.findLast((m: { role: string }) => m.role === 'user').content; received.push(text);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (nativeTools) {
      res.end(`data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'read1', type: 'function', function: { name: 'synthetic_read', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`); return;
    }
    if (text.startsWith('HOLD')) { res.write(': held\n\n'); return; }
    res.end(`data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: `Answer ${text}` }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r)); const address = server.address(); assert.ok(address && typeof address !== 'string');
  const provider = providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'synthetic' });
  const tool = defineTool({ name: 'synthetic_read', description: 'Synthetic held read', parameters: Type.Object({}), replay: 'safe', callers: ['model'], async execute(_args, _api, ctx) {
    await new Promise<void>(r => ctx.abortSignal!.addEventListener('abort', () => r(), { once: true })); return { output: [{ type: 'text', text: 'synthetic' }] };
  } });
  const extension = defineExtension({ name: 'synthetic.b.held', tools: [tool] });
  const registered = async (_tx: Tx, id: string) => id === origin;
  const configuration = async (_tx: Tx, _origin: string, ceiling: { tools: readonly string[]; identities: readonly string[] }) => { if (!allowed) throw new TaskLifecycleError('policy_denied'); return ready ? { agent: { model: provider.model!, tools: nativeTools ? [tool] : [], extensions: nativeTools ? [extension] : [], cwd: null }, ceiling } : null; };
  const open = async () => {
    const registry = createRegistry(); if (nativeTools) registry.install(extension);
    const harness = await Harness.open(await openNodeSqliteStorage(join(directory, 'rings.sqlite')), { registry, models: ready ? provider.models : providerFromEnvironment({}).models, onReport() {} }, context);
    const service = createTaskLifecycleService({ harness, policy: { registered, configuration }, authority: { async verifyAndBind() {} }, coordinate: async op => op() }, { now: () => clock, registeredRead: async id => id === origin, admissionCeiling: async () => ({ tools: nativeTools ? ['synthetic_read'] : [], identities: [] }), attentionSafe: async () => actionSafe });
    return { harness, service };
  };
  return { directory, origin, provider, registered, open, input: (content = 'synthetic'): TaskCreate => ({ taskId: randomUUID(), conversationId: origin, requestId: randomUUID(), content }), calls: () => calls, callsFor: (content: string) => received.filter(text => text === content).length,
    keyless() { ready = false; }, revoke() { allowed = false; }, actionSafe() { actionSafe = true; }, now: () => clock, advance(ms: number) { clock += ms; },
    async close() { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); await rm(directory, { recursive: true, force: true }); },
  };
}
const binding = (a: TaskCreate) => ({ taskId: a.taskId, conversationId: a.conversationId });

test('100 real completed tasks plus 101st, old retry/conflict, bounded high-water pages and archived identity', { timeout: 60_000 }, async () => {
  const f = await fixture(); const { harness, service } = await f.open();
  try {
    await service.reconcile(); assert.equal(await hasBackgroundTaskHistory(harness), false);
    const inputs = [];
    for (let i = 0; i < 101; i++) {
      const a = f.input(`task ${i + 1}`); inputs.push(a); await service.create(a);
      await until(() => service.get(binding(a)), t => t.status === 'completed');
    }
    assert.equal(f.calls(), 101); const first = inputs[0]!;
    assert.equal((await service.get(binding(first))).answer, 'Answer task 1');
    const result = await service.history.result(first.taskId); assert.equal(result?.answer, 'Answer task 1'); assert.equal(result?.committedAt, null); assert.equal(result?.sourcesKnown, false);
    await service.archive({ ...binding(first), archived: true });
    await service.create(first); assert.equal(f.calls(), 101);
    await assert.rejects(service.create({ ...first, content: 'changed' }), /conflict/);
    await assert.rejects(service.create({ ...first, taskId: randomUUID() }), /conflict/);
    await assert.rejects(service.list(f.origin), /capacity/);
    assert.equal((await harness.snapshot(TaskManifestDoc, context))!.active.length, 0);
    assert.equal(await harness.snapshot(BackgroundTasksDoc, context), undefined, 'new admissions never create legacy registry');
    assert.equal(await hasBackgroundTaskHistory(harness), true);
    const head = await service.history.page({ conversationId: f.origin, limit: 16 }); assert.ok(head.next); assert.equal(head.items.length, 16);
    assert.ok(head.items.every(t => TaskSummarySchema.safeParse(t).success && !('answer' in t) && !('content' in t)));
    const extra = f.input('after snapshot'); await service.create(extra); await until(() => service.get(binding(extra)), t => t.status === 'completed');
    const ids = head.items.map(t => t.taskId); let next: string | null = head.next;
    while (next) { const p = await service.history.page({ conversationId: f.origin, cursor: next, limit: 32 }); ids.push(...p.items.map(t => t.taskId)); next = p.next; }
    assert.equal(ids.length, 100); assert.equal(new Set(ids).size, 100); assert.ok(!ids.includes(extra.taskId));
    await assert.rejects(service.history.page({ conversationId: f.origin, cursor: head.next + 'x' }), /cursor_invalid/);
    await assert.rejects(service.history.page({ conversationId: f.origin, cursor: head.next + '.' }), /cursor_invalid/);
    await assert.rejects(service.history.page({ conversationId: f.origin, archived: true, cursor: head.next }), /cursor_invalid/);
    f.advance(900_000); await assert.rejects(service.history.page({ conversationId: f.origin, cursor: head.next }), /cursor_expired/);
    const journal = await service.delivery.events({ source: 'tasks', after: 0, limit: 32 }); assert.equal(journal.items.length, 32); assert.equal(journal.more, true);
    assert.deepEqual(await service.delivery.events({ source: 'tasks', after: 0, limit: 32 }), journal);
    assert.equal(journal.items[0]!.target.kind, 'result');
    const dump = JSON.stringify({ head, result, journal }); assert.doesNotMatch(dump, /nativeId|nativeTaskId|synthetic:grant|payloadHash/);
  } finally { service.dispose(); await harness.close(context); await f.close(); }
});

test('genuine legacy native fixture migrates atomically, preserves all old evidence, no keyless progress; rollback/repeat', async () => {
  const f = await fixture(); let { harness, service } = await f.open();
  try {
    let legacyReady = true;
    const legacy = createBackgroundTaskService({ harness, registered: f.registered, configuration: async () => legacyReady ? ({ agent: { model: f.provider.model!, tools: [], extensions: [], cwd: null }, permissions: ['synthetic:grant'] }) : null });
    await legacy.reconcile(); const done = f.input('old committed'); await legacy.create(done);
    await until(() => legacy.get(binding(done)), t => t.status === 'completed');
    // Genuine v1 writer creates the native conversations and binding docs, not a hand-invented DB schema.
    const pending = f.input('HOLD old'); await legacy.create(pending); await until(async () => f.calls(), n => n === 2);
    const cancelled = f.input('old cancelled'); await legacy.create(cancelled); await legacy.cancel(binding(cancelled));
    const attention = f.input('old attention'); await legacy.create(attention);
    await until(() => legacy.get(binding(attention)), t => t.status === 'completed');
    await harness.commit(async tx => { const row = (await tx.doc(BackgroundTasksDoc)).tasks.find(r => r.taskId === attention.taskId)!; row.status = 'needs_attention'; row.reason = 'uncertain_effect'; row.answer = null; }, context);
    legacyReady = false; const queued = f.input('old queued'); await legacy.create(queued);
    const old = await harness.snapshot(BackgroundTasksDoc, context); assert.ok(old);
    assert.equal(old.tasks.find(r => r.taskId === queued.taskId)!.status, 'queued');
    assert.equal(old.tasks.find(r => r.taskId === cancelled.taskId)!.status, 'cancelled');
    service.dispose(); await harness.close(context); f.keyless(); ({ harness, service } = await f.open());
    const original = harness.commit.bind(harness);
    harness.commit = (operation, ctx) => original(async tx => { await operation(tx); throw new Error('synthetic interrupted migration'); }, ctx);
    await assert.rejects(migrateTaskStorage(harness, f.now()), /interrupted/); harness.commit = original;
    assert.equal(await harness.snapshot(TaskManifestDoc, context), undefined);
    assert.equal(await harness.snapshot(TaskRecords, done.taskId, context), undefined);
    await service.initialize(); await migrateTaskStorage(harness, f.now());
    assert.deepEqual(await harness.snapshot(BackgroundTasksDoc, context), old);
    for (const row of old.tasks) {
      const saved = (await harness.snapshot(TaskRecords, row.taskId, context))!.value!;
      assert.deepEqual(saved.row, row); assert.equal(saved.lifecycle.createdAt, null);
      assert.equal((await harness.snapshot(TaskIdentities, `request/${row.conversationId}/${row.requestId}`, context))!.taskId, row.taskId);
    }
    const upgraded = (await service.history.task(binding(pending)))!.execution!;
    assert.equal(upgraded.scope, 'since_upgrade'); assert.equal(upgraded.startsAt, new Date(f.now()).toISOString());
    assert.equal((await service.history.task(binding(done)))!.execution, null);
    const attempts = f.calls(); await service.reconcile(); assert.equal(f.calls(), attempts);
    service.dispose(); await harness.close(context); f.advance(1_000); ({ harness, service } = await f.open()); await service.initialize();
    assert.deepEqual((await service.history.task(binding(pending)))!.execution, upgraded);
    assert.equal((await service.history.result(done.taskId))!.answer, 'Answer old committed');
    assert.deepEqual(await harness.snapshot(BackgroundTasksDoc, context), old);
  } finally { service.dispose(); await harness.close(context); await f.close(); }
});

test('empty reads do not create private docs; corrupt manifest/index/page fail closed; fixed cursor validates positions', async () => {
  const f = await fixture(); const { harness, service } = await f.open();
  try {
    await service.initialize(); assert.deepEqual(await service.history.page({ conversationId: f.origin }), { items: [], next: null });
    assert.equal(await service.history.task(binding(f.input())), null); assert.equal(await hasBackgroundTaskHistory(harness), false);
    assert.equal(await harness.snapshot(TaskManifestDoc, context), undefined);
    const a = f.input(); await service.admit({ ...a, budget: DEFAULT_EXECUTION_BUDGET, retryOf: null });
    const m = (await harness.snapshot(TaskManifestDoc, context))!; const filter = filterDigest(f.origin, false);
    assert.throws(() => decode(m, encode(m, { v: 1, store: m.store, filter, high: 2, position: 1, expires: f.now() + 1_000 }), filter, f.now()), /cursor_invalid/);
    await harness.commit(async tx => { (await tx.doc(TaskCatalog, '0', null)).ids = []; }, context);
    await assert.rejects(service.history.page({ conversationId: f.origin }), /corrupt_store/);
    await harness.commit(async tx => { (await tx.doc(TaskManifestDoc)).active.push(a.taskId); }, context);
    await assert.rejects(service.admission.capacity(), /corrupt_store/);
  } finally { service.dispose(); await harness.close(context); await f.close(); }
});

test('attention closure holds slot until stopped proof, archive does not release; retry is a new confirmed task', async () => {
  const f = await fixture(); let { harness, service } = await f.open();
  try {
    await service.reconcile(); const a = f.input('HOLD attention'); await service.create(a); await until(async () => f.calls(), n => n === 1);
    await harness.commit(async tx => { const r = (await tx.doc(TaskRecords, a.taskId, null)).value!; r.row.status = 'needs_attention'; r.row.reason = 'uncertain_effect'; }, context);
    const unrelated = f.input('HOLD unrelated occupied task'); await service.create(unrelated); await until(async () => f.calls(), n => n === 2);
    const close = { ...binding(a), requestId: randomUUID() };
    await service.archive({ ...binding(a), archived: true }); assert.equal((await service.admission.capacity()).free, 2);
    const historical = (await service.history.task(binding(a)))!;
    await assert.rejects(service.closeAttention(close), /not_stopped/);
    assert.equal((await service.admission.capacity()).free, 2);
    const fresh = f.input('new attempt'); await assert.rejects(service.admit({ ...fresh, budget: DEFAULT_EXECUTION_BUDGET, retryOf: a.taskId }), /not_stopped/);
    service.dispose(); await harness.close(context); ({ harness, service } = await f.open());
    await service.reconcile();
    // Configured recovery may return before this unrelated held generation reaches the provider.
    // Observe that recovery send before measuring closure and the later keyless reopen.
    await until(async () => f.callsFor(unrelated.content), n => n === 2);
    assert.equal(f.callsFor(a.content), 1, 'configured recovery never replays the uncertain target');
    const recoveredSends = f.calls();
    const closed = await until(() => service.closeAttention(close).catch(e => { if (e.message === 'not_stopped') return null; throw e; }), t => t !== null);
    assert.equal(closed!.status, 'needs_attention'); assert.equal(closed!.reason, 'uncertain_effect'); assert.equal(closed!.archived, true);
    assert.deepEqual(await service.closeAttention(close), closed); assert.equal((await service.admission.capacity()).free, 3);
    assert.deepEqual(await service.closeAttention({ ...close, requestId: randomUUID() }), closed, 'a reopened owner UI can continue the same check with a new request identity');
    const retried = await service.admit({ ...fresh, budget: DEFAULT_EXECUTION_BUDGET, retryOf: a.taskId });
    assert.notEqual(retried.taskId, a.taskId); assert.equal(retried.retryOf, a.taskId); assert.equal(f.callsFor('HOLD attention'), 1);
    const after = (await service.history.task(binding(a)))!;
    assert.deepEqual(after.task, historical.task); assert.equal(after.archived, historical.archived);
    assert.equal((await service.history.task(binding(unrelated)))!.attentionClosedAt, null);
    assert.ok((await harness.snapshot(TaskManifestDoc, context))!.active.includes(unrelated.taskId));
    assert.ok(!(await harness.snapshot(TaskManifestDoc, context))!.active.includes(a.taskId));
    assert.equal(f.callsFor(unrelated.content), 2, 'only the unrelated held generation recovers once');
    assert.equal(f.callsFor(fresh.content), 0, 'admission alone never starts the new attempt');
    assert.equal(f.calls(), recoveredSends, 'closure, repeated closure and admission never dispatch work');
    service.dispose(); await harness.close(context);
    const sends = f.calls(); // The configured Harness has fully stopped before the keyless baseline.
    assert.equal(sends, recoveredSends, 'configured shutdown adds no dispatch after observed recovery');
    f.keyless(); ({ harness, service } = await f.open()); await service.reconcile();
    assert.deepEqual(await service.history.task(binding(a)), after);
    const restoredAttempt = (await service.history.task(binding(fresh)))!;
    assert.equal(restoredAttempt.retryOf, a.taskId); assert.equal(restoredAttempt.task.status, 'queued');
    assert.equal(f.callsFor(a.content), 1, 'keyless reopen never reruns old uncertain work');
    assert.equal(f.callsFor(unrelated.content), 2, 'keyless reopen never resumes unrelated held work');
    assert.equal(f.callsFor(fresh.content), 0, 'keyless reopen never starts the admitted new attempt');
    assert.equal(f.calls(), sends, 'keyless reopen performs no provider dispatch');
  } finally { service.dispose(); await harness.close(context); await f.close(); }
});

async function reservation(harness: Harness, a: TaskCreate, now: number, kind = 'pi.generation') {
  const r = (await harness.snapshot(TaskRecords, a.taskId, context))!.value!;
  const tasks = await harness.commit(tx => tx.scanTasks({ conversationId: r.row.nativeId as ConversationId }, 512), context);
  const t = tasks.items.find(t => t.kind === kind)!; assert.ok(t);
  return { taskId: a.taskId, nativeConversationId: r.row.nativeId as ConversationId, nativeTaskId: t.id as TaskId, dispatchId: randomUUID(), payloadHash: 'a'.repeat(64), kind: 'model_request' as const, now: new Date(now).toISOString() };
}

test('persistent model/tool reservations: concurrent charge, burned predispatch, dedupe, changed attempts, restart, limit denial commit', async () => {
  const f = await fixture(true); let { harness, service } = await f.open();
  try {
    await service.reconcile(); const a = f.input('HOLD budget');
    await service.admit({ ...a, budget: { modelRequests: 3, toolCalls: 2, durationMs: 600_000 }, retryOf: null }); await service.start(a.taskId);
    await until(async () => f.calls(), n => n === 1); const r = await reservation(harness, a, f.now());
    const original = harness.commit.bind(harness);
    harness.commit = (operation, ctx) => original(async tx => { await operation(tx); throw new Error('synthetic before charge commit'); }, ctx);
    await assert.rejects(service.budget.reserve(r), /before charge commit/); harness.commit = original;
    assert.equal((await service.history.task(binding(a)))!.execution!.modelRequests, 0);
    const charged = await service.budget.reserve(r); assert.equal(charged.ordinal, 1);
    assert.deepEqual(await service.budget.reserve(r), charged);
    await assert.rejects(service.budget.reserve({ ...r, payloadHash: 'b'.repeat(64) }), /conflict/);
    await assert.rejects(service.budget.reserve({ ...r, nativeConversationId: 99999 as ConversationId }), /not_found/);
    await until(() => harness.commit(tx => tx.scanTasks({ conversationId: r.nativeConversationId, kind: 'pi.tool' }, 16), context), p => p.items.length > 0);
    const tool = { ...await reservation(harness, a, f.now(), 'pi.tool'), dispatchId: randomUUID(), kind: 'tool_call' as const };
    const tools = await Promise.all([service.budget.reserve(tool), service.budget.reserve({ ...tool, dispatchId: randomUUID() })]);
    assert.deepEqual(tools.map(t => t.ordinal).sort(), [1, 2]);
    const other = f.input('HOLD other receipt owner'); await service.create(other); await until(async () => f.calls(), n => n === 2);
    const otherReservation = await reservation(harness, other, f.now());
    await assert.rejects(service.budget.reserve({ ...otherReservation, dispatchId: r.dispatchId }), /conflict/);
    // Simulate crash after a committed charge but before a synthetic external send; there is no refund.
    service.dispose(); await harness.close(context); ({ harness, service } = await f.open()); await service.initialize();
    const saved = (await service.history.task(binding(a)))!.execution!; assert.equal(saved.modelRequests, 1); assert.equal(saved.toolCalls, 2);
    await service.budget.reserve({ ...r, dispatchId: randomUUID() }); await service.budget.reserve({ ...r, dispatchId: randomUUID() });
    await assert.rejects(service.budget.reserve({ ...r, dispatchId: randomUUID() }), /budget_exhausted/);
    const denied = (await service.history.task(binding(a)))!; assert.equal(denied.execution!.modelRequests, 3); assert.equal(denied.execution!.stopped, true); assert.equal(denied.task.status, 'needs_attention');
    service.dispose(); await harness.close(context); ({ harness, service } = await f.open()); await service.initialize();
    assert.equal((await service.history.task(binding(a)))!.execution!.stopped, true); assert.equal(f.calls(), 2);
    assert.deepEqual(await service.budget.reserve(r), charged, 'old receipt is recoverable evidence, never authorization for another physical send');
  } finally { service.dispose(); await harness.close(context); await f.close(); }
});

test('deadline denial is durable; revocation and backward clock recovery forbid later prepared dispatch', async () => {
  const f = await fixture(); let { harness, service } = await f.open();
  try {
    await service.reconcile(); const a = f.input('HOLD deadline'); await service.admit({ ...a, budget: { modelRequests: 8, toolCalls: 16, durationMs: 1_000 }, retryOf: null }); await service.start(a.taskId);
    await until(async () => f.calls(), n => n === 1); const r = await reservation(harness, a, f.now()); f.advance(1_000);
    await assert.rejects(service.budget.reserve({ ...r, now: new Date(f.now()).toISOString() }), /deadline_exceeded/);
    assert.equal((await service.history.task(binding(a)))!.execution!.stopped, true);
    const b = f.input('HOLD revoked'); await service.create(b); await until(async () => f.calls(), n => n === 2); const br = await reservation(harness, b, f.now());
    f.revoke(); await assert.rejects(service.budget.reserve(br), /policy_denied/); assert.equal((await service.history.task(binding(b)))!.task.status, 'needs_attention');
  } finally { service.dispose(); await harness.close(context); await f.close(); }
  const g = await fixture(); let second = await g.open();
  try {
    await second.service.reconcile(); const a = g.input('HOLD rollback'); await second.service.create(a); await until(async () => g.calls(), n => n === 1);
    const r = await reservation(second.harness, a, g.now()); await second.service.budget.reserve(r);
    second.service.dispose(); await second.harness.close(context); g.advance(-1_000); second = await g.open(); await second.service.reconcile();
    assert.equal((await second.service.history.task(binding(a)))!.execution!.stopped, true); assert.equal(g.calls(), 1);
  } finally { second.service.dispose(); await second.harness.close(context); await g.close(); }
});

const SyntheticAuthority = defineDoc<{ binds: number; taskId: string | null }>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'synthetic.b.authority', version: 1, scope: 'session', initial: () => ({ binds: 0, taskId: null }) });
for (const status of ['reserved', 'blocked'] as const) test(`A-shaped ${status}/null admission binds atomically, recovers ACK and rejects immutable conflicts`, async () => {
  const f = await fixture(); const opened = await f.open(); let harness = opened.harness; opened.service.dispose(); let revoked = false; let rejectBind = true;
  const makeService = () => createTaskLifecycleService({ harness, coordinate: async op => op(), policy: { registered: f.registered, configuration: async (_tx, _origin, ceiling) => revoked ? null : ({ agent: { model: f.provider.model!, tools: [], extensions: [], cwd: null }, ceiling }) },
    authority: { async verifyAndBind(tx, input) { const doc = await tx.doc(SyntheticAuthority); if (doc.taskId !== null) throw new TaskLifecycleError('conflict'); doc.binds++; doc.taskId = input.input.taskId; if (rejectBind) throw new TaskLifecycleError('policy_denied'); } },
  }, { now: f.now });
  let service = makeService();
  try {
    await service.initialize(); const a = f.input('routine admission'); const occurrenceId = randomUUID();
    const input = { input: a, occurrence: { occurrenceId, routineId: randomUUID(), revision: 1, kind: 'scheduled' as const, scheduledAt: new Date(f.now()).toISOString(), taskId: null, status, reason: status === 'blocked' ? 'capacity' as const : 'none' as const }, ceiling: { tools: [], identities: ['frozen:grant'] }, budget: { ...DEFAULT_EXECUTION_BUDGET }, payloadHash: 'c'.repeat(64) };
    if (status === 'blocked') {
      const full = Array.from({ length: 4 }, () => f.input('held capacity'));
      for (const task of full) await service.create(task);
      await assert.rejects(service.admission.reserve(input), /capacity/);
      assert.equal(await harness.snapshot(SyntheticAuthority, context), undefined);
      await service.cancel(binding(full[0]!));
    }
    const before = await harness.snapshot(TaskManifestDoc, context);
    const nativeCount = await harness.commit(tx => tx.scanConversations({}, 16), context);
    await assert.rejects(service.admission.reserve(input), /policy_denied/);
    assert.deepEqual(await harness.snapshot(TaskManifestDoc, context), before); assert.equal(await harness.snapshot(SyntheticAuthority, context), undefined);
    rejectBind = false; const commit = harness.commit.bind(harness);
    harness.commit = (op, ctx) => commit(async tx => { await op(tx); throw new Error('after both A and B writes'); }, ctx);
    await assert.rejects(service.admission.reserve(input), /runtime_unavailable/); harness.commit = commit;
    assert.deepEqual(await harness.snapshot(TaskManifestDoc, context), before); assert.equal(await harness.snapshot(SyntheticAuthority, context), undefined);
    assert.equal(await harness.snapshot(TaskRecords, a.taskId, context), undefined);
    assert.equal(await harness.snapshot(TaskIdentities, `occurrence/${occurrenceId}`, context), undefined);
    assert.deepEqual(await harness.commit(tx => tx.scanConversations({}, 16), context), nativeCount);
    const reserved = await service.admission.reserve(input); assert.equal(reserved.taskId, a.taskId); assert.equal(f.calls(), 0);
    assert.equal(input.occurrence.taskId, null);
    assert.equal((await harness.snapshot(SyntheticAuthority, context))!.taskId, a.taskId);
    assert.deepEqual(await service.admission.reserve(input), reserved); assert.equal((await harness.snapshot(SyntheticAuthority, context))!.binds, 1);
    assert.deepEqual(await service.admission.reserve({ ...input, occurrence: { ...input.occurrence, status: 'blocked', reason: 'provider_unavailable' } }), reserved);
    await assert.rejects(service.admission.reserve({ ...input, occurrence: { ...input.occurrence, taskId: a.taskId } }), /invalid_input/);
    assert.deepEqual(await service.admission.reconcile(occurrenceId), reserved);
    await assert.rejects(service.admission.reserve({ ...input, payloadHash: 'd'.repeat(64) }), /conflict/);
    await assert.rejects(service.admission.reserve({ ...input, occurrence: { ...input.occurrence, revision: 2 } }), /conflict/);
    await assert.rejects(service.admission.reserve({ ...input, ceiling: { tools: [], identities: ['new:grant'] } }), /conflict/);
    await assert.rejects(service.admission.reserve({ ...input, input: { ...a, content: 'changed instructions' } }), /conflict/);
    await assert.rejects(service.admission.reserve({ ...input, input: { ...a, taskId: randomUUID() } }), /conflict/);
    await assert.rejects(service.admission.reserve({ ...input, budget: { ...input.budget, toolCalls: 1 } }), /conflict/);
    await assert.rejects(service.admission.reserve({ ...input, occurrence: { ...input.occurrence, scheduledAt: new Date(f.now() + 1).toISOString() } }), /conflict/);
    // Lose the admission ACK, then reopen from the unchanged A-shaped request.
    service.dispose(); await harness.close(context); const reopened = await f.open(); harness = reopened.harness; reopened.service.dispose(); service = makeService(); await service.initialize();
    assert.deepEqual(await service.admission.reconcile(occurrenceId), reserved);
    assert.deepEqual(await service.admission.reserve(input), reserved);
    assert.equal((await harness.snapshot(SyntheticAuthority, context))!.binds, 1);
    revoked = true; await service.reconcile(); assert.equal(f.calls(), 0);
    const observation = await service.observation(binding(a)); const allowed = await harness.commit(tx => service.budget.allowed(tx, observation.conversation.id, null), context); assert.equal(allowed, null);
    const events = await service.delivery.events({ source: 'tasks', after: 0, limit: 16 });
    const ownEvents = events.items.filter(e => e.taskId === a.taskId);
    assert.equal(ownEvents.length, 1); assert.equal(ownEvents[0]!.target.kind, 'attention');
    assert.equal((await service.delivery.task(a.taskId))!.status, 'needs_attention');
  } finally { service.dispose(); await harness.close(context); await f.close(); }
});

test('archiving 32 live/settled rows makes an empty bounded page with next; restore keeps dedupe and current mutable state', async () => {
  const f = await fixture(); const { harness, service } = await f.open();
  try {
    await service.reconcile(); const inputs: TaskCreate[] = [];
    for (let i = 0; i < 33; i++) { const a = f.input(`archived ${i}`); inputs.push(a); await service.create(a); await until(() => service.get(binding(a)), t => t.status === 'completed'); if (i < 32) await service.archive({ ...binding(a), archived: true }); }
    const empty = await service.history.page({ conversationId: f.origin }); assert.equal(empty.items.length, 0); assert.ok(empty.next);
    const tail = await service.history.page({ conversationId: f.origin, cursor: empty.next }); assert.equal(tail.items.length, 1);
    await service.archive({ ...binding(inputs[0]!), archived: false }); const refreshed = await service.history.page({ conversationId: f.origin }); assert.equal(refreshed.items[0]!.taskId, inputs[0]!.taskId);
    assert.equal((await service.list(f.origin)).length, 33, 'legacy list includes archived rows');
    await harness.commit(async tx => { (await tx.doc(TaskIdentities, `native/${(await tx.doc(TaskRecords, inputs[0]!.taskId, null)).value!.row.nativeId}`, null)).taskId = null; }, context);
    await assert.rejects(service.get(binding(inputs[0]!)), /corrupt_store/);
  } finally { service.dispose(); await harness.close(context); await f.close(); }
});

test('attention with Action capability cannot close without separate owner Action inspection', async () => {
  const f = await fixture(); const { harness, service } = await f.open();
  try {
    await service.initialize(); const a = f.input('action review'); await service.admit({ ...a, budget: DEFAULT_EXECUTION_BUDGET, retryOf: null });
    await harness.commit(async tx => { const r = (await tx.doc(TaskRecords, a.taskId, null)).value!; r.row.status = 'needs_attention'; r.row.reason = 'uncertain_effect'; r.row.tools = ['propose_text_action']; }, context);
    const close = { ...binding(a), requestId: randomUUID() };
    await assert.rejects(service.closeAttention(close), /not_stopped/); assert.equal((await service.admission.capacity()).free, 3);
    f.actionSafe(); assert.equal((await service.closeAttention(close)).status, 'needs_attention'); assert.equal((await service.admission.capacity()).free, 4);
  } finally { service.dispose(); await harness.close(context); await f.close(); }
});

test('a delayed deadline/stop observation recovers an already committed final answer instead of inventing attention', async () => {
  const f = await fixture(); const { harness, service } = await f.open();
  try {
    await service.reconcile(); const a = f.input('completed without a UI observer');
    await service.admit({ ...a, budget: DEFAULT_EXECUTION_BUDGET, retryOf: null }); await service.start(a.taskId);
    const observed = await service.observation(binding(a)); await observed.conversation.waitForIdle(context);
    await service.budget.stop(a.taskId);
    assert.equal((await service.get(binding(a))).status, 'completed');
    assert.equal((await service.history.result(a.taskId))!.answer, 'Answer completed without a UI observer');
    const events = await service.delivery.events({ source: 'tasks', after: 0, limit: 32 }); assert.equal(events.items.length, 1); assert.equal(events.items[0]!.target.kind, 'result');
  } finally { service.dispose(); await harness.close(context); await f.close(); }
});

test('terminal-only reopen can execute a fresh task, and a queued expired admission never submits native work', async () => {
  const f = await fixture(); let { harness, service } = await f.open();
  try {
    await service.reconcile(); const a = f.input('before reopen'); await service.create(a); await until(() => service.get(binding(a)), t => t.status === 'completed');
    service.dispose(); await harness.close(context); ({ harness, service } = await f.open()); await service.reconcile();
    const b = f.input('after reopen'); await service.create(b); await until(() => service.get(binding(b)), t => t.status === 'completed'); assert.equal(f.calls(), 2);
    const expired = f.input('never send'); await service.admit({ ...expired, budget: { modelRequests: 8, toolCalls: 16, durationMs: 1000 }, retryOf: null }); f.advance(1000);
    await service.recheckDeadlines(); await service.start(expired.taskId); assert.equal((await service.get(binding(expired))).status, 'needs_attention'); assert.equal(f.calls(), 2);
    const native = await service.observation(binding(expired)); assert.equal(await harness.commit(tx => tx.submissionByRequest(native.conversation.id, expired.requestId), context), undefined);
  } finally { service.dispose(); await harness.close(context); await f.close(); }
});

test('fresh migration time after factory construction is not mistaken for a backward boot clock', async () => {
  const f = await fixture(); const { harness, service: unused } = await f.open();
  const legacy = createBackgroundTaskService({ harness, registered: f.registered, configuration: async () => null });
  const moving = createTaskLifecycleService({ harness, policy: { registered: f.registered, configuration: async () => null }, authority: { async verifyAndBind() {} }, coordinate: async op => op() });
  try {
    await legacy.reconcile(); const a = f.input('keyless legacy queued'); await legacy.create(a);
    await pause(5); await moving.initialize();
    const task = await moving.history.task(binding(a)); assert.equal(task!.task.status, 'queued'); assert.equal(task!.execution!.stopped, false); assert.equal(task!.execution!.scope, 'since_upgrade');
  } finally { moving.dispose(); unused.dispose(); await harness.close(context); await f.close(); }
});

test('exact reviewed admission comparison: marker-free absence, immutable mismatch matrix, fixed bound and zero commits/execution', async () => {
  const f = await fixture(); f.keyless(); let { harness, service } = await f.open();
  const input = { ...f.input('Exact review 中文'), budget: { modelRequests: 3, toolCalls: 2, durationMs: 12000 }, retryOf: null, capabilities: [{ id: randomUUID(), label: 'First' }, { id: randomUUID(), label: 'Second' }] };
  try {
    await service.initialize();
    assert.deepEqual(await service.compare(input), { input, disposition: 'absent' });
    assert.equal(await harness.snapshot(TaskManifestDoc, context), undefined);
    const { capabilities, ...definition } = input;
    await service.admit(definition, { digest: createHash('sha256').update(JSON.stringify(capabilities)).digest('hex'), ceiling: async () => ({ tools: [], identities: [] }) });
    const before = await harness.snapshot(TaskRecords, input.taskId, context);
    let commits = 0, reads = 0, views = 0;
    const conversation = harness.conversation.bind(harness);
    harness.conversation = async (...args: Parameters<typeof conversation>) => {
      const handle = await conversation(...args);
      if (handle) { const viewState = handle.viewState.bind(handle); handle.viewState = async ctx => { views++; return viewState(ctx); }; }
      return handle;
    };
    const commit = harness.commit.bind(harness); const snapshot = harness.snapshot.bind(harness);
    harness.commit = ((...args: Parameters<typeof commit>) => { commits++; return commit(...args); }) as typeof harness.commit;
    harness.snapshot = ((...args: unknown[]) => { reads++; return Reflect.apply(snapshot, harness, args); }) as typeof harness.snapshot;
    const proof = await service.compare(input); assert.equal(proof.disposition, 'matched'); assert.ok(reads + views <= 14); assert.equal(views, 1); assert.equal(commits, 0); assert.equal(f.calls(), 0);
    assert.deepEqual(await harness.snapshot(TaskRecords, input.taskId, context), before);
    for (const changed of [
      { ...input, content: 'edited' }, { ...input, taskId: randomUUID() }, { ...input, requestId: randomUUID() }, { ...input, conversationId: randomUUID() },
      { ...input, retryOf: randomUUID() },
      ...(['modelRequests', 'toolCalls', 'durationMs'] as const).map(key => ({ ...input, budget: { ...input.budget, [key]: input.budget[key] + 1 } })),
      { ...input, capabilities: [...input.capabilities].reverse() }, { ...input, capabilities: [{ ...input.capabilities[0]!, id: randomUUID() }, input.capabilities[1]!] },
      { ...input, capabilities: [{ ...input.capabilities[0]!, label: 'changed' }, input.capabilities[1]!] },
    ]) await assert.rejects(service.compare(changed));
    assert.equal(commits, 0); assert.equal(f.calls(), 0);
    harness.commit = commit; harness.snapshot = snapshot; harness.conversation = conversation;
    await harness.commit(async tx => { (await tx.doc(TaskRecords, input.taskId, null)).value!.reviewDigest = null; }, context);
    await assert.rejects(service.compare(input), /conflict/);
    await harness.commit(async tx => { (await tx.doc(TaskIdentities, `request/${input.conversationId}/${input.requestId}`, null)).taskId = null; }, context);
    await assert.rejects(service.compare(input), /corrupt_store/);
    service.dispose(); await harness.close(context); ({ harness, service } = await f.open());
    await assert.rejects(service.initialize(), /corrupt_store/);
    await assert.rejects(service.compare(input), /corrupt_store/); assert.equal(f.calls(), 0);
  } finally { service.dispose(); await harness.close(context); await f.close(); }
});

test('active manifest contradicting absent identities fails private comparison and Main release/retry without commits or forwards', async () => {
  const { createTaskCustody, readTaskConfirmations } = await import('../../../desktop/src/task-confirmations.js');
  const { taskAdmissionCompareRequest } = await import('../task-confirmation-service.js');
  const { TaskAdmissionCompareRequestSchema } = await import('@wivyn/accord');
  const f = await fixture(); f.keyless(); const { harness, service } = await f.open();
  const input = { ...f.input('Contradictory active authority'), budget: DEFAULT_EXECUTION_BUDGET, retryOf: null, capabilities: [] };
  let forwards = 0;
  const path = join(f.directory, 'confirmation.json');
  const custody = await createTaskCustody(path, { compare: value => service.compare(value), forward: async () => { forwards++; throw new Error('runtime_unavailable'); } });
  const commit = harness.commit.bind(harness);
  try {
    await service.initialize(); await assert.rejects(custody.confirm(input), /runtime_unavailable/);
    await harness.commit(async tx => { const m = await tx.doc(TaskManifestDoc); m.count = 1; m.active.push(input.taskId); }, context);
    assert.equal(await harness.snapshot(TaskRecords, input.taskId, context), undefined);
    assert.equal(await harness.snapshot(TaskIdentities, `task/${input.taskId}`, context), undefined);
    assert.equal(await harness.snapshot(TaskIdentities, `request/${input.conversationId}/${input.requestId}`, context), undefined);
    const manifest = await harness.snapshot(TaskManifestDoc, context); let commits = 0;
    harness.commit = ((...args: Parameters<typeof commit>) => { commits++; return commit(...args); }) as typeof harness.commit;
    await assert.rejects(service.compare(input), /corrupt_store/);
    const req = TaskAdmissionCompareRequestSchema.parse({ schemaVersion: 12, id: randomUUID(), operation: 'task_admission_compare', input });
    const reply = await taskAdmissionCompareRequest({ proactive: { check() {}, tasks: () => service } }, req);
    assert.equal(reply.kind, 'error'); if (reply.kind === 'error') assert.equal(reply.code, 'corrupt_store');
    await assert.rejects(custody.release(input), /corrupt_store/); await assert.rejects(custody.retry(input), /corrupt_store/);
    assert.deepEqual(await readTaskConfirmations(path), [input]); assert.equal(forwards, 1); assert.equal(commits, 0); assert.equal(f.calls(), 0);
    assert.deepEqual(await harness.snapshot(TaskManifestDoc, context), manifest);
  } finally { harness.commit = commit; service.dispose(); await harness.close(context); await f.close(); }
});

test('review comparison rejects owned and forked hidden native mappings with otherwise exact bindings', async () => {
  const { BindingDoc } = await import('./service.js');
  const { ordinaryNativeConversation } = await import('./native-provenance.js');
  const f = await fixture(); const { harness, service } = await f.open();
  try {
    const root = await harness.root(context); assert.equal(await ordinaryNativeConversation(harness, root.id, context), true); await root.configure({ model: f.provider.model! }, context);
    const requestId = randomUUID(); await root.submit({ type: 'input', content: 'Native provenance fixture', requestId }, context); await root.waitForIdle(context);
    const native = await harness.commit(async tx => ({ submission: await tx.submissionByRequest(root.id, requestId) }), context);
    assert.ok(native.submission?.type === 'input' && native.submission.status === 'done');
    const answer = native.submission.answer;
    const fork = await harness.commit(tx => tx.forkConversation(root.id, answer, { ownership: { kind: 'ownerless' } }), context);
    const heldContent = 'HOLD native provenance owner';
    await root.submit({ type: 'input', content: heldContent, requestId: randomUUID() }, context);
    await until(async () => f.callsFor(heldContent), count => count === 1);
    const activeTasks = await harness.commit(tx => tx.scanTasks({ conversationId: root.id }, 32), context);
    const owner = activeTasks.items.find(task => task.state.status !== 'terminal'); assert.ok(owner);
    const owned = await harness.createConversation({ ownership: { kind: 'task', taskId: owner.id } }, context);
    // Admit providerless work so this fixture measures only the comparison.
    const keylessService = createTaskLifecycleService({ harness, policy: { registered: f.registered, configuration: async () => null }, authority: { async verifyAndBind() {} }, coordinate: async op => op() }, { registeredRead: async id => id === f.origin });
    try {
      await keylessService.initialize();
      for (const target of [owned, fork]) {
        const input = { ...f.input('Exact review with corrupt native mapping'), budget: DEFAULT_EXECUTION_BUDGET, capabilities: [], retryOf: null };
        const { capabilities, ...definition } = input;
        await keylessService.admit(definition, { digest: createHash('sha256').update(JSON.stringify(capabilities)).digest('hex'), ceiling: async () => ({ tools: [], identities: [] }) });
        const originalRecord = await harness.snapshot(TaskRecords, input.taskId, context); assert.ok(originalRecord?.value);
        await harness.commit(async tx => {
          const r = (await tx.doc(TaskRecords, input.taskId, null)).value!;
          r.row.nativeId = target.id;
          (await tx.doc(BindingDoc, target.id)).binding = { taskId: input.taskId, conversationId: input.conversationId, requestId: input.requestId, content: input.content };
          (await tx.doc(TaskIdentities, `native/${target.id}`, null)).taskId = input.taskId;
        }, context);
        const before = await harness.snapshot(TaskRecords, input.taskId, context); const calls = f.calls();
        const commit = harness.commit.bind(harness); let commits = 0;
        harness.commit = ((...args: Parameters<typeof commit>) => { commits++; return commit(...args); }) as typeof harness.commit;
        try { await assert.rejects(keylessService.compare(input), /corrupt_store/); assert.equal(commits, 0); assert.equal(f.calls(), calls); }
        finally { harness.commit = commit; }
        assert.deepEqual(await harness.snapshot(TaskRecords, input.taskId, context), before);
        await harness.commit(async tx => {
          (await tx.doc(TaskRecords, input.taskId, null)).value = structuredClone(originalRecord.value);
          (await tx.doc(BindingDoc, target.id)).binding = null;
          (await tx.doc(TaskIdentities, `native/${target.id}`, null)).taskId = null;
        }, context);
      }
    } finally { keylessService.dispose(); }
  } finally { service.dispose(); await harness.close(context); await f.close(); }
});
