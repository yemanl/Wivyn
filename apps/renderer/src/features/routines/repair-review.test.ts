import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { createRepairSession } from './repair-controller.js';
import { ProactiveErrorSchema } from '@wivyn/contracts';
// Execute production mutation/layout functions with controlled ports. Mounted
// DOM/focus behavior has separate real-window tests; these do not simulate Engine execution.
const source = ts.createSourceFile('ProactivePanel.tsx', readFileSync(new URL('../../ProactivePanel.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let runCode = '', focusCode = '';
function visit(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'run') runCode = node.getText(source);
  if (ts.isCallExpression(node) && node.expression.getText(source) === 'useLayoutEffect' && node.arguments[0]?.getText(source).includes('const pending = repairFocus.current')) focusCode = node.arguments[0].getText(source);
  ts.forEachChild(node, visit);
}
visit(source); assert.ok(runCode); assert.ok(focusCode);
function executable(code: string, ports: Record<string, unknown>) {
  return new Function(...Object.keys(ports), ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(...Object.values(ports));
}
function deferred() { let resolve!: () => void, reject!: (e: Error) => void; const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function mutationFixture() {
  const pendingWrites = new Map<string, () => Promise<void>>(), routineWrites = new Set<() => Promise<void>>(), proposalWrites = new Set<() => Promise<void>>();
  const repairSession = createRepairSession();
  function mount() {
    const pending = { current: pendingWrites.get('origin') ?? null }; const alive = { current: true };
    let error = '', busy = false; const locks: boolean[] = [];
    const ports = { navigationGeneration: { current: 0 }, connection: { current: true }, pendingWrites, routineWrites, proposalWrites, repairSession, conversationId: 'origin', pending, alive,
      mutating: { current: false }, setBusy: (value: boolean) => { busy = value; }, setError: (value: string) => { error = value; }, onLocked: (value: boolean) => locks.push(value),
      ProactiveErrorSchema, routinePages: { invalidateReads() {}, async refresh() {} }, async loadProposals() {} };
    const run = executable(runCode + ';return run;', ports) as (operation: () => Promise<void>, write?: boolean, routine?: boolean) => Promise<void>;
    return { run, ports, alive, pending, locks, error: () => error, busy: () => busy, render() { pending.current = pendingWrites.get('origin') ?? null; } };
  }
  return { mount, pendingWrites, repairSession, proposalWrites };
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
