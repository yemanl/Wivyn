import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProactiveClient, Routine, RoutineProposalView } from '@wivyn/contracts';
import { createRepairSession, createRoutineRepair, unavailableSelections } from './repair-controller.js';
import { RoutineCapabilities } from './RoutineCapabilities.js';
import { RoutineEditor } from './RoutineEditor.js';
const a = { id: randomUUID(), label: '<Saved label>' }, b = { id: randomUUID(), label: '<Saved label>' };
const r: Routine = { routineId: randomUUID(), conversationId: randomUUID(), revision: 3, title: 'Saved plan', content: 'Exact instructions', capabilities: [a, b], budget: { modelRequests: 3, toolCalls: 1, durationMs: 123457 }, schedule: { kind: 'weekly', zone: 'UTC', time: '09:00', weekdays: [1, 4] }, status: 'paused', confirmedAt: '2026-10-20T00:00:00.000Z', nextAt: null };
function deferred<T>() { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function fixture() {
  const reads: ReturnType<typeof deferred<typeof r.capabilities>>[] = [];
  const sends: Parameters<ProactiveClient['propose']>[0][] = [];
  const proposals: ReturnType<typeof deferred<Awaited<ReturnType<ProactiveClient['propose']>>>>[] = [];
  const shown: RoutineProposalView[] = [];
  const session = createRepairSession();
  const client = { capabilities() { const read = deferred<typeof r.capabilities>(); reads.push(read); return read.promise; },
    propose(input: Parameters<ProactiveClient['propose']>[0]) { sends.push(input); const write = deferred<Awaited<ReturnType<ProactiveClient['propose']>>>(); proposals.push(write); return write.promise; },
    async proposal({ proposalId }: { proposalId: string }): Promise<RoutineProposalView> { const input = sends.find(s => s.proposalId === proposalId)!; return { state: 'pending', proposal: { ...input, digest: 'a'.repeat(64), expiresAt: '2099-10-20T00:15:00.000Z' } }; },
  };
  const repair = createRoutineRepair(client, session, v => shown.push(v)); repair.open(r);
  const ready = async (choices = [a, b]) => { const read = repair.refresh(); reads.at(-1)!.resolve(choices); await read; };
  const settle = () => { const input = sends.at(-1)!; proposals.at(-1)!.resolve({ ...input, digest: 'a'.repeat(64), expiresAt: '2099-10-20T00:15:00.000Z' }); };
  return { repair, ready, reads, sends, proposals, shown, session, client, settle };
}
const allowanceProps = { fields: { modelRequests: String(r.budget.modelRequests), toolCalls: String(r.budget.toolCalls), durationMs: String(r.budget.durationMs) }, onField() {} };
test('saved unavailable pairs are removable, including all, and changed-label UUID never checks a current choice', async () => {
  const f = fixture(); await f.ready([{ ...a, label: 'Replacement label' }, b]);
  assert.deepEqual(f.repair.state().draft!.value.capabilities, r.capabilities);
  assert.deepEqual(unavailableSelections(f.repair.state()), [a]); assert.equal(f.repair.canReview(), false);
  const html = renderToStaticMarkup(createElement(RoutineCapabilities, { controller: f.repair, state: f.repair.state(), disabled: false }));
  assert.match(html, /Unavailable saved selection: &lt;Saved label&gt;/); assert.ok(html.includes(a.id));
  assert.match(html, /type="checkbox" disabled=""\/>Replacement label/);
  f.repair.toggle({ ...a, label: 'Replacement label' }, true); assert.deepEqual(f.repair.state().draft!.value.capabilities, [a, b]);
  f.repair.toggle(a, false); assert.equal(f.repair.canReview(), true); assert.deepEqual(f.repair.state().draft!.value.capabilities, [b]);
  f.repair.toggle(b, false); assert.equal(f.repair.canReview(), true); assert.deepEqual(f.repair.review()!.input.capabilities, []);
});
test('duplicate labels retain UUIDs; later grants/replacements stay unchecked; removal never substitutes a label', async () => {
  const f = fixture(); await f.ready(); f.repair.toggle(a, false);
  const replacement = { ...a, id: randomUUID() }; await f.ready([replacement, b]);
  assert.deepEqual(f.repair.state().draft!.value.capabilities, [b]);
  f.repair.toggle(replacement, true); assert.deepEqual(f.repair.state().draft!.value.capabilities, [b, replacement]);
  await f.ready([b]); assert.deepEqual(unavailableSelections(f.repair.state()), [replacement]);
  await f.ready([replacement, b]); assert.deepEqual(unavailableSelections(f.repair.state()), []);
});
test('empty success permits empty review; failure retains choices/draft as stale and blocks review', async () => {
  const f = fixture(); await f.ready(); const value = f.repair.state().draft!.value;
  const read = f.repair.refresh(); assert.equal(f.repair.state().status, 'loading'); assert.equal(f.repair.review(), null);
  f.reads.at(-1)!.reject(new Error('private diagnostic')); await read;
  assert.equal(f.repair.state().status, 'unavailable'); assert.deepEqual(f.repair.state().choices, [a, b]); assert.deepEqual(f.repair.state().draft!.value, value); assert.equal(f.repair.review(), null);
  await f.ready([]); assert.equal(f.repair.review(), null); f.repair.toggle(a, false); f.repair.toggle(b, false);
  assert.deepEqual(f.repair.review()!.input.capabilities, []);
  await f.ready([a, b]); assert.deepEqual(f.repair.state().draft!.value.capabilities, []);
});
for (const oldFailure of [true, false]) test(`reordered discovery ${oldFailure ? 'failure' : 'success'} cannot overwrite latest choices or edits during refresh`, async () => {
  const f = fixture(); const first = f.repair.refresh(), second = f.repair.refresh();
  f.repair.toggle(a, false); f.reads[1]!.resolve([a]); await second;
  if (oldFailure) f.reads[0]!.reject(new Error('old')); else f.reads[0]!.resolve([b]); await first;
  assert.equal(f.repair.state().status, 'ready'); assert.deepEqual(f.repair.state().choices, [a]); assert.deepEqual(f.repair.state().draft!.value.capabilities, [b]);
});
for (const transition of ['replace', 'disconnect', 'dispose', 'cancel'] as const) test(`${transition} fences delayed discovery and both proposal outcomes; original operation remains immutable`, async () => {
  const f = fixture(); await f.ready(); const captured = f.repair.review()!; const before = structuredClone(captured.input);
  assert.ok(Object.isFrozen(captured.input)); assert.ok(Object.isFrozen(captured.input.capabilities));
  const write = captured.execute(); const read = f.repair.refresh();
  if (transition === 'replace') f.repair.open({ ...r, routineId: randomUUID(), conversationId: randomUUID(), revision: 9, title: 'Replacement draft' });
  if (transition === 'disconnect') f.repair.connection(false);
  if (transition === 'dispose') f.repair.dispose();
  if (transition === 'cancel') f.repair.cancel();
  f.reads.at(-1)!.resolve([]); await read; f.proposals[0]!.reject(new Error('runtime_unavailable')); await assert.rejects(write, /runtime_unavailable/);
  assert.deepEqual(captured.input, before); const replacement = f.session.draft();
  const retry = captured.execute(); assert.equal(f.sends[0], f.sends[1]); f.settle(); await retry;
  assert.equal(f.shown.length, 0);
  assert.equal(f.session.draft(), transition === 'replace' ? replacement : null);
});
test('frozen original payload and same UUID retry survive remount, without automatic resend; settlement reaches the exact retained draft', async () => {
  const f = fixture(); await f.ready(); const review = f.repair.review()!; const write = review.execute();
  f.repair.dispose(); const newView: RoutineProposalView[] = []; const remount = createRoutineRepair(f.client, f.session, v => newView.push(v));
  assert.equal(f.sends.length, 1); f.proposals[0]!.reject(new Error('runtime_unavailable')); await assert.rejects(write);
  remount.connection(false); remount.connection(true); assert.equal(f.sends.length, 1);
  const retry = review.execute(); f.settle(); await retry;
  assert.equal(remount.state().draft, null); assert.equal(newView.length, 1); assert.deepEqual(f.sends[1], f.sends[0]);
});
test('definite refusal preserves editable draft; correction creates fresh review identity with same routine/origin/revision and frozen allowance', async () => {
  const f = fixture(); await f.ready(); const review = f.repair.review()!; const write = review.execute();
  f.proposals[0]!.reject(new Error('policy_denied')); await assert.rejects(write, /policy_denied/);
  assert.ok(f.session.draft()); f.repair.toggle(a, false);
  const next = f.repair.review()!; assert.notEqual(next.input.proposalId, review.input.proposalId);
  assert.equal(next.input.routineId, r.routineId); assert.equal(next.input.conversationId, r.conversationId); assert.equal(next.input.expectedRevision, r.revision);
  assert.deepEqual(next.input.budget, r.budget); assert.deepEqual(next.input.capabilities, [b]);
  const execute = next.execute(); f.settle(); await execute; assert.equal(f.shown.length, 1); assert.equal(f.session.draft(), null);
});
test('failed preview lookup keeps immutable operation even after persistence; malformed/duplicate discovery fails closed', async () => {
  const f = fixture(); await f.ready(); f.client.proposal = async () => { throw new Error('not_found'); };
  const review = f.repair.review()!; const write = review.execute(); f.settle(); await assert.rejects(write, /runtime_unavailable/); assert.ok(f.session.draft());
  await f.ready([a, a]); assert.equal(f.repair.state().status, 'unavailable'); assert.equal(f.repair.review(), null);
});
test('discovery guard applies to direct form submission and activation semantics are explicit', () => {
  let count = 0; let tree!: ReturnType<typeof RoutineEditor>;
  function Capture() { tree = RoutineEditor({ ...allowanceProps, value: r, busy: false, canReview: false, onChange() {}, onPropose() { count++; } }); return tree; }
  renderToStaticMarkup(createElement(Capture));
  tree.props.onSubmit({ preventDefault() {} }); assert.equal(count, 0);
  const html = renderToStaticMarkup(createElement(RoutineEditor, { ...allowanceProps, value: r, busy: false, canReview: false, onChange() {}, onPropose() {} }));
  assert.match(html, /aria-disabled="true">Review modified plan/); assert.match(html, /including a previously paused plan/);
});

test('explicit original retry presents its exact preview in a remounted view retaining the same draft', async () => {
  const f = fixture(); await f.ready(); const review = f.repair.review()!;
  const first = review.execute(); f.proposals[0]!.reject(new Error('runtime_unavailable')); await assert.rejects(first);
  f.repair.dispose(); const presented: RoutineProposalView[] = [];
  const remount = createRoutineRepair(f.client, f.session, v => presented.push(v));
  assert.equal(f.sends.length, 1); const retry = review.execute(); f.settle(); await retry;
  assert.equal(remount.state().draft, null); assert.equal(presented[0]!.proposal.proposalId, review.input.proposalId);
});

test('mismatched proposal or immutable lookup cannot substitute another preview or settle the draft', async () => {
  for (const lookupMismatch of [false, true]) {
    const f = fixture(); await f.ready();
    if (lookupMismatch) { const lookup = f.client.proposal; f.client.proposal = async input => { const view = await lookup(input); return { ...view, proposal: { ...view.proposal, digest: 'b'.repeat(64) } }; }; }
    const review = f.repair.review()!; const write = review.execute();
    const input = f.sends[0]!;
    f.proposals[0]!.resolve({ ...input, ...(lookupMismatch ? {} : { proposalId: randomUUID() }), digest: 'a'.repeat(64), expiresAt: '2099-10-20T00:15:00.000Z' });
    await assert.rejects(write, /runtime_unavailable/); assert.ok(f.session.draft()); assert.deepEqual(f.shown, []);
  }
});

test('disconnect/reconnect fences an older successful reply but a fresh explicit review can present after current discovery', async () => {
  const f = fixture(); await f.ready(); const old = f.repair.review()!; const write = old.execute();
  f.repair.connection(false); f.repair.connection(true); f.settle(); await write;
  assert.equal(f.shown.length, 0); assert.equal(f.session.draft(), null);
  f.repair.open(r); f.repair.connection(false); f.repair.connection(true); await f.ready();
  const fresh = f.repair.review()!; const next = fresh.execute(); f.settle(); await next;
  assert.equal(f.shown.length, 1); assert.equal(f.shown[0]!.proposal.proposalId, fresh.input.proposalId);
});

test('retained mutation owns its original closure independently of mounted subscriptions and forbids replacement until exact release', async () => {
  const f = fixture(); await f.ready(); const review = f.repair.review()!;
  assert.equal(f.session.retain(review.execute), true); assert.equal(f.repair.canReview(), false);
  f.repair.dispose(); const remount = createRoutineRepair(f.client, f.session, () => {});
  let updates = 0; remount.subscribe(() => updates++);
  const replacement = async () => {}; assert.equal(f.session.retain(replacement), false);
  f.session.release(replacement); assert.equal(f.session.operation(), review.execute);
  const retry = f.session.operation()!(); f.settle(); await retry;
  f.session.release(review.execute); assert.equal(f.session.operation(), null); assert.equal(remount.state().draft, null); assert.ok(updates >= 2);
});

test('mounted current-choice controls permit deliberate narrowing during loading and stale discovery, while additions and review wait', async () => {
  const f = fixture(); await f.ready();
  const read = f.repair.refresh();
  let html = renderToStaticMarkup(createElement(RoutineCapabilities, { controller: f.repair, state: f.repair.state(), disabled: false }));
  assert.equal((html.match(/type="checkbox" checked=""/g) ?? []).length, 2);
  f.repair.toggle(a, false);
  html = renderToStaticMarkup(createElement(RoutineCapabilities, { controller: f.repair, state: f.repair.state(), disabled: false }));
  assert.match(html, /type="checkbox" disabled=""/); assert.equal(f.repair.review(), null);
  f.reads.at(-1)!.reject(new Error('runtime_unavailable')); await read;
  f.repair.toggle(b, false); await f.ready([a, b, { id: randomUUID(), label: 'Later grant' }]);
  assert.deepEqual(f.repair.review()!.input.capabilities, []);
});

for (const status of ['loading', 'unavailable'] as const) test(`deselection in ${status} discovery keeps additions and review refused until current success`, async () => {
  const f = fixture(); await f.ready(); const reading = f.repair.refresh();
  if (status === 'unavailable') { f.reads.at(-1)!.reject(new Error('runtime_unavailable')); await reading; }
  assert.equal(f.repair.state().status, status);
  f.repair.toggle(a, false); f.repair.toggle(a, true);
  assert.deepEqual(f.repair.state().draft!.value.capabilities, [b]); assert.equal(f.repair.review(), null);
  if (status === 'loading') { f.reads.at(-1)!.resolve([a, b]); await reading; }
  else await f.ready();
  assert.deepEqual(f.repair.state().draft!.value.capabilities, [b]); assert.equal(f.repair.canReview(), true);
});
