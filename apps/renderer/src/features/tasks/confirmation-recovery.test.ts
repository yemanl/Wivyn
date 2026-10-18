import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConfirmationRecovery } from './confirmation-recovery.js';
import type { TaskConfirmationClient, ReviewedTaskAdmission } from '@wivyn/contracts';
const a: ReviewedTaskAdmission = { conversationId: 'a', taskId: 'task-a', requestId: 'request-a', content: 'Exact saved instructions <b>中文</b>', capabilities: [{ id: 'capability-1', label: 'Saved capability' }], budget: { modelRequests: 3, toolCalls: 4, durationMs: 6000 }, retryOf: 'old-a' };
const b = { ...a, conversationId: 'b', taskId: 'task-b', requestId: 'request-b' };
const binding = ({ conversationId, taskId, requestId }: ReviewedTaskAdmission) => ({ conversationId, taskId, requestId });
function deferred<T>() { let resolve!: (v: T) => void; let reject!: (e: Error) => void; const promise = new Promise<T>((r, j) => { resolve = r; reject = j; }); return { promise, resolve, reject }; }
function fixture() {
  let saved = [a, b], disposition: 'matched' | 'absent' = 'absent', forwards = 0, acks = 0;
  const client: TaskConfirmationClient = {
    summaries: async () => saved.map(binding), read: async v => saved.find(e => e.taskId === v.taskId)!,
    reconcile: async input => ({ input, disposition }), retry: async input => { assert.deepEqual(input, a); forwards++; disposition = 'matched'; },
    acknowledge: async p => { acks++; saved = saved.filter(e => e.taskId !== p.input.taskId); }, release: async input => { saved = saved.filter(e => e.taskId !== input.taskId); },
  };
  return { client, matched() { disposition = 'matched'; }, forwards: () => forwards, acks: () => acks };
}
test('destroyed Renderer restores exact complete review independently of selected chat/history; no automatic submit', async () => {
  const f = fixture(); const old = createConfirmationRecovery(f.client); await old.refresh(); await old.inspect(binding(a));
  const fresh = createConfirmationRecovery(f.client); assert.equal(fresh.blocked('a'), true);
  await fresh.refresh(); assert.equal(fresh.blocked('b'), true); await fresh.inspect(binding(a));
  assert.deepEqual(fresh.state().input, a); assert.equal(fresh.state().phase, 'absent'); assert.equal(f.forwards(), 0);
  await fresh.retry(); assert.equal(f.forwards(), 1); assert.equal(fresh.state().phase, 'matched');
  await fresh.acknowledge(); assert.equal(f.acks(), 1); assert.deepEqual(fresh.state().summaries, [binding(b)]); assert.equal(fresh.blocked('a'), false);
});
test('committed lost ACK recognizes original without submit; matched cleanup cannot cross-clear B', async () => {
  const f = fixture(); f.matched(); const c = createConfirmationRecovery(f.client); await c.refresh(); await c.inspect(binding(a));
  await c.retry(); await c.release(); assert.equal(f.forwards(), 0); assert.equal(f.acks(), 0);
  await c.acknowledge(); assert.deepEqual(c.state().summaries, [binding(b)]);
});
test('late success/failure, disconnected reads and changed-envelope replies never restore retry eligibility', async () => {
  const f = fixture(); const held = deferred<ReviewedTaskAdmission>(); f.client.read = async () => held.promise;
  const c = createConfirmationRecovery(f.client); await c.refresh(); const pending = c.inspect(binding(a)); c.connection(false); held.resolve(a); await pending;
  assert.equal(c.state().input, null); assert.equal(c.state().phase, 'unavailable'); await c.retry(); assert.equal(f.forwards(), 0);
  c.connection(true); f.client.read = async () => a; f.client.reconcile = async () => ({ input: b, disposition: 'absent' }); await c.inspect(binding(a));
  assert.equal(c.state().phase, 'unavailable'); await c.release(); assert.equal(c.blocked('a'), true);
});
test('repeated keyboard/in-flight retries converge; cleanup uncertainty blocks all replacement reviews', async () => {
  const f = fixture(); const c = createConfirmationRecovery(f.client); await c.refresh(); await c.inspect(binding(a));
  const held = deferred<void>(); let calls = 0; f.client.retry = async () => { calls++; await held.promise; };
  const pending = c.retry(); await c.retry(); await c.release(); assert.equal(calls, 1); held.resolve(); await pending;
  f.matched(); await c.reconcile(); f.client.acknowledge = async () => { throw new Error('confirmation_uncertain'); };
  await c.acknowledge(); assert.equal(c.state().phase, 'uncertain'); assert.equal(c.blocked('unrelated'), true); assert.match(c.state().message, /exact task was admitted/);
});
test('new destination invalidates old read without restoring stale input; absence release keeps B', async () => {
  const f = fixture(); const held = deferred<ReviewedTaskAdmission>(); f.client.read = async v => v.taskId === a.taskId ? held.promise : b;
  const c = createConfirmationRecovery(f.client); await c.refresh(); const pending = c.inspect(binding(a)); await c.inspect(binding(b)); held.resolve(a); await pending;
  assert.deepEqual(c.state().input, b); await c.release(); assert.deepEqual(c.state().summaries, [binding(a)]); assert.equal(f.forwards(), 0);
});
test('current-policy refusal retains exact saved review and explains fresh ordered absence without widening it', async () => {
  const f = fixture(); const c = createConfirmationRecovery(f.client); await c.refresh(); await c.inspect(binding(a));
  f.client.retry = async input => { assert.deepEqual(input, a); throw new Error('policy_denied'); };
  await c.retry(); assert.equal(c.state().phase, 'absent'); assert.match(c.state().message, /Engine refused/); assert.deepEqual(c.state().input, a); assert.equal(c.blocked('a'), true);
});
test('discovery failure or removal invalidates an older comparison before it can restore retry eligibility', async () => {
  const f = fixture(); const held = deferred<{ input: ReviewedTaskAdmission; disposition: 'absent' }>();
  f.client.reconcile = async () => held.promise;
  const c = createConfirmationRecovery(f.client); await c.refresh(); const pending = c.inspect(binding(a));
  for (let i = 0; i < 4; i++) await Promise.resolve();
  f.client.summaries = async () => { throw new Error('confirmation_unavailable'); }; await c.refresh();
  held.resolve({ input: a, disposition: 'absent' }); await pending;
  assert.equal(c.state().phase, 'unavailable'); await c.retry(); assert.equal(f.forwards(), 0);
  f.client.summaries = async () => [binding(b)]; await c.refresh(); assert.equal(c.state().input, null); assert.equal(c.blocked('a'), false);
});
test('object key order changes across strict private parsing preserve proof; capability array reordering conflicts', async () => {
  const f = fixture(); const c = createConfirmationRecovery(f.client);
  f.client.reconcile = async input => ({ disposition: 'matched', input: { capabilities: input.capabilities.map(v => ({ label: v.label, id: v.id })), retryOf: input.retryOf, budget: { durationMs: input.budget.durationMs, toolCalls: input.budget.toolCalls, modelRequests: input.budget.modelRequests }, content: input.content, requestId: input.requestId, taskId: input.taskId, conversationId: input.conversationId } });
  await c.refresh(); await c.inspect(binding(a)); assert.equal(c.state().phase, 'matched');
  const two = { ...a, capabilities: [...a.capabilities, { id: 'second', label: 'Second' }] };
  f.client.read = async () => two; f.client.reconcile = async input => ({ input: { ...input, capabilities: [...input.capabilities].reverse() }, disposition: 'matched' });
  await c.inspect(binding(a)); assert.equal(c.state().phase, 'unavailable'); await c.acknowledge(); assert.equal(f.acks(), 0);
});
test('successful acknowledgement/release publishes exact removal while later discovery is still pending', async () => {
  for (const kind of ['acknowledge', 'release'] as const) {
    const f = fixture(); if (kind === 'acknowledge') f.matched();
    const c = createConfirmationRecovery(f.client); await c.refresh(); await c.inspect(binding(a));
    const removed = deferred<void>(); const discovery = deferred<ReturnType<typeof binding>[]>();
    f.client.summaries = async () => discovery.promise;
    const unsubscribe = c.subscribe(() => { if (!c.state().input) removed.resolve(); });
    let finished = false;
    const pending = c[kind]().then(() => { finished = true; });
    await removed.promise;
    assert.equal(finished, false);
    assert.equal(c.state().phase, 'idle'); assert.equal(c.state().input, null);
    assert.deepEqual(c.state().summaries, [binding(b)]);
    assert.deepEqual(c.state().settled, { input: a, admitted: kind === 'acknowledge' });
    await c.retry(); assert.equal(f.forwards(), 0);
    discovery.resolve([binding(b)]); await pending; unsubscribe();
    assert.equal(finished, true); assert.deepEqual(c.state().summaries, [binding(b)]);
  }
});
test('verified admitted survives latched cleanup/discovery/read failure and disconnect', async () => {
  const f = fixture(); f.matched(); const c = createConfirmationRecovery(f.client);
  await c.refresh(); await c.inspect(binding(a));
  const uncertain = async () => { throw new Error('confirmation_uncertain'); };
  f.client.acknowledge = uncertain; f.client.summaries = uncertain; f.client.read = uncertain;
  await c.acknowledge();
  assert.equal(c.state().phase, 'uncertain'); assert.match(c.state().message, /exact task was admitted/);
  c.connection(false); assert.match(c.state().message, /exact task was admitted/);
  c.connection(true); await c.refresh(); await c.inspect(binding(a));
  assert.match(c.state().message, /exact task was admitted/);
  assert.equal(c.state().phase, 'uncertain'); await c.retry(); assert.equal(f.forwards(), 0);
  assert.equal(c.blocked('unrelated'), true);
});
test('exact cleanup outcome survives panel lifetime invalidation without overwriting a newer destination', async () => {
  for (const kind of ['acknowledge', 'release'] as const) {
    const f = fixture(); if (kind === 'acknowledge') f.matched();
    const outcomes: { input: ReviewedTaskAdmission; admitted: boolean }[] = [];
    const c = createConfirmationRecovery(f.client, outcome => { outcomes.push(outcome); });
    await c.refresh(); await c.inspect(binding(a));
    const held = deferred<void>();
    if (kind === 'acknowledge') { const original = f.client.acknowledge; f.client.acknowledge = async value => { await held.promise; await original(value); }; }
    else { const original = f.client.release; f.client.release = async value => { await held.promise; await original(value); }; }
    const pending = c[kind](); c.connection(false); c.connection(true);
    held.resolve(); await pending;
    assert.deepEqual(outcomes, [{ input: a, admitted: kind === 'acknowledge' }]);
    assert.equal(c.state().input, null); assert.deepEqual(c.state().summaries, [binding(b)]);
    await c.inspect(binding(b));
    assert.deepEqual(c.state().input, b); assert.deepEqual(c.state().summaries, [binding(b)]);
    assert.equal(f.forwards(), 0);
  }
});
test('normal-admission proof cannot retarget a pending inspection, and supersedes an older read of its own envelope', async () => {
  const f = fixture(); let finish!: (input: ReviewedTaskAdmission) => void;
  f.client.read = async () => new Promise<ReviewedTaskAdmission>(resolve => { finish = resolve; });
  const c = createConfirmationRecovery(f.client); await c.refresh();
  const pendingB = c.inspect(binding(b));
  c.recordAdmitted({ input: a, disposition: 'matched' });
  assert.equal(c.state().input, null); assert.equal(c.state().verifiedAdmitted, null);
  finish(b); await pendingB; assert.deepEqual(c.state().input, b); assert.equal(c.state().phase, 'absent');
  const pendingA = c.inspect(binding(a));
  c.recordAdmitted({ input: a, disposition: 'matched' });
  finish(a); await pendingA;
  assert.deepEqual(c.state().verifiedAdmitted, a); assert.equal(c.state().phase, 'checking');
  assert.match(c.state().message, /exact task was admitted/);
  assert.equal(f.forwards(), 0);
});
