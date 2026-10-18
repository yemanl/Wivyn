import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TaskBinding, TaskLifecycle, TaskSummary } from '@wivyn/contracts';
import { createAttentionSession, createTaskDetail } from './attention-controller.js';
const a = { taskId: 'a', conversationId: 'source-b' };
const b = { taskId: 'b', conversationId: 'source-b' };
function detail(binding = a, closed = false): TaskLifecycle {
  return { task: { schemaVersion: 1, ...binding, requestId: 'original-request', content: 'Exact <untrusted> instructions', status: 'needs_attention', reason: 'uncertain_effect', cancelRequested: false, answer: null }, archived: true, attentionClosedAt: closed ? '2026-10-18T00:00:00.000Z' : null, retryOf: null, resultId: null, execution: null, createdAt: null, settledAt: null };
}
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

test('detail generations fence both directions of late reads/failures, mismatched identity, disconnect and disposed lifetime', async () => {
  const first = deferred<TaskLifecycle>(); const late = deferred<TaskLifecycle>();
  let read = (_binding: TaskBinding) => first.promise;
  const client = { task: (binding: TaskBinding) => read(binding), closeAttention: async () => ({} as TaskSummary) };
  const session = createAttentionSession(client); const reader = createTaskDetail(client, session, () => {});
  const old = reader.select(a); read = async () => detail(b); await reader.select(b);
  first.resolve(detail(a)); await old; assert.equal(reader.state().detail!.task.taskId, 'b');
  read = () => late.promise; const failed = reader.select(a); read = async () => detail(b); await reader.select(b);
  late.reject(new Error('PRIVATE_NATIVE_ERROR')); await failed; assert.equal(reader.state().status, 'ready');
  read = async () => detail(a); await reader.select(b); assert.equal(reader.state().status, 'unavailable'); assert.equal(reader.state().detail, null);
  const held = deferred<TaskLifecycle>(); read = () => held.promise; const disconnected = reader.select(a);
  reader.connection(false); held.resolve(detail(a)); await disconnected; assert.equal(reader.state().detail, null);
  reader.connection(true); await reader.refresh(); assert.equal(reader.state().detail!.task.taskId, 'a');
  const disposed = deferred<TaskLifecycle>(); read = () => disposed.promise; const finalRead = reader.refresh(); reader.dispose();
  const disposedState = reader.state(); disposed.resolve(detail(a, true)); await finalRead; assert.equal(reader.state(), disposedState);
  await reader.close(a); assert.equal(session.get(a.conversationId), undefined);
});

test('closure invalidates older open reads; failed post-commit refresh is separate and cannot resend closure', async () => {
  let calls = 0; let next: Promise<TaskLifecycle> = Promise.resolve(detail());
  const reply = deferred<TaskSummary>();
  const client = { task: async () => next, closeAttention: async () => { calls++; return reply.promise; } };
  const session = createAttentionSession(client); const reader = createTaskDetail(client, session, () => {});
  await reader.select(a);
  const old = deferred<TaskLifecycle>(); next = old.promise; const previousRead = reader.refresh();
  await reader.close(a); assert.equal(calls, 0, 'cannot mutate during a read');
  old.resolve(detail()); await previousRead;
  const close = reader.close(a); await reader.close(a); assert.equal(calls, 1);
  next = Promise.reject(new Error('read unavailable')); void next.catch(() => {});
  reply.resolve({} as TaskSummary); await close; await flush();
  assert.equal(session.get(a.conversationId)!.status, 'confirmed'); assert.equal(reader.state().status, 'unavailable');
  await reader.close(a); await reader.retry(); assert.equal(calls, 1);
  next = Promise.resolve(detail(a, true)); await reader.refresh();
  assert.equal(reader.state().detail!.attentionClosedAt, detail(a, true).attentionClosedAt);
  assert.equal(reader.state().detail!.task.reason, 'uncertain_effect'); reader.dispose();
});

