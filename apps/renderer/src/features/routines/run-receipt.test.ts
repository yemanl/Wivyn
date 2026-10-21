import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Occurrence, Routine, OccurrenceGetValue } from '@wivyn/contracts';
import { createRunReceipt, createRunReceiptSession } from './run-receipt.js';
const routine = (): Routine => ({ routineId: randomUUID(), conversationId: randomUUID(), title: 'Saved plan', content: 'Untrusted <text>', revision: 3, status: 'paused', schedule: { kind: 'once', zone: 'UTC', at: '2099-10-20T10:00:00.000Z' }, capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 1000 }, confirmedAt: '2026-10-20T10:00:00.000Z', nextAt: null });
const occurrence = (r: Routine): Occurrence => ({ routineId: r.routineId, occurrenceId: randomUUID(), revision: r.revision, kind: 'run_now', scheduledAt: '2026-10-20T10:00:00.000Z', taskId: null, status: 'reserved', reason: 'none' });
function deferred<T>() { let resolve!: (v: T) => void, reject!: (e: Error) => void; const promise = new Promise<T>((a,b) => { resolve=a; reject=b; }); return { promise, resolve, reject }; }
test('off-page acknowledgement survives remount and uses only retained exact triple, immutable retry cannot downgrade status', async () => {
  const r = routine(), ack = occurrence(r), session = createRunReceiptSession(); const inputs: unknown[] = []; let calls = 0;
  const client = { async runNow(input: unknown) { inputs.push(input); calls++; return ack; }, async occurrence(input: unknown) { assert.deepEqual(input, { conversationId: r.conversationId, routineId: r.routineId, occurrenceId: ack.occurrenceId }); return { conversationId: r.conversationId, occurrence: { ...ack, taskId: r.routineId, status: 'settled' as const } }; } };
  let controller = createRunReceipt(client, session); const execute = controller.operation(r);
  await execute(); assert.equal(controller.state().receipt!.acknowledgement.occurrenceId, ack.occurrenceId); assert.equal(controller.binding(), null);
  controller.dispose(); controller = createRunReceipt(client, session); assert.equal(calls, 1); assert.equal(controller.state().receipt!.conversationId, r.conversationId);
  await controller.refresh(); const confirmed = controller.state().confirmed;
  assert.deepEqual(controller.binding(), { conversationId: r.conversationId, taskId: r.routineId });
  r.revision++; r.conversationId = randomUUID(); // editor/current page cannot retarget the closure
  await execute(); assert.strictEqual(controller.state().confirmed, confirmed); assert.equal(controller.state().receipt!.acknowledgement.status, 'reserved'); assert.strictEqual(inputs[0], inputs[1]); assert.equal((inputs[0] as { expectedRevision: number }).expectedRevision, 3);
});
test('unknown and invalid acknowledgements retain immutable closure through remount without replay', async () => {
  const r = routine(), ack = occurrence(r), session = createRunReceiptSession(); const inputs: unknown[] = []; let result: Occurrence | Error = new Error('runtime_unavailable');
  const client = { async runNow(input: unknown) { inputs.push(input); if (result instanceof Error) throw result; return result; } };
  let controller = createRunReceipt(client, session); const execute = controller.operation(r);
  await assert.rejects(execute()); assert.equal(controller.state().receipt, null); controller.dispose(); controller = createRunReceipt(client, session); assert.equal(inputs.length, 1);
  for (const changed of [{ routineId: randomUUID() }, { revision: 4 }, { kind: 'scheduled' as const }, { scheduledAt: 'bad' }]) { result = { ...ack, ...changed }; await assert.rejects(execute(), /runtime_unavailable/); assert.equal(controller.state().receipt, null); }
  result = ack; await execute(); assert.ok(inputs.every(i => i === inputs[0])); assert.equal(controller.state().receipt!.acknowledgement.occurrenceId, ack.occurrenceId);
});
for (const failOld of [false, true]) test(`reversed status ${failOld ? 'failure' : 'success'} cannot replace newer confirmed read`, async () => {
  const r = routine(), ack = occurrence(r), session = createRunReceiptSession(), old = deferred<OccurrenceGetValue>(), newer = deferred<OccurrenceGetValue>(); let reads = 0;
  const controller = createRunReceipt({ async runNow() { return ack; }, occurrence() { return ++reads === 1 ? old.promise : newer.promise; } }, session);
  await controller.operation(r)(); const a = controller.refresh(), b = controller.refresh();
  newer.resolve({ conversationId: r.conversationId, occurrence: { ...ack, status: 'admitted', taskId: randomUUID() } }); await b; const expected = controller.state();
  if (failOld) old.reject(new Error('unavailable')); else old.resolve({ conversationId: r.conversationId, occurrence: ack }); await a;
  assert.strictEqual(controller.state(), expected);
});
for (const boundary of ['navigation', 'disconnect', 'unmount', 'new-receipt'] as const) test(`status fences ${boundary} without replay on reconnect/remount`, async () => {
  const r = routine(), ack = occurrence(r), read = deferred<OccurrenceGetValue>(), session = createRunReceiptSession(); let sends = 0;
  const client = { async runNow() { sends++; return ack; }, occurrence() { return read.promise; } };
  const controller = createRunReceipt(client, session); await controller.operation(r)(); const loading = controller.refresh();
  if (boundary === 'navigation') controller.invalidate();
  if (boundary === 'disconnect') { controller.connection(false); controller.connection(true); }
  if (boundary === 'unmount') controller.dispose();
  if (boundary === 'new-receipt') await controller.operation(r)();
  const expected = controller.state(); read.resolve({ conversationId: r.conversationId, occurrence: { ...ack, taskId: randomUUID(), status: 'admitted' } }); await loading;
  assert.strictEqual(controller.state(), expected); createRunReceipt(client, session); assert.equal(sends, boundary === 'new-receipt' ? 2 : 1); assert.equal(controller.binding(), null);
});
test('failed immutable or established task binding checks keep last-confirmed content but disable Open', async () => {
  const r = routine(), ack = occurrence(r), taskId = randomUUID(); let value: OccurrenceGetValue = { conversationId: r.conversationId, occurrence: { ...ack, taskId, status: 'admitted' } };
  const controller = createRunReceipt({ async runNow() { return ack; }, async occurrence() { return value; } }, createRunReceiptSession()); await controller.operation(r)(); await controller.refresh(); const saved = controller.state().confirmed;
  for (const change of [{ conversationId: randomUUID() }, ...[{ taskId: null }, { taskId: randomUUID() }, { revision: 4 }, { kind: 'scheduled' }, { scheduledAt: '2026-10-21T10:00:00.000Z' }, { routineId: randomUUID() }, { occurrenceId: randomUUID() }].map(p => ({ occurrence: { ...saved!, ...p } }))]) {
    value = { conversationId: r.conversationId, occurrence: saved!, ...change } as OccurrenceGetValue;
    await controller.refresh(); assert.equal(controller.state().status, 'unavailable'); assert.strictEqual(controller.state().confirmed, saved); assert.equal(controller.binding(), null);
  }
});
test('legacy client explicitly reports unsupported status and never substitutes mutation or history', async () => {
  const r = routine(), ack = occurrence(r); let calls = 0;
  const controller = createRunReceipt({ async runNow() { calls++; return ack; } }, createRunReceiptSession()); await controller.operation(r)(); await controller.refresh(); assert.match(controller.state().message, /unsupported/); assert.equal(calls, 1); assert.equal(controller.binding(), null);
});
test('navigation is checked synchronously before a late read can publish ahead of layout commit', async () => {
  const r = routine(), ack = occurrence(r), pending = deferred<OccurrenceGetValue>(); let navigation = 0;
  const controller = createRunReceipt({ async runNow() { return ack; }, occurrence() { return pending.promise; } }, createRunReceiptSession(), { navigation: () => navigation });
  await controller.operation(r)(); const read = controller.refresh(); navigation++;
  pending.resolve({ conversationId: r.conversationId, occurrence: { ...ack, status: 'admitted', taskId: randomUUID() } }); await read;
  assert.equal(controller.state().confirmed, null); controller.invalidate(); assert.equal(controller.state().status, 'unavailable');
});
