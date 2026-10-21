import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import type { Routine, RoutineProposal, RoutineProposalView } from '@wivyn/contracts';
import { createRepairSession, createRoutineRepair } from './repair-controller.js';
const saved: Routine = { routineId: randomUUID(), conversationId: randomUUID(), revision: 1, title: 'Saved', content: 'Saved instructions', capabilities: [{ id: randomUUID(), label: '<Exact pair>' }], budget: { modelRequests: 8, toolCalls: 16, durationMs: 600000 }, schedule: { kind: 'weekly', zone: 'UTC', time: '09:00', weekdays: [1, 4] }, status: 'active', confirmedAt: '2026-10-20T00:00:00.000Z', nextAt: null };
function held<T>() { let resolve!: (v: T) => void, reject!: (e: Error) => void; const promise = new Promise<T>((y, n) => { resolve = y; reject = n; }); return { promise, resolve, reject }; }
function fixture() {
  let current: unknown = { ...saved, revision: 2, status: 'paused' }; let failure = 'conflict';
  let read: ReturnType<typeof held<Routine>> | null = null;
  const inputs: RoutineProposal[] = [], shown: RoutineProposalView[] = [], reads: string[] = [];
  const session = createRepairSession();
  const client = {
    async capabilities() { return [...saved.capabilities, { id: randomUUID(), label: 'Later grant' }]; },
    async routine(input: { routineId: string }) { reads.push(input.routineId); return read ? read.promise : current as Routine; },
    async propose(input: Omit<RoutineProposal, 'digest' | 'expiresAt'>) { if (failure) throw new Error(failure); const p = { ...input, digest: 'a'.repeat(64), expiresAt: '2099-01-01T00:00:00.000Z' }; inputs.push(p); return p; },
    async proposal() { return { state: 'pending' as const, proposal: inputs.at(-1)! }; },
  };
  const repair = createRoutineRepair(client, session, p => shown.push(p)); repair.open(saved);
  async function conflict() { await repair.refresh(); const attempt = repair.review()!; await assert.rejects(attempt.execute(), /conflict/); return attempt; }
  return { repair, client, session, inputs, shown, reads, conflict, setCurrent(v: unknown) { current = v; }, fail(v: string) { failure = v; }, hold() { read = held<Routine>(); return read; } };
}
test('repeated stale reviews and replacement-style reopening require explicit retained-draft adoption', async () => {
  const f = fixture(); f.repair.change({ ...f.session.draft()!.value, title: 'Edited title', content: 'Retained edits', schedule: { kind: 'daily', zone: 'Asia/Tokyo', time: '14:05' } });
  const first = await f.conflict();
  await f.repair.refresh(); const repeated = f.repair.review()!; assert.equal(repeated.input.expectedRevision, 1); await assert.rejects(repeated.execute(), /conflict/);
  f.repair.field('modelRequests', ' 03 '); f.repair.field('toolCalls', ''); f.repair.field('durationMs', '1e3');
  const retained = structuredClone(f.session.draft());
  await f.repair.refresh(); await f.repair.inspectRevision();
  assert.deepEqual(f.session.draft(), retained); assert.equal(f.repair.state().inspection.current?.revision, 2);
  assert.equal(f.repair.state().inspection.current?.content, saved.content);
  assert.equal(f.repair.adoptRevision(), true);
  assert.deepEqual(f.session.draft(), { ...retained, expectedRevision: 2 });
  assert.equal(f.repair.review(), null); // raw invalid text remains correctable
  f.repair.field('toolCalls', '0'); f.repair.field('durationMs', '123457');
  const next = f.repair.review()!; assert.notEqual(next.input.proposalId, first.input.proposalId);
  assert.equal(next.input.expectedRevision, 2); assert.equal(next.input.routineId, saved.routineId);
  assert.equal(next.input.content, 'Retained edits'); assert.deepEqual(next.input.capabilities, saved.capabilities);
  assert.deepEqual(next.input.budget, { modelRequests: 3, toolCalls: 0, durationMs: 123457 });
  f.fail(''); await next.execute(); assert.equal(f.shown.length, 1);
});
for (const value of [{ ...saved }, { ...saved, revision: 0 }, { ...saved, routineId: randomUUID(), revision: 2 }, { ...saved, conversationId: randomUUID(), revision: 2 }, { ...saved, status: 'ended', revision: 2 }, { ...saved, revision: 2, budget: {} }, null]) test(`ineligible exact read preserves draft: ${JSON.stringify(value)}`, async () => {
  const f = fixture(); await f.conflict(); const draft = f.session.draft(); f.setCurrent(value);
  await f.repair.inspectRevision(); assert.equal(f.repair.adoptRevision(), false); assert.equal(f.session.draft(), draft); assert.equal(f.repair.state().inspection.status, 'unavailable');
});
for (const failure of ['runtime_unavailable', 'corrupt_store', 'policy_denied', 'not_found']) test(`${failure} is not definite proposal conflict`, async () => {
  const f = fixture(); await f.repair.refresh(); f.fail(failure); await assert.rejects(f.repair.review()!.execute());
  await f.repair.inspectRevision(); assert.equal(f.reads.length, 0); assert.equal(f.repair.adoptRevision(), false);
});
for (const transition of ['edit', 'field', 'replace', 'cancel', 'navigate', 'disconnect', 'dispose', 'operation', 'execution'] as const) for (const failure of [false, true]) test(`held inspection ${failure ? 'failure' : 'success'} fenced by ${transition}`, async () => {
  const f = fixture(); await f.conflict(); const h = f.hold(); const reading = f.repair.inspectRevision();
  if (transition === 'edit') f.repair.change({ ...f.session.draft()!.value, content: 'Newer text' });
  if (transition === 'field') f.repair.field('toolCalls', ' invalid ');
  if (transition === 'replace') f.repair.open({ ...saved, routineId: randomUUID() });
  if (transition === 'cancel') f.repair.cancelInspection();
  if (transition === 'navigate') f.repair.invalidatePresentation();
  if (transition === 'disconnect') { f.repair.connection(false); f.repair.connection(true); }
  if (transition === 'dispose') f.repair.dispose();
  if (transition === 'operation') f.session.retain(async () => {});
  if (transition === 'execution') f.session.beginExecution(async () => {});
  const latest = f.session.draft();
  if (failure) h.reject(new Error('private failure')); else h.resolve({ ...saved, revision: 2 }); await reading;
  assert.equal(f.repair.adoptRevision(), false); assert.equal(f.session.draft(), latest); assert.equal(f.repair.state().inspection.current, null);
});
test('cancel/remount/reconnect do not adopt; another conflict needs another exact inspection and action', async () => {
  const f = fixture(); await f.conflict(); await f.repair.inspectRevision(); f.repair.cancelInspection(); assert.equal(f.session.draft()!.expectedRevision, 1);
  await f.repair.inspectRevision(); f.repair.dispose(); const r = createRoutineRepair(f.client, f.session, () => {});
  assert.equal(r.adoptRevision(), false); r.connection(false); r.connection(true); assert.equal(f.reads.length, 2);
  await r.inspectRevision(); assert.equal(r.adoptRevision(), true); await r.refresh();
  await assert.rejects(r.review()!.execute(), /conflict/); f.setCurrent({ ...saved, revision: 3 });
  assert.equal(r.adoptRevision(), false); await r.inspectRevision(); assert.equal(r.adoptRevision(), true); assert.equal(f.session.draft()!.expectedRevision, 3);
});
test('only captured rejected editor qualifies; late proposal conflict cannot mark edited or replaced drafts', async () => {
  for (const replace of [false, true]) {
    const f = fixture(); await f.repair.refresh(); const h = held<RoutineProposal>(); f.client.propose = () => h.promise;
    const writing = f.repair.review()!.execute();
    if (replace) f.repair.open({ ...saved, routineId: randomUUID() }); else f.repair.field('toolCalls', '');
    h.reject(new Error('conflict')); await assert.rejects(writing); await f.repair.inspectRevision(); assert.equal(f.reads.length, 0);
  }
});
test('expected revision zero and read failures cannot establish adoption', async () => {
  const f = fixture(); const { revision: _revision, status: _status, confirmedAt: _confirmed, nextAt: _next, ...definition } = saved; f.repair.open({ ...definition, proposalId: randomUUID(), expectedRevision: 0, digest: 'a'.repeat(64), expiresAt: '2099-01-01T00:00:00.000Z' });
  await f.repair.refresh(); await assert.rejects(f.repair.review()!.execute()); await f.repair.inspectRevision(); assert.equal(f.reads.length, 0);
  f.repair.open(saved); await f.conflict(); const h = f.hold(); const reading = f.repair.inspectRevision(); h.reject(new Error('not_found')); await reading;
  assert.equal(f.repair.adoptRevision(), false); assert.equal(f.session.draft()!.expectedRevision, 1);
});

