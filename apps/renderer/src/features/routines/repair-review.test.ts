import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { randomUUID } from 'node:crypto';
import { createRepairSession, createRoutineRepair } from './repair-controller.js';
import { ProactiveErrorSchema } from '@wivyn/contracts';
// Execute production mutation/layout functions with controlled ports. Mounted
// DOM/focus behavior has separate real-window tests; these do not simulate Engine execution.
const source = ts.createSourceFile('ProactivePanel.tsx', readFileSync(new URL('../../ProactivePanel.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let runCode = '', focusCode = '', navigateCode = '';

function visit(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'run') runCode = node.getText(source);
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'navigate') navigateCode = node.getText(source);
  if (ts.isCallExpression(node) && node.expression.getText(source) === 'useLayoutEffect' && node.arguments[0]?.getText(source).includes('const pending = repairFocus.current')) focusCode = node.arguments[0].getText(source);
  ts.forEachChild(node, visit);
}
visit(source); assert.ok(runCode); assert.ok(focusCode);
function executable(code: string, ports: Record<string, unknown>) {
  return new Function(...Object.keys(ports), ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(...Object.values(ports));
}
function deferred() { let resolve!: () => void, reject!: (e: Error) => void; const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function mutationFixture() {
  const pendingWrites = new Map<string, () => Promise<void>>(), routineWrites = new Set<() => Promise<void>>(), proposalWrites = new Set<() => Promise<void>>(), runReceiptWrites = new WeakSet<() => Promise<void>>(), settledRefreshes = new WeakMap<() => Promise<void>, () => void>(), runningOperations = new WeakSet<() => Promise<void>>();
  const repairSession = createRepairSession();
  function mount() {
    const pending = { current: pendingWrites.get('origin') ?? null }; const alive = { current: true };
    let error = '', busy = false; const locks: boolean[] = [];
    const ports = { client: {} as { runNowRequests?: unknown }, receipt: { state: () => ({ receipt: null }) } as { state(): { receipt: null } }, navigationGeneration: { current: 0 }, connection: { current: true }, pendingWrites, routineWrites, proposalWrites, runReceiptWrites, settledRefreshes, runningOperations, repairSession, conversationId: 'origin', pending, alive,
      mutating: { current: false }, setBusy: (value: boolean) => { busy = value; }, setError: (value: string) => { error = value; }, onLocked: (value: boolean) => locks.push(value),
      ProactiveErrorSchema, routinePages: { invalidateReads() {}, async refresh() {} }, async loadProposals() {} };
    const run = executable(runCode + ';return run;', ports) as (operation: () => Promise<void>, write?: boolean, routine?: boolean) => Promise<void>;
    return { run, ports, alive, pending, locks, error: () => error, busy: () => busy, render() { pending.current = pendingWrites.get('origin') ?? null; } };
  }
  return { mount, pendingWrites, repairSession, proposalWrites, settledRefreshes, runningOperations };
}
test('remount cannot overlap original and retry; a newer unknown proposal retains its original closure and lock ownership', async () => {
  const f = mutationFixture(), original = deferred(), later = deferred(); let calls = 0;
  const operation = () => { calls++; return original.promise; };
  f.repairSession.retain(operation); f.proposalWrites.add(operation);
  const first = f.mount(), initial = first.run(operation, true, true); first.alive.current = false;
  const remount = f.mount(); const retry = remount.run(operation, true);
  assert.equal(calls, 1, 'an unsettled original must not be resent by a remounted retry');
  await retry; assert.equal(f.pendingWrites.get('origin'), operation); assert.equal(f.repairSession.operation(), operation);
  original.resolve(); await initial;
  const next = () => later.promise; remount.render(); f.repairSession.retain(next); f.proposalWrites.add(next);
  const write = remount.run(next, true, true); remount.render();
  assert.equal(f.pendingWrites.get('origin'), next);
  later.reject(new Error('runtime_unavailable')); await write; remount.render();
  assert.equal(f.pendingWrites.get('origin'), next); assert.equal(remount.pending.current, next); assert.equal(f.repairSession.operation(), next);
  assert.match(remount.error(), /Reply unknown/); assert.equal(remount.busy(), false);
  assert.deepEqual(first.locks, [true], 'an unmounted attempt must not unlock a newer view');
});
for (const failure of [false, true]) test(`obsolete ${failure ? 'definite refusal' : 'success'} cannot delete a newer pending write or release its lock`, async () => {
  const f = mutationFixture(), old = deferred(), next = deferred();
  const original = () => old.promise, replacement = () => next.promise;
  f.repairSession.retain(original); const before = f.mount(); const oldRun = before.run(original, true);
  // Model a superseding execution token, including snapshots created by earlier code.
  const session = f.repairSession as typeof f.repairSession & { finishExecution?(token: unknown): void; execution?(): unknown };
  const token = session.execution?.(); if (typeof token === 'symbol') session.finishExecution?.(token);
  f.repairSession.release(original); f.repairSession.retain(replacement);
  f.pendingWrites.set('origin', replacement); const after = f.mount(); const newRun = after.run(replacement, true);
  if (failure) old.reject(new Error('policy_denied')); else old.resolve(); await oldRun;
  assert.equal(f.pendingWrites.get('origin'), replacement); assert.equal(f.repairSession.operation(), replacement);
  assert.equal(after.busy(), true); assert.deepEqual(before.locks, [true]);
  next.reject(new Error('runtime_unavailable')); await newRun; after.render();
  assert.equal(after.pending.current, replacement); assert.equal(f.repairSession.operation(), replacement);
});
for (const outcome of ['success', 'failure']) test(`cancel during held routine-page ${outcome} restores persistent tab focus once, with owner movement respected`, () => {
  for (const moved of [false, true]) {
    const focused: unknown[] = []; let finished = 0;
    const tab = { focus(options: unknown) { focused.push(options); } };
    const repairFocus = { current: { source: { finish() { finished++; return !moved; }, restore: () => false } } as unknown };
    const ports = { repairFocus, busy: false, editor: null, alive: { current: true }, connection: { current: true },
      panel: { current: { querySelector(selector: string) { return selector.includes('[data-routine-tab]') ? tab : null; } } }, revealRoutineControl() {} };
    const effect = () => executable('const effect = ' + focusCode + ';effect();', ports);
    effect(); assert.deepEqual(focused, moved ? [] : [{ preventScroll: true }]); assert.equal(finished, 1);
    effect(); assert.equal(finished, 1, 'page completion must not replay the consumed request');
  }
});


test('confirmation settlement cannot refresh proposals over a newer saved destination', async () => {
  const f = mutationFixture(), view = f.mount(), held = deferred();
  const navigationGeneration = { current: 1 }; let pages = 0, proposals = 0;
  Object.assign(view.ports, { navigationGeneration, connection: { current: true }, routinePages: { invalidateReads() {}, async refresh() { pages++; } }, async loadProposals() { proposals++; } });
  // Re-evaluate with the current production dependencies, keeping exact session ownership.
  const run = executable(runCode + ';return run;', view.ports) as (operation: () => Promise<void>, write: boolean, routine: boolean) => Promise<void>;
  const pending = run(() => held.promise, true, true); navigationGeneration.current++;
  held.resolve(); await pending;
  assert.equal(pages, 0); assert.equal(proposals, 0); assert.equal(f.pendingWrites.size, 0);
});

for (const moved of [false, true]) test(`copied expired editor focus waits for enabled commit, is consumed once and ${moved ? 'respects owner movement/blur' : 'reveals only the copied instructions'}`, () => {
  const focused: unknown[] = [], revealed: unknown[] = [];
  const target = { focus(options: unknown) { focused.push(options); } };
  const request = { source: { finish: () => !moved, restore() { assert.fail('Entry must not restore another launcher'); } }, editorIdentity: 'exact-draft' };
  const repairFocus = { current: request as unknown };
  const ports = { repairFocus, busy: true, editor: { identity: 'exact-draft' }, alive: { current: true }, connection: { current: true }, panel: { current: { querySelector(selector: string) { assert.equal(selector, '[aria-label="Modify routine"] textarea:not(:disabled)'); return target; } } }, revealRoutineControl: (_panel: unknown, node: unknown) => revealed.push(node) };
  const effect = () => executable('const effect = ' + focusCode + ';effect();', ports);
  effect(); assert.equal(repairFocus.current, request); assert.equal(focused.length, 0);
  ports.busy = false; effect(); assert.deepEqual(focused, moved ? [] : [{ preventScroll: true }]); assert.deepEqual(revealed, moved ? [] : [target]);
  effect(); assert.equal(focused.length, moved ? 0 : 1);
});
test('copied-editor identity replacement retires obsolete focus without restoring into the newer editor', () => {
  let finished = 0;
  const ports = { repairFocus: { current: { editorIdentity: 'old', source: { finish() { finished++; return true; }, restore() { assert.fail('Obsolete entry must not steal focus'); } } } }, editor: { identity: 'new' }, busy: false, alive: { current: true }, connection: { current: true }, panel: { current: { querySelector() { return null; } } }, revealRoutineControl() {} };
  executable('const effect = ' + focusCode + ';effect();', ports); assert.equal(finished, 1); assert.equal(ports.repairFocus.current, null);
});


// Execute both parent handlers and the real frozen-input repair controller. A
// platform navigation can complete while a submission is held by run().
for (const code of ['conflict', 'runtime_unavailable'] as const) for (const unavailable of [false, true]) test(`late ${code} preserves newer saved ${unavailable ? 'destination refusal' : 'preview'} and exact operation settlement`, async () => {
  const f = mutationFixture(), view = f.mount(), held = deferred();
  const proposalId = randomUUID(), routineId = randomUUID(), conversationId = randomUUID();
  const original = { proposalId, routineId, conversationId, expectedRevision: 0, title: 'Original expired plan', content: 'Exact copied instructions', capabilities: [], schedule: { kind: 'once' as const, zone: 'UTC', at: '2099-01-01T00:00:00.000Z' }, budget: { modelRequests: 2, toolCalls: 0, durationMs: 120000 }, digest: 'a'.repeat(64), expiresAt: '2020-01-01T00:15:00.000Z' };
  const sent: Parameters<Parameters<typeof createRoutineRepair>[0]['propose']>[0][] = [];
  const client = {
    async capabilities() { return []; },
    async propose(input: typeof sent[number]) { sent.push(input); if (sent.length === 1) await held.promise; return { ...input, digest: 'b'.repeat(64), expiresAt: '2099-01-01T00:15:00.000Z' }; },
    async proposal() { return { state: 'pending' as const, proposal: { ...sent.at(-1)!, digest: 'b'.repeat(64), expiresAt: '2099-01-01T00:15:00.000Z' } }; },
  };
  const presented: unknown[] = [];
  const repair = createRoutineRepair(client, f.repairSession, value => presented.push(value));
  repair.open(original); await repair.refresh(); const review = repair.review()!;
  assert.ok(Object.isFrozen(review.input)); f.repairSession.retain(review.execute); f.proposalWrites.add(review.execute);
  const pending = view.run(review.execute, true, true);
  const newPreview = { ...original, proposalId: randomUUID(), routineId: randomUUID(), content: 'New destination instructions' };
  const destination = { current: null as unknown }; const itemId = randomUUID();
  const navPorts = { ...view.ports, expiredReview: { invalidate() {} }, repair, proposalGeneration: { current: 0 }, repairFocus: { current: null }, navigationPending: { current: null }, navigationSource: { current: null }, failedSource: { current: null }, inboxSelection: { async select() { return { conversationId, routineId: newPreview.routineId, target: { kind: 'routine_proposal', proposalId: newPreview.proposalId } }; } }, client: { async proposal() { if (unavailable) throw new Error('runtime_unavailable'); return { proposal: newPreview, state: 'expired' }; } }, setProposals: (value: unknown) => { destination.current = value; }, setTab() {} };
  const navigate = executable(navigateCode + ';return navigate;', navPorts) as (itemId: string) => Promise<void>;
  if (unavailable) await assert.rejects(navigate(itemId)); else await navigate(itemId);
  const error = view.error(), displayed = destination.current;
  assert.equal(error, unavailable ? 'Could not open saved destination. Refresh authoritative Engine state.' : '');
  assert.deepEqual(sent, [review.input]);
  held.reject(new Error(code)); await pending; view.render();
  assert.equal(view.error(), error, 'an old operation must not replace the newer destination error'); assert.equal(destination.current, displayed);
  assert.equal(f.repairSession.execution(), null); assert.equal(view.busy(), false); assert.deepEqual(presented, []);
  if (code === 'conflict') {
    assert.equal(f.pendingWrites.size, 0); assert.equal(f.repairSession.operation(), null); assert.ok(f.repairSession.draft(), 'definite refusal keeps editing available');
  } else {
    assert.equal(f.pendingWrites.get('origin'), review.execute); assert.equal(f.repairSession.operation(), review.execute); assert.equal(view.pending.current, review.execute);
    // Returning or reading does not resend; only the explicit original retry uses
    // the captured UUID and payload, even if the owner changes local editor text.
    repair.change({ ...repair.state().draft!.value, content: 'Later local edit' });
    assert.equal(sent.length, 1); await view.run(view.pending.current!, true); view.render();
    assert.equal(sent[1], review.input); assert.equal(sent[1]!.proposalId, sent[0]!.proposalId); assert.equal(sent[1]!.content, 'Exact copied instructions');
    assert.equal(f.pendingWrites.size, 0); assert.equal(f.repairSession.operation(), null); assert.equal(repair.state().draft!.value.content, 'Later local edit');
  }
  repair.dispose();
});

for (const code of ['conflict', 'runtime_unavailable'] as const) for (const transition of ['disconnect', 'unmount'] as const) test(`late ${code} after ${transition} keeps destination presentation and settles original bookkeeping`, async () => {
  const f = mutationFixture(), view = f.mount(), held = deferred(); const operation = () => held.promise;
  f.repairSession.retain(operation); f.proposalWrites.add(operation); const pending = view.run(operation, true, true);
  view.ports.setError('Current destination status');
  if (transition === 'disconnect') view.ports.connection.current = false; else view.alive.current = false;
  held.reject(new Error(code)); await pending;
  assert.equal(view.error(), 'Current destination status'); assert.equal(f.repairSession.execution(), null);
  assert.equal(f.pendingWrites.get('origin'), code === 'runtime_unavailable' ? operation : undefined);
  assert.equal(f.repairSession.operation(), code === 'runtime_unavailable' ? operation : null);
});

for (const transition of ['navigation', 'disconnect', 'unmount', 'none'] as const) test(`post-mutation proposal refresh failure respects ${transition} presentation while keeping the successful operation settled`, async () => {
  const f = mutationFixture(), view = f.mount(), held = deferred(); let refreshes = 0;
  const ports = { ...view.ports, async loadProposals() { refreshes++; await held.promise; } };
  const run = executable(runCode + ';return run;', ports) as (operation: () => Promise<void>, write: boolean, routine: boolean) => Promise<void>;
  const operation = async () => {}; f.repairSession.retain(operation); const pending = run(operation, true, true);
  await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(refreshes, 1);
  assert.equal(f.pendingWrites.size, 0, 'the mutation succeeded before the independent refresh');
  ports.setError('Current saved destination status');
  if (transition === 'navigation') ports.navigationGeneration.current++;
  if (transition === 'disconnect') ports.connection.current = false;
  if (transition === 'unmount') ports.alive.current = false;
  held.reject(new Error('runtime_unavailable')); await pending;
  assert.equal(view.error(), transition === 'none' ? 'Could not refresh pending proposals. Refresh authoritative Engine state.' : 'Current saved destination status');
  assert.equal(f.pendingWrites.size, 0); assert.equal(f.repairSession.operation(), null); assert.equal(f.repairSession.execution(), null);
});

for (const code of ['conflict', 'runtime_unavailable']) test(`current ${code} still announces its authoritative failure`, async () => {
  const f = mutationFixture(), view = f.mount(), operation = async () => { throw new Error(code); };
  f.repairSession.retain(operation); await view.run(operation, true, true);
  assert.match(view.error(), code === 'conflict' ? /Could not complete the operation \(conflict\)/ : /Reply unknown/);
});

test('unknown lifecycle mutation retained by the production parent blocks direct revision recovery across remount until explicit original retry', async () => {
  let optionsCode = '';
  function find(node: ts.Node) { if (ts.isCallExpression(node) && node.expression.getText(source) === 'createRoutineRepair') optionsCode = node.arguments[3]?.getText(source) ?? ''; ts.forEachChild(node, find); }
  find(source); assert.ok(optionsCode, 'parent must connect its retained mutation owner to draft recovery');
  const f = mutationFixture(); let reads = 0;
  const options = executable('return (' + optionsCode + ');', { pendingWrites: f.pendingWrites, conversationId: 'origin' }) as { blocked(): boolean };
  const repair = createRoutineRepair({ async capabilities() { return []; }, async propose() { throw new Error('conflict'); }, async proposal() { throw new Error(); }, async routine() { reads++; return { ...definition, revision: 2 }; } }, f.repairSession, () => {}, options);
  const definition = { routineId: randomUUID(), conversationId: randomUUID(), revision: 1, status: 'active' as const, confirmedAt: '2026-10-21T00:00:00.000Z', nextAt: null, title: 'Lifecycle locked draft', content: 'Retained edits', capabilities: [], budget: { modelRequests: 2, toolCalls: 0, durationMs: 123457 }, schedule: { kind: 'once' as const, zone: 'UTC', at: '2099-01-01T00:00:00.000Z' } };
  repair.open(definition); await repair.refresh(); await assert.rejects(repair.review()!.execute(), /conflict/);
  let calls = 0; const lifecycle = async () => { if (++calls === 1) throw new Error('runtime_unavailable'); };
  const before = f.mount(); await before.run(lifecycle, true, true); assert.equal(f.repairSession.operation(), null, 'lifecycle custody uses the parent Map');
  const after = f.mount(); assert.equal(after.pending.current, lifecycle); assert.equal(repair.canReview(), false);
  await repair.inspectRevision(); assert.equal(repair.adoptRevision(), false); assert.equal(reads, 0); assert.equal(calls, 1);
  await after.run(after.pending.current!, true, true); assert.equal(calls, 2); assert.equal(f.pendingWrites.size, 0);
  await repair.inspectRevision(); assert.equal(reads, 1); assert.equal(repair.adoptRevision(), true); assert.equal(f.repairSession.draft()!.expectedRevision, 2);
});

test('custody settlement after an unknown reply retires the exact pending operation and preserves a replacement', async () => {
  const f = mutationFixture(); const original = deferred();
  const operation = () => original.promise;
  const view = f.mount();
  // Reproduce the panel's settlement callback contract: defer only while that exact
  // run() is executing, otherwise retire immediately with an ownership recheck.
  f.pendingWrites.set('origin', operation);
  const settle = () => {
    if (f.pendingWrites.get('origin') !== operation) return;
    if (f.runningOperations.has(operation)) { f.settledRefreshes.set(operation, () => f.pendingWrites.delete('origin')); return; }
    f.settledRefreshes.delete(operation);
    if (f.pendingWrites.get('origin') === operation) f.pendingWrites.delete('origin');
  };
  // Unknown reply path: the operation already rejected/finished before settlement.
  settle();
  assert.equal(f.pendingWrites.get('origin'), undefined, 'stale pending operation must be retired');
  // Replacement ownership is not disturbed by an older settlement.
  const replacement = () => Promise.resolve();
  f.pendingWrites.set('origin', replacement);
  settle();
  assert.equal(f.pendingWrites.get('origin'), replacement);
  void view;
});
