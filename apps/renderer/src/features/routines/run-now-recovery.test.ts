import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createRunNowRecovery, createRunNowRecoverySession, runNowRecoverySession } from './run-now-recovery.js';
import { createRunReceipt, createRunReceiptSession } from './run-receipt.js';
import type { RunNowCustodyClient, RunNowInput, RunNowEntry, RunNowComparison, Occurrence, Routine } from '@wivyn/contracts';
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
    async legacyAck(i) { entries = entries.filter(e => e.input.requestId !== i.requestId); },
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
  const second = createRunNowRecovery(released.client, createRunNowRecoverySession()); await second.refresh(); await second.inspect(saved.input); await second.compare();
  assert.equal(second.state().phase, 'absent', second.state().message); await second.release();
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

test('verified-absent release retires its exact registered operation independently of an accepted fact', async () => {
  const first = input(), second = input();
  const session = createRunNowRecoverySession(); let settled: RunNowInput[] = [];
  session.register(first, () => settled.push(first));
  // No accept() for either request: release must still settle exactly its own tuple.
  session.settle({ ...first, expectedRevision: first.expectedRevision + 1 });
  assert.deepEqual(settled, []);
  session.settle(first); assert.deepEqual(settled, [first]);
  session.settle(second); assert.deepEqual(settled, [first], 'a different tuple cannot settle');
});
test('a redirected inspection releases its own busy state instead of staying disabled', async () => {
  const saved: RunNowEntry = { input: input(), capturedAt: '2026-10-21T01:00:00.000Z' };
  let release!: (v: RunNowEntry) => void; const base = fake([saved]);
  const client: RunNowCustodyClient = { ...base.client, read: () => new Promise(r => { release = r; }) };
  const recovery = createRunNowRecovery(client); await recovery.refresh();
  const pending = recovery.inspect(saved.input); assert.equal(recovery.state().busy, true);
  recovery.invalidate(); release(saved); await pending;
  assert.equal(recovery.state().busy, false, 'the owning read must clear busy after navigation');
});
test('a disposed comparison cannot resurrect an accepted fact settled by a newer acknowledgement', async () => {
  const saved: RunNowEntry = { input: input(), capturedAt: '2026-10-21T01:00:00.000Z' };
  let release!: (v: unknown) => void; let compared = false;
  const base = fake([saved]);
  const client: RunNowCustodyClient = { ...base.client, async reconcile(i) { if (!compared) { compared = true; return new Promise(r => { release = r; }) as never; } return { input: i, disposition: 'accepted', acknowledgement: ack(i) }; } };
  const session = createRunNowRecoverySession(); const recovery = createRunNowRecovery(client, session);
  await recovery.refresh(); await recovery.inspect(saved.input); const pending = recovery.compare();
  // A newer controller of the same exact request settles it while the old read is held.
  const proofAck = ack(saved.input); const newer = { input: saved.input, disposition: 'accepted' as const, acknowledgement: proofAck };
  session.accept(newer); session.settle(saved.input); assert.equal(session.fact(saved.input), null);
  release(newer); await pending;
  assert.equal(session.fact(saved.input), null, 'stale comparison must not resurrect the settled fact');
});
test('a receipt that already holds this request retries and completes cleanup instead of returning early', async () => {
  const { createRunReceipt, createRunReceiptSession } = await import('./run-receipt.js');
  const i = input();
  let captures = 0, acks = 0, cleans = 0, captured: RunNowInput | undefined, savedAck: ReturnType<typeof ack> | undefined;
  const client: RunNowCustodyClient = {
    async capture(value) { captures++; captured ??= value; savedAck ??= ack(captured); return savedAck; },
    async reconcile(value) { return { input: value, disposition: 'accepted', acknowledgement: savedAck! }; },
    async acknowledge() { acks++; if (acks === 1) throw new Error('run_now_uncertain'); cleans++; },
    async summaries() { return []; }, async read() { throw new Error(); }, async retry() { throw new Error(); }, async release() { throw new Error(); }, async legacyAck() {},
  };
  const session = createRunReceiptSession(); const receipt = createRunReceipt({ runNow: async () => savedAck!, runNowRequests: client } as never, session);
  const routine = { routineId: i.routineId, revision: i.expectedRevision, conversationId: i.conversationId, title: 'Saved', content: 'Saved', capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 1000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T00:00:00.000Z' }, status: 'active', confirmedAt: '2026-10-21T00:00:00.000Z', nextAt: null };
  const operation = receipt.operation(routine as never);
  await assert.rejects(operation()); assert.equal(session.state().receipt?.requestId, captured!.requestId);
  // Retrying the same operation must repeat comparison/cleanup, not return early.
  await operation();
  assert.equal(captures, 2); assert.equal(acks, 2); assert.equal(cleans, 1);
  assert.equal(session.state().receipt?.requestId, captured!.requestId, 'the retained acknowledgement is preserved');
});
test('an explicit owner View can establish a different retained receipt while automatic publication cannot', async () => {
  const { createRunReceipt, createRunReceiptSession } = await import('./run-receipt.js');
  const first = input(), second = input();
  let firstAck: ReturnType<typeof ack> | undefined;
  const client = { async capture(value: RunNowInput) { firstAck = ack(value); return firstAck; }, async reconcile(value: RunNowInput) { return { input: value, disposition: 'accepted' as const, acknowledgement: firstAck! }; }, async acknowledge() {}, async summaries() { return []; }, async read() { throw new Error(); }, async retry() { throw new Error(); }, async release() { throw new Error(); }, async legacyAck() {} };
  const session = createRunReceiptSession(); const receipt = createRunReceipt({ runNow: async () => firstAck!, runNowRequests: client } as never, session);
  const routine = (x: RunNowInput) => ({ routineId: x.routineId, revision: x.expectedRevision, conversationId: x.conversationId, title: 'Saved', content: 'Saved', capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 1000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T00:00:00.000Z' }, status: 'active', confirmedAt: '2026-10-21T00:00:00.000Z', nextAt: null });
  await receipt.operation(routine(first) as never)();
  const secondProof = { input: second, disposition: 'accepted' as const, acknowledgement: ack(second) };
  assert.equal(receipt.recover(secondProof), false, 'automatic publication cannot replace a newer destination');
  assert.equal(receipt.recover(secondProof, { replace: true }), true, 'explicit owner View establishes the exact receipt');
  assert.equal(session.state().receipt?.requestId, second.requestId);
});
test('late cleanup failure keeps a newer ready status and its task binding for the same receipt', async () => {
  const { createRunReceipt, createRunReceiptSession } = await import('./run-receipt.js');
  let release!: () => void; let savedAck: ReturnType<typeof ack> | undefined, ready: ReturnType<typeof ack> | undefined;
  const client: RunNowCustodyClient = {
    async capture(value) { savedAck = ack(value); ready = { ...savedAck, status: 'settled', taskId: randomUUID() }; return savedAck; },
    async reconcile(value) { return { input: value, disposition: 'accepted', acknowledgement: savedAck! }; },
    async acknowledge() { await new Promise<void>(r => { release = r; }); throw new Error('run_now_uncertain'); },
    async summaries() { return []; }, async read() { throw new Error(); }, async retry() { throw new Error(); }, async release() { throw new Error(); }, async legacyAck() {},
  };
  const session = createRunReceiptSession();
  const occurrence = async (value: { conversationId: string }) => ({ conversationId: value.conversationId, occurrence: ready! });
  const receipt = createRunReceipt({ runNow: async () => savedAck!, runNowRequests: client, occurrence } as never, session);
  const routine = { routineId: '00000000-0000-4000-8000-000000000010', revision: 2, conversationId: '00000000-0000-4000-8000-000000000011', title: 'Saved', content: 'Saved', capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 1000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T00:00:00.000Z' }, status: 'active', confirmedAt: '2026-10-21T00:00:00.000Z', nextAt: null };
  const pending = receipt.operation(routine as never)();
  while (!release) await new Promise(r => setImmediate(r));
  // A remounted controller publishes a newer authoritative ready status.
  const remount = createRunReceipt({ runNow: async () => savedAck!, runNowRequests: client, occurrence } as never, session);
  await remount.refresh(); assert.equal(session.state().status, 'ready'); assert.ok(remount.binding());
  release(); await assert.rejects(pending);
  assert.equal(session.state().status, 'ready', 'older cleanup cannot downgrade a newer ready status');
  assert.equal(remount.binding()?.taskId, ready!.taskId);
});
test('a superseded capture still settles its own tuple and only publishes for its own presentation', async () => {
  const { createRunReceipt, createRunReceiptSession } = await import('./run-receipt.js');
  let releaseCapture!: (v: ReturnType<typeof ack>) => void; let savedAck: ReturnType<typeof ack> | undefined;
  let reconciles = 0, acks = 0, acked = 0; let acknowledges = 0;
  const client: RunNowCustodyClient = {
    capture(value) { savedAck = ack(value); return new Promise(r => { releaseCapture = r; }); },
    async reconcile(value) { reconciles++; return { input: value, disposition: 'accepted', acknowledgement: savedAck! }; },
    async acknowledge() { acks++; acknowledges++; },
    async summaries() { return []; }, async read() { throw new Error(); }, async retry() { throw new Error(); }, async release() { throw new Error(); }, async legacyAck() {},
  };
  const session = createRunReceiptSession();
  const receipt = createRunReceipt({ runNow: async () => savedAck!, runNowRequests: client } as never, session);
  const routine = { routineId: '00000000-0000-4000-8000-000000000010', revision: 2, conversationId: '00000000-0000-4000-8000-000000000011', title: 'Saved', content: 'Saved', capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 1000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T00:00:00.000Z' }, status: 'active', confirmedAt: '2026-10-21T00:00:00.000Z', nextAt: null };
  const pending = receipt.operation(routine as never)();
  while (!releaseCapture) await new Promise(r => setImmediate(r));
  // A different receipt advances the session while this capture is still pending.
  const other = { input: input(), disposition: 'accepted' as const, acknowledgement: ack(input()) };
  assert.equal(receipt.recover(other, { replace: true }), true);
  const otherRequest = session.state().receipt!.requestId;
  releaseCapture(savedAck!); await pending;
  // Durable settlement for the original tuple still happened...
  assert.equal(reconciles, 1); assert.equal(acks, 1); assert.equal(acked, 0);
  // ...without replacing the newer destination's presentation.
  assert.equal(session.state().receipt?.requestId, otherRequest);
  assert.equal(acknowledges, 1);
});
test('a comparison failure for one receipt never modifies another ready receipt or its binding', async () => {
  const { createRunReceipt, createRunReceiptSession } = await import('./run-receipt.js');
  const a = input(), b = input();
  const stored = new Map<string, ReturnType<typeof ack>>();
  let releaseCompare!: () => void, heldCompare = false;
  const client: RunNowCustodyClient = {
    async capture(value) { const saved = stored.get(value.routineId) ?? ack(value); stored.set(value.routineId, saved); return saved; },
    async reconcile(value) {
      const saved = stored.get(value.routineId)!;
      if (value.routineId === a.routineId && heldCompare) { await new Promise<void>(r => { releaseCompare = r; }); throw new Error('runtime_unavailable'); }
      return { input: value, disposition: 'accepted', acknowledgement: saved };
    },
    async acknowledge() {}, async summaries() { return []; }, async read() { throw new Error(); }, async retry() { throw new Error(); }, async release() { throw new Error(); }, async legacyAck() {},
  };
  const session = createRunReceiptSession();
  const receipt = createRunReceipt({ runNow: async () => ack(a), runNowRequests: client } as never, session);
  const routine = (x: RunNowInput) => ({ routineId: x.routineId, revision: x.expectedRevision, conversationId: x.conversationId, title: 'Saved', content: 'Saved', capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 1000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T00:00:00.000Z' }, status: 'active', confirmedAt: '2026-10-21T00:00:00.000Z', nextAt: null });
  heldCompare = true;
  const held = receipt.operation(routine(a) as never)();
  const observed = held.then(() => 'resolved', () => 'rejected');
  while (!releaseCompare) await new Promise(r => setImmediate(r));
  // Replace with B, then give B a newer ready status and a task binding.
  const bAck = await client.capture(b);
  const ready = { ...bAck, status: 'settled' as const, taskId: randomUUID() };
  const remount = createRunReceipt({ runNow: async () => bAck, runNowRequests: client, occurrence: async (v: { conversationId: string }) => ({ conversationId: v.conversationId, occurrence: ready }) } as never, session);
  assert.equal(remount.recover({ input: b, disposition: 'accepted', acknowledgement: bAck }, { replace: true }), true);
  await remount.refresh(); assert.equal(session.state().status, 'ready');
  releaseCompare(); assert.equal(await observed, 'rejected');
  assert.equal(session.state().receipt?.requestId, b.requestId, 'A cannot replace B');
  assert.equal(session.state().status, 'ready', 'A failure cannot downgrade B status');
  assert.equal(remount.binding()?.taskId, ready.taskId);
});
test('a held summary reply cannot reinstate a tuple released after reopen', async () => {
  const saved: RunNowEntry = { input: input(), capturedAt: '2026-10-21T01:00:00.000Z' };
  let resolveSummaries!: (v: RunNowEntry[]) => void; let first = true;
  const base = fake([saved]);
  const client: RunNowCustodyClient = { ...base.client,
    summaries() { if (first) { first = false; return new Promise(r => { resolveSummaries = r; }); } return base.client.summaries(); } };
  const session = createRunNowRecoverySession();
  const recovery = createRunNowRecovery(client, session);
  const versionBefore = session.version();
  const held = recovery.refresh();
  // Reopen-style controller: no registered operation for this tuple.
  const reopened = createRunNowRecovery(base.client, session);
  await reopened.refresh(); await reopened.inspect(saved.input); await reopened.compare();
  assert.equal(reopened.state().phase, 'absent');
  await reopened.release(); assert.deepEqual(base.entries(), []);
  // Now the older held summary arrives; it must not restore the removed entry.
  resolveSummaries(await base.client.summaries());
  await held;
  assert.ok(session.version() > versionBefore, 'release advances session version');
  assert.deepEqual(recovery.state().entries, []);
});
for (const mode of ['absent', 'accepted'] as const) test(`successful ${mode === 'absent' ? 'release' : 'acknowledgement'} invokes its exact registered settlement callback`, async () => {
  const i = input(); const entry: RunNowEntry = { input: i, capturedAt: '2026-10-21T01:00:00.000Z' };
  const savedAck = ack(i);
  const client: RunNowCustodyClient = {
    async summaries() { return [entry]; }, async read() { return entry; },
    async reconcile(v) { return mode === 'absent' ? { input: v, disposition: 'absent' } : { input: v, disposition: 'accepted', acknowledgement: savedAck }; },
    async acknowledge() {}, async release() {}, async retry() { throw new Error(); }, async capture() { return savedAck; }, async legacyAck() {},
  };
  const session = createRunNowRecoverySession(); let settled = 0; let replacement = 0;
  session.register(i, () => settled++);
  const recovery = createRunNowRecovery(client, session);
  await recovery.refresh(); await recovery.inspect(i); await recovery.compare();
  if (mode === 'absent') await recovery.release(); else await recovery.acknowledge();
  assert.equal(settled, 1, 'the exact registered operation must be settled');
  assert.deepEqual(recovery.state().entries, []);
  // A stale/mismatched tuple or a replacement operation is never settled by this removal.
  session.register(replacement === 0 ? { ...i, requestId: randomUUID() } : i, () => replacement++);
  session.retire(i); assert.equal(replacement, 0);
});
test('a held comparison or read cannot publish detail, proof or acceptance after shared settlement', async () => {
  const i = input(); const entry: RunNowEntry = { input: i, capturedAt: '2026-10-21T01:00:00.000Z' }; const savedAck = ack(i);
  let releaseCompare!: (v: RunNowComparison) => void; let callbacks = 0;
  const client: RunNowCustodyClient = { async summaries() { return [entry]; }, async read() { return entry; },
    reconcile: () => new Promise<RunNowComparison>(r => { releaseCompare = r; }), acknowledge: async () => {}, release: async () => {}, async retry() { throw new Error(); },
    async capture() { return savedAck; }, async legacyAck() {} };
  const session = createRunNowRecoverySession();
  const recovery = createRunNowRecovery(client, session, () => callbacks++);
  await recovery.refresh(); await recovery.inspect(i);
  const pending = recovery.compare();
  while (!releaseCompare) await new Promise(r => setImmediate(r));
  session.retire(i);
  releaseCompare({ input: i, disposition: 'accepted', acknowledgement: savedAck });
  await pending;
  assert.equal(recovery.state().proof, null); assert.equal(callbacks, 0);
  assert.equal(recovery.state().phase, 'idle'); assert.equal(recovery.state().busy, false);
  assert.equal(session.fact(i), null);
  // Held exact-read variant.
  let releaseRead!: (v: RunNowEntry) => void;
  const client2: RunNowCustodyClient = { ...client, read: () => new Promise(r => { releaseRead = r; }) };
  const session2 = createRunNowRecoverySession(); const recovery2 = createRunNowRecovery(client2, session2);
  await recovery2.refresh(); const readPending = recovery2.inspect(i);
  while (!releaseRead) await new Promise(r => setImmediate(r));
  session2.retire(i); releaseRead(entry); await readPending;
  assert.equal(recovery2.state().entry, null); assert.equal(recovery2.state().phase, 'idle');
  assert.equal(recovery2.state().busy, false);
});
test('shared authoritative cleanup invalidates an already displayed detail, proof and actions in every controller', async () => {
  const i = input(); const entry: RunNowEntry = { input: i, capturedAt: '2026-10-21T01:00:00.000Z' }; const savedAck = ack(i);
  let listed = true; let callbacks = 0;
  const client: RunNowCustodyClient = { async summaries() { return listed ? [entry] : []; }, async read() { return entry; },
    async reconcile(v) { return { input: v, disposition: 'accepted', acknowledgement: savedAck }; },
    async acknowledge() {}, async release() {}, async retry() { throw new Error(); }, async capture() { return savedAck; }, async legacyAck() {} };
  const session = createRunNowRecoverySession();
  const shown = createRunNowRecovery(client, session, () => callbacks++);
  await shown.refresh(); await shown.inspect(i); await shown.compare();
  assert.equal(shown.state().phase, 'accepted');
  // Normal cleanup elsewhere (the receipt's own path) removes the tuple.
  session.retire(i); listed = false; await shown.refresh();
  assert.deepEqual(shown.state().entries, []);
  assert.equal(shown.state().entry, null, 'a removed request must not stay displayed');
  assert.equal(shown.state().proof, null, 'accepted proof must not survive removal');
  assert.equal(shown.state().phase, 'idle');
  assert.equal(shown.state().accepted, null);
  // Even without a subsequent discovery read, the shared settlement invalidates it.
  const second = createRunNowRecovery(client, session, () => callbacks++);
  listed = true; await second.refresh(); await second.inspect(i);
  session.retire(i);
  assert.equal(second.state().entry, null); assert.equal(second.state().proof, null);
  assert.equal(second.state().removed, true);
  second.consumeRemoval(); shown.consumeRemoval();
  assert.equal(second.state().removed, false, 'the removal announcement is consumed once');
});
for (const held of ['read', 'comparison'] as const) test(`a held ${held} rejection after authoritative removal resolves to the removal, never a stuck checking phase`, async () => {
  const i = input(); const entry: RunNowEntry = { input: i, capturedAt: '2026-10-21T01:00:00.000Z' }; const savedAck = ack(i);
  let reject!: (e: Error) => void; let callbacks = 0;
  const client: RunNowCustodyClient = { async summaries() { return [entry]; },
    read: held === 'read' ? () => new Promise((_, r) => { reject = r; }) : async () => entry,
    reconcile: held === 'comparison' ? () => new Promise<RunNowComparison>((_, r) => { reject = r; }) : async v => ({ input: v, disposition: 'accepted' as const, acknowledgement: savedAck }),
    async acknowledge() {}, async release() {}, async retry() { throw new Error(); }, async capture() { return savedAck; }, async legacyAck() {} };
  const session = createRunNowRecoverySession(); const recovery = createRunNowRecovery(client, session, () => callbacks++);
  await recovery.refresh();
  let pending: Promise<void>;
  if (held === 'read') pending = recovery.inspect(i);
  else { await recovery.inspect(i); pending = recovery.compare(); }
  pending.catch(() => {});
  while (!reject!) await new Promise(r => setImmediate(r));
  session.retire(i); reject(new Error('runtime_unavailable')); await pending;
  assert.equal(recovery.state().entry, null, 'the removed entry is not still displayed');
  assert.equal(recovery.state().proof, null); assert.equal(recovery.state().phase, 'idle');
  assert.equal(recovery.state().busy, false); assert.equal(callbacks, 0);
});
test('a retry result held past matching cleanup cannot republish accepted proof or invoke the acceptance callback', async () => {
  const i = input(); const entry: RunNowEntry = { input: i, capturedAt: '2026-10-21T01:00:00.000Z' }; const savedAck = ack(i);
  let release!: (v: RunNowComparison) => void; let callbacks = 0;
  const client: RunNowCustodyClient = { async summaries() { return [entry]; }, async read() { return entry; },
    async reconcile(v) { return { input: v, disposition: 'absent' }; }, async acknowledge() {}, async release() {},
    retry: () => new Promise<RunNowComparison>(r => { release = r; }), async capture() { return savedAck; }, async legacyAck() {} };
  const session = createRunNowRecoverySession(); const recovery = createRunNowRecovery(client, session, () => callbacks++);
  await recovery.refresh(); await recovery.inspect(i); await recovery.compare();
  const pending = recovery.retry(); pending.catch(() => {});
  while (!release!) await new Promise(r => setImmediate(r));
  // The tuple is settled by cleanup while the retry reply is in flight.
  session.retire(i);
  release({ input: i, disposition: 'accepted', acknowledgement: savedAck });
  await pending;
  assert.equal(recovery.state().proof, null, 'a settled retry reply must not publish proof');
  assert.equal(recovery.state().phase, 'idle');
  assert.equal(callbacks, 0, 'a settled retry reply must not invoke onAccepted');
  assert.equal(session.fact(i), null);
  // Durable settlement after unmount is preserved: the shared record still blocks resurrection.
  recovery.dispose();
  const after = createRunNowRecovery(client, session, () => callbacks++);
  await after.refresh(); assert.deepEqual(after.state().entries, []); assert.equal(session.fact(i), null);
});
test('the removal announcement is one-shot: later shared-session changes cannot re-announce or replay it', async () => {
  const i = input(); const entry: RunNowEntry = { input: i, capturedAt: '2026-10-21T01:00:00.000Z' }; const savedAck = ack(i);
  const client: RunNowCustodyClient = { async summaries() { return [entry]; }, async read() { return entry; },
    async reconcile(v) { return { input: v, disposition: 'accepted', acknowledgement: savedAck }; },
    async acknowledge() {}, async release() {}, async retry() { throw new Error(); }, async capture() { return savedAck; }, async legacyAck() {} };
  const session = createRunNowRecoverySession(); const recovery = createRunNowRecovery(client, session);
  let announcements = 0;
  recovery.subscribe(() => { if (recovery.state().removed) announcements++; });
  await recovery.refresh(); await recovery.inspect(i); await recovery.compare();
  session.retire(i);
  assert.equal(announcements, 1, 'removal is announced exactly once');
  recovery.consumeRemoval();
  // Unrelated shared-session activity, including touching the same settled tuple again,
  // must not resurrect the announcement.
  const other = input();
  session.accept({ input: other, disposition: 'accepted', acknowledgement: savedAck });
  session.settle(i);
  await recovery.refresh();
  assert.equal(announcements, 1);
  assert.equal(recovery.state().removed, false);
  assert.equal(recovery.state().entry, null);
});
test('recovery removal alone retires a finished unknown parent operation; omitting the callback would leave it retained', async () => {
  const i = input(); const entry: RunNowEntry = { input: i, capturedAt: '2026-10-21T01:00:00.000Z' }; const savedAck = ack(i);
  const client: RunNowCustodyClient = { async summaries() { return [entry]; }, async read() { return entry; },
    async reconcile(v) { return { input: v, disposition: 'accepted', acknowledgement: savedAck }; },
    async acknowledge() {}, async release() {}, async retry() { throw new Error(); }, async capture() { return savedAck; }, async legacyAck() {} };
  const session = createRunNowRecoverySession();
  // Model the parent panel: a receipt write finished with an unknown reply, so its
  // pending operation remains and only a registered settlement can clear it.
  const pending = new Map<string, string>();
  pending.set(i.conversationId, 'run-now');
  session.register(i, () => { if (pending.get(i.conversationId) === 'run-now') pending.delete(i.conversationId); });
  const recovery = createRunNowRecovery(client, session);
  await recovery.refresh(); await recovery.inspect(i); await recovery.compare();
  // The reply already failed: nothing else will complete this operation.
  assert.equal(pending.has(i.conversationId), true, 'the operation is still retained before removal');
  await recovery.acknowledge();
  assert.equal(pending.has(i.conversationId), false, 'recovery removal itself must retire the retained operation');
  assert.equal(session.fact(i), null);
  // A mismatched tuple must never retire a different retained operation.
  const other = input(); session.register(other, () => { pending.delete('other'); });
  pending.set('other', 'run-now');
  session.retire(i);
  assert.equal(pending.get('other'), 'run-now', 'only the exactly matching operation is settled');
});