test('late closure completion never replaces a newer destination, including a row action awaiting an old read', async () => {
  const reply = deferred<TaskSummary>(); let calls = 0;
  const client = { task: async (binding: TaskBinding) => detail(binding), closeAttention: async () => { calls++; return reply.promise; } };
  const session = createAttentionSession(client); const reader = createTaskDetail(client, session, () => {});
  await reader.select(a); const close = reader.close(a); await reader.select(b);
  reply.resolve({} as TaskSummary); await close; await flush();
  assert.equal(reader.state().detail!.task.taskId, 'b'); await reader.close(a); assert.equal(calls, 1); reader.dispose();
});

test('unknown closure survives panel loss, reconciles read-only or explicitly retries the exact operation after current unclosed proof', async () => {
  const inputs: unknown[] = []; let closed = false;
  const client = { task: async () => detail(a, closed), closeAttention: async (input: { taskId: string; conversationId: string; requestId: string }) => { inputs.push(input); throw new Error('runtime_unavailable'); } };
  const session = createAttentionSession(client); let reader = createTaskDetail(client, session, () => {});
  await reader.select(a); await reader.close(a); await flush(); const captured = session.get(a.conversationId)!.input;
  assert.equal(session.get(a.conversationId)!.status, 'unknown'); reader.dispose();
  const held = deferred<TaskLifecycle>(); const remountClient = { task: async () => held.promise };
  reader = createTaskDetail(remountClient, session, () => {}); const reading = reader.select(a);
  await reader.retry(); assert.equal(inputs.length, 1);
  held.resolve(detail()); await reading; await reader.retry(); await flush();
  assert.deepEqual(inputs, [captured, captured]); reader.dispose();
  closed = true; reader = createTaskDetail(client, session, () => {}); await reader.select(a); await flush();
  assert.equal(session.get(a.conversationId)!.status, 'confirmed'); await reader.retry(); assert.equal(inputs.length, 2); reader.dispose();
});

test('not_stopped explains native/Action prerequisites, keeps open state and blocks different-target closure; no automatic reconnect mutation', async () => {
  let calls = 0;
  const client = { task: async (binding: TaskBinding) => detail(binding), closeAttention: async () => { calls++; throw new Error('not_stopped'); } };
  const session = createAttentionSession(client); const reader = createTaskDetail(client, session, () => {});
  await reader.select(a); await reader.close(a); await flush();
  assert.match(session.get(a.conversationId)!.message, /slot occupied/); assert.match(session.get(a.conversationId)!.message, /never approves or resumes/);
  assert.equal(reader.state().detail!.attentionClosedAt, null);
  await reader.select(b); await reader.close(b); reader.connection(false); await reader.retry(); reader.connection(true); await reader.refresh(); assert.equal(calls, 1); reader.dispose();
});

test('same-binding refresh ordering cannot restore open controls or failures over a newer authoritative closure', async () => {
  const older = deferred<TaskLifecycle>(); let next = Promise.resolve(detail());
  const client = { task: async () => next, closeAttention: async () => ({} as TaskSummary) };
  const session = createAttentionSession(client); const reader = createTaskDetail(client, session, () => {});
  await reader.select(a); next = older.promise; const first = reader.refresh();
  next = Promise.resolve(detail(a, true)); await reader.refresh(); older.resolve(detail()); await first;
  assert.equal(reader.state().detail!.attentionClosedAt, detail(a, true).attentionClosedAt);
  const failure = deferred<TaskLifecycle>(); next = failure.promise; const failing = reader.refresh();
  next = Promise.resolve(detail(a, true)); await reader.refresh(); failure.reject(new Error('late private failure')); await failing;
  assert.equal(reader.state().status, 'ready'); assert.equal(reader.state().detail!.attentionClosedAt, detail(a, true).attentionClosedAt); reader.dispose();
});


