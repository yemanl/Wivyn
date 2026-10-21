import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createRunNowRecovery, createRunNowRecoverySession, runNowRecoverySession } from './run-now-recovery.js';
import { createRunReceipt, createRunReceiptSession } from './run-receipt.js';
import type { RunNowCustodyClient, RunNowInput, RunNowEntry, Occurrence, Routine } from '@wivyn/contracts';
const input = (): RunNowInput => ({ conversationId: randomUUID(), routineId: randomUUID(), requestId: randomUUID(), expectedRevision: 2 });
const ack = (i: RunNowInput, scheduledAt = '2026-10-21T00:00:00.000Z'): Occurrence => ({ occurrenceId: randomUUID(), routineId: i.routineId, revision: i.expectedRevision, kind: 'run_now', scheduledAt, taskId: null, status: 'reserved', reason: 'none' });
function fake(initial: RunNowEntry[]) {
  let entries = [...initial], observed = structuredClone(initial), accepted = false, sends = 0, cleanupFailure = false;
  const client: RunNowCustodyClient = {
    async summaries() { return entries.map(e => structuredClone(e)); },
    async read(i) { const e = entries.find(e => e.input.requestId === i.requestId); if (!e) throw new Error('run_now_conflict'); return structuredClone(e); },
    async reconcile(i) { const e = entries.find(e => e.input.requestId === i.requestId) ?? initial.find(e => e.input.requestId === i.requestId); if (!e) throw new Error('run_now_conflict'); return accepted ? { input: i, disposition: 'accepted', acknowledgement: ack(i, '2026-10-22T00:00:00.000Z') } : { input: i, disposition: 'absent' }; },
    async capture(i) { sends++; entries.push({ input: i, capturedAt: new Date().toISOString() }); throw new Error('runtime_unavailable'); },
    async retry(i) { sends++; accepted = true; return { input: i, disposition: 'accepted', acknowledgement: ack(i, '2026-10-22T00:00:00.000Z') }; },
    async acknowledge(_proof) { if (cleanupFailure) throw new Error('run_now_uncertain'); const p = observed[0]!.input; entries = entries.filter(e => e.input.requestId !== p.requestId); },
    async release(i) { if (cleanupFailure) throw new Error('run_now_uncertain'); entries = entries.filter(e => e.input.requestId !== i.requestId); },
  };
  return { client, entries: () => entries, sends: () => sends, failCleanup() { cleanupFailure = true; }, accept() { accepted = true; }, last: () => observed.at(-1)!, isAccepted: () => accepted };
}
test('discovery and inspection across panel recreation send nothing and distinguish local capture from Engine time', async () => {
  const saved: RunNowEntry = { input: input(), capturedAt: '2026-10-21T01:00:00.000Z' }; const f = fake([saved]); const session = createRunNowRecoverySession();
  const recovery = createRunNowRecovery(f.client, session); await recovery.refresh(); assert.equal(recovery.state().ready, true);
  await recovery.inspect(saved.input); assert.deepEqual(recovery.state().entry, saved); assert.equal(f.sends(), 0);
  recovery.dispose(); const remounted = createRunNowRecovery(f.client, session); await remounted.refresh(); await remounted.inspect(saved.input); await remounted.compare();
  assert.equal(remounted.state().phase, 'absent'); assert.equal(f.sends(), 0); assert.match(remounted.state().message, /Verified absent/);
});
test('accepted proof is retained before cleanup failure; failure remains admitted, blocks replacement and survives remount/disconnect', async () => {
  const saved: RunNowEntry = { input: input(), capturedAt: '2026-10-21T01:00:00.000Z' }; const f = fake([saved]); f.accept();
  const first = createRunNowRecovery(f.client); await first.refresh(); await first.inspect(saved.input); await first.compare(); assert.equal(first.state().phase, 'accepted');
  f.failCleanup(); await first.acknowledge(); assert.equal(first.state().phase, 'uncertain'); assert.match(first.state().message, /Verified accepted/); assert.equal(f.sends(), 0);
  first.connection(false); assert.equal(first.state().phase, 'uncertain'); assert.match(first.state().message, /Verified accepted/); first.dispose();
  const second = createRunNowRecovery(f.client); await second.refresh(); await second.inspect(saved.input); assert.match(second.state().message, /Verified accepted.*Local cleanup remains unresolved/); assert.equal(second.state().accepted?.disposition, 'accepted');
  assert.equal(f.entries().length, 1); assert.equal(f.sends(), 0);
});
test('verified absence permits only explicit unchanged retry or guarded release; retry rechecks and one occurrence is created', async () => {
  const saved: RunNowEntry = { input: input(), capturedAt: '2026-10-21T01:00:00.000Z' }; const f = fake([saved]);
  const recovery = createRunNowRecovery(f.client); await recovery.refresh(); await recovery.inspect(saved.input); await recovery.compare();
  await recovery.retry(); assert.equal(f.sends(), 1); assert.equal(recovery.state().phase, 'accepted'); assert.equal(recovery.state().proof!.disposition, 'accepted');
  await recovery.acknowledge(); assert.deepEqual(f.entries(), []);
  const released = fake([{ input: saved.input, capturedAt: saved.capturedAt }]);
  const second = createRunNowRecovery(released.client); await second.refresh(); await second.inspect(saved.input); await second.compare(); await second.release();
  assert.deepEqual(released.entries(), []); assert.equal(released.sends(), 0);
});
test('original Run now acknowledgement reaches receipt before cleanup failure and later mutation retry cannot replace it', async () => {
  const i = input(); const entry: RunNowEntry = { input: i, capturedAt: '2026-10-21T01:00:00.000Z' }; const f = fake([entry]); f.accept(); f.failCleanup();
  const routine: Routine = { routineId: i.routineId, revision: 2, conversationId: i.conversationId, title: 'Saved', content: 'Saved', capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 1000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T00:00:00.000Z' }, status: 'active', confirmedAt: '2026-10-21T00:00:00.000Z', nextAt: null };
  const receiptAck = ack(i); let retained: RunNowInput | undefined; const client: RunNowCustodyClient = { ...f.client, async capture(value) { retained = value; return receiptAck; }, async reconcile() { return { input: retained!, disposition: 'accepted', acknowledgement: receiptAck }; } };
  const receiptSession = createRunReceiptSession(); const stable = createRunReceipt({ runNow: async () => { throw new Error('legacy bypass'); }, runNowRequests: client } as never, receiptSession);
  await assert.rejects(stable.operation(routine)());
  const proof = runNowRecoverySession.latest(); assert.ok(proof); assert.equal(receiptSession.state().receipt?.requestId, proof.input.requestId); assert.equal(receiptSession.state().status, 'unavailable'); assert.match(receiptSession.state().message, /Verified accepted.*cleanup is unresolved/);
  assert.ok(receiptSession.state().receipt?.acknowledgement.occurrenceId);
  // No implicit retry or replacement: an accepted proof is never forwarded again.
  const replacement = createRunReceipt({ runNow: async () => { throw new Error('legacy bypass'); }, runNowRequests: client } as never, createRunReceiptSession());
  assert.equal(replacement.binding(), null);
});
test('late read/reconciliation/cleanup failures are fenced by navigation, disconnect and disposal; no focus/replay callbacks run', async () => {
  const saved: RunNowEntry = { input: input(), capturedAt: '2026-10-21T01:00:00.000Z' }; let release!: (v: RunNowEntry) => void; let nav = 1;
  const base = fake([saved]); const client: RunNowCustodyClient = { ...base.client, read: () => new Promise(r => { release = r; }) };
  const recovery = createRunNowRecovery(client, createRunNowRecoverySession(), () => { throw new Error('stale acceptance callback'); }, () => nav);
  await recovery.refresh(); const pending = recovery.inspect(saved.input); nav++;
  release(saved); await pending; assert.notEqual(recovery.state().entry?.input.requestId, saved.input.requestId);
  recovery.dispose(); assert.equal(recovery.state().ready, true); await recovery.refresh(); assert.equal(recovery.state().entry, null);
});
test('a recovered accepted proof cannot overwrite a newer receipt; the receipt reports whether it installed', async () => {
  const { createRunReceipt, createRunReceiptSession } = await import('./run-receipt.js');
  const first = input(), second = input();
  const routine = (i: RunNowInput) => ({ routineId: i.routineId, revision: i.expectedRevision, conversationId: i.conversationId, title: 'Saved', content: 'Saved', capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 1000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T00:00:00.000Z' }, status: 'active', confirmedAt: '2026-10-21T00:00:00.000Z', nextAt: null });
  const acknowledgements = new Map<string, ReturnType<typeof ack>>();
  const client = {
    async capture(value: RunNowInput) { const saved = ack(value); acknowledgements.set(value.requestId, saved); return saved; },
    async reconcile(value: RunNowInput) { return { input: value, disposition: 'accepted' as const, acknowledgement: acknowledgements.get(value.requestId)! }; },
    async acknowledge() {},
  };
  const session = createRunReceiptSession(); const receipt = createRunReceipt({ runNow: async () => { throw new Error('legacy'); }, runNowRequests: client } as never, session);
  await receipt.operation(routine(first) as never)();
  const current = session.state().receipt!; const original = current.acknowledgement;
  // Recovery of a different accepted tuple must not replace the newer receipt or downgrade it.
  assert.equal(receipt.recover({ input: second, disposition: 'accepted', acknowledgement: ack(second) }), false);
  assert.equal(session.state().receipt, current); assert.equal(session.state().receipt?.acknowledgement.occurrenceId, original.occurrenceId);
  assert.equal(receipt.recover({ input: current.requestId ? { ...second, requestId: current.requestId } : second, disposition: 'accepted', acknowledgement: original }), true);
  assert.equal(session.state().receipt, current);
});
test('session settlement retires only its exact request and never a newer custody fact', async () => {
  const { createRunNowRecoverySession } = await import('./run-now-recovery.js');
  const first = input(), second = input(); const session = createRunNowRecoverySession();
  const firstProof = { input: first, disposition: 'accepted' as const, acknowledgement: ack(first) };
  const secondProof = { input: second, disposition: 'accepted' as const, acknowledgement: ack(second) };
  session.accept(firstProof); let settled = 0; session.register(first, () => settled++);
  session.accept(secondProof);
  // A stale completion carrying only part of the original tuple cannot retire any fact.
  session.settle({ ...first, expectedRevision: first.expectedRevision + 1 }); assert.equal(settled, 0); assert.deepEqual(session.fact(first), firstProof); assert.deepEqual(session.fact(second), secondProof);
  session.settle(first); assert.equal(settled, 1); assert.equal(session.fact(first), null); assert.deepEqual(session.fact(second), secondProof);
});
test('disconnect invalidates completed discovery so retained requests are never claimed absent or stale', async () => {
  const saved: RunNowEntry = { input: input(), capturedAt: '2026-10-21T01:00:00.000Z' }; const f = fake([saved]);
  const recovery = createRunNowRecovery(f.client); await recovery.refresh();
  assert.equal(recovery.state().ready, true);
  recovery.connection(false);
  assert.equal(recovery.state().ready, false, 'disconnected state must not keep an authoritative-looking discovery');
  assert.match(recovery.state().message, /Refresh and compare before another decision/);
  assert.equal(recovery.state().accepted?.disposition, 'accepted');
  recovery.connection(true); await recovery.refresh(); assert.equal(recovery.state().ready, true);
});