test('adoption preserves ordered obsolete exact pairs and raw invalid schedule/title/content; capability validation still owns fresh review', async () => {
  const f = fixture(); await f.conflict();
  const obsolete = { id: randomUUID(), label: '<Old exact label>' };
  f.repair.change({ ...f.session.draft()!.value, title: '', content: '  unsent unnormalized content  ', schedule: { kind: 'weekly', zone: 'Invalid zone', time: 'bad', weekdays: [6, 2] }, capabilities: [obsolete, ...saved.capabilities] });
  f.repair.field('modelRequests', ''); f.repair.field('toolCalls', ' 00 '); f.repair.field('durationMs', 'NaN');
  const draft = structuredClone(f.session.draft()); await f.repair.inspectRevision(); await f.repair.refresh();
  assert.equal(f.repair.adoptRevision(), true); assert.deepEqual(f.session.draft(), { ...draft, expectedRevision: 2 }); assert.equal(f.repair.review(), null);
  f.repair.change({ ...f.session.draft()!.value, title: 'Corrected', content: 'Corrected', schedule: saved.schedule }); f.repair.field('modelRequests', '3'); f.repair.field('durationMs', '123457');
  assert.equal(f.repair.review(), null, 'unavailable selected pair still blocks review'); f.repair.toggle(obsolete, false);
  assert.deepEqual(f.repair.review()!.input.capabilities, saved.capabilities);
});
test('unresolved original operation and execution block inspection/adoption without losing eligibility or changing its frozen payload', async () => {
  const f = fixture(); await f.conflict(); await f.repair.inspectRevision(); const attempt = f.repair.review()!, input = structuredClone(attempt.input);
  assert.equal(f.session.retain(attempt.execute), true); const token = f.session.beginExecution(attempt.execute)!;
  assert.equal(f.repair.adoptRevision(), false); await f.repair.inspectRevision(); assert.equal(f.reads.length, 1); assert.equal(f.repair.review(), null);
  f.session.finishExecution(token); assert.equal(f.repair.adoptRevision(), false); f.session.release(attempt.execute);
  assert.equal(f.repair.adoptRevision(), false, 'lock retired the old candidate'); await f.repair.inspectRevision(); assert.equal(f.repair.adoptRevision(), true);
  assert.deepEqual(attempt.input, input); assert.equal(attempt.input.expectedRevision, 1);
});
test('lookup conflict after successful persistence remains unknown and cannot qualify as proposal rejection', async () => {
  const f = fixture(); await f.repair.refresh(); f.fail(''); f.client.proposal = async () => { throw new Error('conflict'); };
  await assert.rejects(f.repair.review()!.execute(), /runtime_unavailable/); await f.repair.inspectRevision(); assert.equal(f.reads.length, 0); assert.equal(f.repair.state().conflict, null);
});

test('parent retained lifecycle-operation custody blocks direct inspection, adoption and fresh review', async () => {
  const f = fixture(); await f.conflict(); f.repair.dispose(); let blocked = true;
  const r = createRoutineRepair(f.client, f.session, () => {}, { blocked: () => blocked });
  await r.refresh(); await r.inspectRevision(); assert.equal(f.reads.length, 0); assert.equal(r.review(), null); assert.equal(r.adoptRevision(), false);
  blocked = false; await r.inspectRevision(); assert.equal(f.reads.length, 1); blocked = true; assert.equal(r.canAdoptRevision(), false); assert.equal(r.adoptRevision(), false); assert.equal(f.session.draft()!.expectedRevision, 1);
});
