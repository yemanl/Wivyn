import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RoutineProposalView } from '@wivyn/contracts';
import { createExpiredReview } from './expired-review.js';
import { createRepairSession, createRoutineRepair } from './repair-controller.js';
import { RoutineCenter } from './RoutineCenter.js';
const original: RoutineProposalView = { state: 'expired', proposal: { proposalId: randomUUID(), routineId: randomUUID(), conversationId: randomUUID(), expectedRevision: 0, title: 'Expired first plan', content: '<saved instructions>', capabilities: [], budget: { modelRequests: 2, toolCalls: 0, durationMs: 120000 }, schedule: { kind: 'once', zone: 'UTC', at: '2020-01-01T00:00:00.000Z' }, digest: 'a'.repeat(64), expiresAt: '2020-01-01T00:15:00.000Z' } };
function deferred<T>() { let resolve!: (v: T) => void, reject!: (e: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function fixture() {
  const session = createRepairSession(); const sent: unknown[] = [];
  const client = { async capabilities() { return []; }, async propose(input: object) { sent.push(input); throw new Error('runtime_unavailable'); }, async proposal() { return structuredClone(original); }, async routine(): Promise<never> { throw new Error('not_found'); } };
  const repair = createRoutineRepair(client, session, () => {});
  const recovery = createExpiredReview(client, repair, session);
  return { session, repair, recovery, client, sent };
}
test('expired first-time preview offers an explicit fresh-review action without enabling old confirmation', () => {
  const html = renderToStaticMarkup(React.createElement(RoutineCenter, { routines: [], proposals: [original], occurrences: [], busy: false, now: '2026-01-01T00:00:00.000Z', onConfirm() { assert.fail(); }, onControl() {}, onEdit() {}, onReload() {}, onPrepareExpired() {} }));
  assert.match(html, /Prepare a fresh review/); assert.match(html, /expired.*does not activate/s);
  assert.match(html, /disabled="">Confirm this exact plan/); assert.match(html, /&lt;saved instructions&gt;/);
});
test('fresh exact reads copy only definition and original zero-revision binding; edits/cancel do not send and original stays immutable', async () => {
  const f = fixture(); const before = structuredClone(original); const reads: unknown[] = [];
  f.client.proposal = async (...args: unknown[]) => { reads.push(args); return structuredClone(original); };
  f.client.routine = async (...args: unknown[]) => { reads.push(args); throw new Error('not_found'); };
  assert.equal(await f.recovery.prepare(original), true);
  assert.deepEqual(reads, [[{ proposalId: original.proposal.proposalId }], [{ routineId: original.proposal.routineId }]]);
  const draft = f.repair.state().draft!; assert.equal(draft.expectedRevision, 0); assert.equal(draft.routineId, original.proposal.routineId);
  assert.equal('digest' in draft.value, false); assert.deepEqual(draft.value.schedule, original.proposal.schedule);
  f.repair.change({ ...draft.value, content: 'Corrected', schedule: { kind: 'once', zone: 'Asia/Shanghai', at: '2099-01-01T00:00:00.000Z' } });
  await f.repair.refresh(); const review = f.repair.review()!;
  assert.notEqual(review.input.proposalId, original.proposal.proposalId); assert.equal(review.input.conversationId, original.proposal.conversationId); assert.equal(review.input.expectedRevision, 0);
  f.session.retain(review.execute); await assert.rejects(review.execute(), /runtime_unavailable/);
  assert.equal(f.session.operation(), review.execute); assert.deepEqual(f.sent, [review.input]); assert.equal(Object.isFrozen(review.input), true);
  await assert.rejects(review.execute()); assert.equal(f.sent[0], f.sent[1]); assert.deepEqual(original, before);
});
for (const bad of ['pending', 'confirmed', 'superseded', 'revision', 'proposal', 'routine', 'source', 'content', 'unavailable', 'null', 'exists'] as const) test(`eligibility refuses ${bad} without replacing an editor or sending`, async () => {
  const f = fixture(); const value = structuredClone(original);
  if (['pending', 'confirmed', 'superseded'].includes(bad)) value.state = bad as RoutineProposalView['state'];
  if (bad === 'revision') value.proposal.expectedRevision = 1;
  if (bad === 'proposal') value.proposal.proposalId = randomUUID();
  if (bad === 'routine') value.proposal.routineId = randomUUID();
  if (bad === 'source') value.proposal.conversationId = randomUUID();
  if (bad === 'content') value.proposal.content = 'Substituted';
  f.client.proposal = async () => value;
  if (bad === 'unavailable') f.client.routine = async () => { throw new Error('runtime_unavailable'); };
  if (bad === 'null') f.client.routine = async () => null as never;
  if (bad === 'exists') f.client.routine = async () => ({ routineId: original.proposal.routineId }) as never;
  assert.equal(await f.recovery.prepare(original), false); assert.equal(f.session.draft(), null); assert.equal(f.sent.length, 0); assert.equal(f.recovery.state().status, 'unavailable');
});
for (const phase of ['proposal', 'routine'] as const) for (const change of ['navigate', 'editor', 'disconnect', 'dispose'] as const) for (const fail of [false, true]) test(`${phase} ${fail ? 'rejection' : 'success'} fenced after ${change}`, async () => {
  const f = fixture(); const held = deferred<never>();
  if (phase === 'proposal') f.client.proposal = () => held.promise; else f.client.routine = () => held.promise;
  const pending = f.recovery.prepare(original); await new Promise<void>(resolve => setImmediate(resolve));
  if (change === 'navigate') f.recovery.invalidate();
  if (change === 'editor') f.repair.open({ ...original.proposal, title: 'New owner edit' });
  if (change === 'disconnect') f.recovery.connection(false);
  if (change === 'dispose') f.recovery.dispose();
  const before = f.session.draft();
  if (fail || phase === 'routine') held.reject(new Error(phase === 'routine' && !fail ? 'not_found' : 'runtime_unavailable')); else held.resolve(original as never);
  assert.equal(await pending, false); assert.equal(f.session.draft(), before); assert.equal(f.sent.length, 0);
});
test('failed reads are explicitly retryable; cancellation and replacement discovery do not create work', async () => {
  const f = fixture(); f.client.routine = async () => { throw new Error('runtime_unavailable'); };
  assert.equal(await f.recovery.prepare(original), false); assert.match(f.recovery.state().message, /Retry.*original/i);
  f.client.routine = async () => { throw new Error('not_found'); }; assert.equal(await f.recovery.prepare(original), true);
  f.repair.cancel(); assert.equal(f.session.draft(), null); assert.equal(f.sent.length, 0); assert.deepEqual((await f.client.proposal()).proposal, original.proposal);
});

test('accepted navigation retires late replacement presentation while its exact retained operation settles', async () => {
  const f = fixture(); const shown: RoutineProposalView[] = [];
  const write = deferred<Awaited<ReturnType<typeof f.client.propose>>>();
  f.client.propose = () => write.promise;
  const repair = createRoutineRepair(f.client, f.session, value => shown.push(value));
  repair.open(original.proposal); await repair.refresh(); const review = repair.review()!;
  const pending = review.execute(); repair.invalidatePresentation();
  const preview = { ...review.input, digest: 'b'.repeat(64), expiresAt: '2099-01-01T00:00:00.000Z' };
  f.client.proposal = async () => ({ state: 'pending', proposal: preview });
  write.resolve(preview as never); await pending;
  assert.deepEqual(shown, []); assert.equal(f.session.draft(), null);
});

for (const failure of ['not_found', 'runtime_unavailable', 'corrupt_store']) test(`exact proposal ${failure} cannot infer absence or install a draft`, async () => {
  const f = fixture(); let routineReads = 0;
  f.client.proposal = async () => { throw new Error(failure); }; f.client.routine = async () => { routineReads++; throw new Error('not_found'); };
  assert.equal(await f.recovery.prepare(original), false); assert.equal(routineReads, 0); assert.equal(f.session.draft(), null); assert.equal(f.recovery.state().status, 'unavailable');
});
test('retained mutation prevents fresh eligibility and newer eligibility supersedes an earlier rejection', async () => {
  const f = fixture(); let reads = 0; const held = deferred<RoutineProposalView>();
  f.client.proposal = () => { reads++; return reads === 1 ? held.promise : Promise.resolve(structuredClone(original)); };
  const retained = async () => {}; f.session.retain(retained);
  assert.equal(await f.recovery.prepare(original), false); assert.equal(reads, 0); f.session.release(retained);
  const older = f.recovery.prepare(original); assert.equal(await f.recovery.prepare(original), true);
  const draft = f.session.draft(); held.reject(new Error('runtime_unavailable')); assert.equal(await older, false);
  assert.equal(f.session.draft(), draft); assert.equal(f.recovery.state().status, 'idle'); assert.deepEqual(f.sent, []);
});