test('stopped-proof refusal explains reopen recovery and explicit retry retains the original target/request after panel remount', async () => {
  const inputs: { taskId: string; conversationId: string; requestId: string }[] = [];
  let stopped = false; let closed = false;
  const client = {
    task: async (binding: TaskBinding) => detail(binding, closed),
    closeAttention: async (input: { taskId: string; conversationId: string; requestId: string }) => {
      inputs.push(input);
      if (!stopped) throw new Error('not_stopped');
      closed = true; return {} as TaskSummary;
    },
  };
  const session = createAttentionSession(client); let reader = createTaskDetail(client, session, () => {});
  await reader.select(a); await reader.close(a); await flush();
  const original = session.get(a.conversationId)!.input;
  assert.equal(session.get(a.conversationId)!.status, 'refused');
  assert.match(session.get(a.conversationId)!.message, /quit and reopen Wivyn, refresh this exact task, then explicitly retry/);
  assert.equal(reader.state().detail!.attentionClosedAt, null);
  reader.dispose(); stopped = true;
  reader = createTaskDetail(client, session, () => {}); await reader.select(a); await reader.refresh();
  assert.deepEqual(inputs, [original], 'remount and reads do not retry closure');
  await reader.retry(); await flush();
  assert.deepEqual(inputs, [original, original]); assert.equal(session.get(a.conversationId)!.status, 'confirmed');
  assert.equal(reader.state().detail!.attentionClosedAt, detail(a, true).attentionClosedAt);
  reader.dispose();
});

for (const failure of ['not_stopped', 'runtime_unavailable']) test(`retained ${failure} closure reconciles with binding-only reads and retries the original request after remount`, async () => {
  const inputs: { taskId: string; conversationId: string; requestId: string }[] = [];
  const reads: TaskBinding[] = [];
  let closed = false;
  let next: Promise<TaskLifecycle> | undefined;
  const client = {
    async task(binding: TaskBinding) {
      reads.push({ ...binding });
      // Model the strict private task_detail boundary: mutation requestId is not a read field.
      assert.deepEqual(binding, a);
      return next ?? detail(a, closed);
    },
    async closeAttention(input: { taskId: string; conversationId: string; requestId: string }) {
      inputs.push({ ...input });
      if (inputs.length === 1) throw new Error(failure);
      closed = true; return {} as TaskSummary;
    },
  };
  const session = createAttentionSession(client); let reader = createTaskDetail(client, session, () => {});
  await reader.select(a); await reader.close(a); await flush();
  const captured = session.get(a.conversationId)!.input;
  assert.equal(session.get(a.conversationId)!.status, failure === 'not_stopped' ? 'refused' : 'unknown');
  reader.dispose(); reader = createTaskDetail(client, session, () => {});
  const held = deferred<TaskLifecycle>(); next = held.promise;
  // The mounted Reconcile button passes this retained mutation input to select.
  const reconciliation = reader.select(captured);
  await reader.retry(); assert.equal(inputs.length, 1, 'pending reconciliation cannot resend closure');
  held.resolve(detail()); await reconciliation; next = undefined;
  assert.equal(reader.state().status, 'ready');
  assert.deepEqual(reader.state().binding, a);
  assert.equal(reader.state().detail!.attentionClosedAt, null);
  await reader.refresh(); assert.equal(reader.state().status, 'ready');
  assert.equal(inputs.length, 1, 'reconciliation and refresh perform reads only');
  assert.equal(session.get(a.conversationId)!.input, captured, 'read projection preserves retained mutation identity');
  assert.ok(captured.requestId);
  await reader.retry(); await flush();
  assert.deepEqual(inputs, [captured, captured]);
  assert.equal(session.get(a.conversationId)!.status, 'confirmed');
  assert.equal(reader.state().status, 'ready');
  assert.equal(reader.state().detail!.attentionClosedAt, detail(a, true).attentionClosedAt);
  assert.ok(reads.length >= 5); assert.ok(reads.every(binding => Object.keys(binding).length === 2));
  reader.dispose();
});
