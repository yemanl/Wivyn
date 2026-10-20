import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import ts from 'typescript';
import * as capabilityFocus from './capability-focus.js';
import { createCapabilityRef, restoreCapabilityFocus } from './capability-focus.js';
function fixture() {
  const body = {}, doc = { body, activeElement: body as unknown };
  const calls: unknown[] = []; let queued: HTMLInputElement | null = null;
  const old = { ownerDocument: doc } as unknown as HTMLInputElement;
  const refresh = { ownerDocument: doc, isConnected: true, tabIndex: 0, closest: () => null, matches: () => false,
    getClientRects: () => [{}], focus: (options: unknown) => { calls.push(options); doc.activeElement = refresh; } };
  const ref = createCapabilityRef(node => { queued = node; }); ref(old);
  return { old, doc, calls, ref, refresh, queued: () => queued };
}
for (const transition of ['removed', 'replaced', 'relabelled']) test(`focused current capability ${transition} captures retirement and restores enabled Refresh only after rendering`, () => {
  const f = fixture(); f.doc.activeElement = f.old; f.ref(null);
  assert.deepEqual(f.calls, [], 'ref detachment cannot focus a not-yet-rendered replacement'); assert.equal(f.queued(), f.old);
  f.doc.activeElement = f.doc.body; restoreCapabilityFocus(f.queued(), f.refresh as unknown as HTMLButtonElement, false);
  assert.deepEqual(f.calls, [{ preventScroll: true }]); assert.equal(f.doc.activeElement, f.refresh);
});
for (const move of ['other', 'blur']) test(`deliberate focus ${move} during held discovery cannot be stolen when the prior checkbox retires`, () => {
  const f = fixture(); f.doc.activeElement = f.old;
  f.doc.activeElement = move === 'other' ? {} : f.doc.body; f.ref(null);
  assert.equal(f.queued(), null); restoreCapabilityFocus(f.queued(), f.refresh as unknown as HTMLButtonElement, false); assert.deepEqual(f.calls, []);
});
test('post-detachment owner movement and disabled, hidden or detached refresh controls refuse restoration', () => {
  for (const reason of ['moved', 'disabled', 'hidden', 'detached']) {
    const f = fixture(); f.doc.activeElement = f.old; f.ref(null); f.doc.activeElement = reason === 'moved' ? {} : f.doc.body;
    if (reason === 'hidden') f.refresh.getClientRects = () => [];
    if (reason === 'detached') f.refresh.isConnected = false;
    restoreCapabilityFocus(f.queued(), f.refresh as unknown as HTMLButtonElement, reason === 'disabled'); assert.deepEqual(f.calls, []);
  }
});

// Execute the production choice handler with modeled hooks and focus ownership.
// Mounted keyboard/DOM verification is authored separately in the Electron spec.
const choiceSource = ts.createSourceFile('RoutineCapabilities.tsx', readFileSync(new URL('./RoutineCapabilities.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let choiceCode = '';
function visitChoice(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'CapabilityChoice') choiceCode = node.getText(choiceSource);
  ts.forEachChild(node, visitChoice);
}
visitChoice(choiceSource); assert.ok(choiceCode);
function choiceHandler(retire: (input: HTMLInputElement) => void, toggle: (checked: boolean) => void, disableOnDeselect: boolean) {
  const ports = { React: { createElement }, useMemo: (factory: () => unknown) => factory(), createCapabilityRef,
    captureCapabilityDeselect: Reflect.get(capabilityFocus, 'captureCapabilityDeselect') };
  const component = new Function(...Object.keys(ports), ts.transpileModule(choiceCode + ';return CapabilityChoice;', { compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText)(...Object.values(ports));
  const element = component({ choice: { id: '00000000-0000-4000-8000-000000000001', label: 'Saved current choice' }, checked: true, disabled: false, disableOnDeselect, retire, toggle });
  return element.props.children[0].props as { ref(node: HTMLInputElement | null): void; onChange(event: { target: HTMLInputElement }): void };
}
for (const status of ['loading', 'unavailable']) test(`Space deselection in ${status} discovery captures focus before disabling the same mounted current checkbox`, () => {
  const f = fixture(); const values: boolean[] = []; let retired: HTMLInputElement | null = null;
  const handlers = choiceHandler(input => { retired = input; }, value => values.push(value), true);
  f.doc.activeElement = f.old; f.old.checked = false; handlers.ref(f.old);
  handlers.onChange({ target: f.old });
  assert.deepEqual(values, [false]); assert.equal(retired, f.old, 'ownership must be captured without ref detachment');
  assert.deepEqual(f.calls, [], 'wait until React has rendered disabled state');
  f.old.disabled = true; f.doc.activeElement = f.doc.body;
  restoreCapabilityFocus(retired, f.refresh as unknown as HTMLButtonElement, false);
  assert.deepEqual(f.calls, [{ preventScroll: true }]);
});
test('current-choice change preserves ready focus and does not capture a background change or overwrite owner movement', () => {
  for (const kind of ['ready', 'background', 'moved']) {
    const f = fixture(); let retired: HTMLInputElement | null = null;
    const handlers = choiceHandler(input => { retired = input; }, () => {}, kind !== 'ready');
    f.old.checked = false; f.doc.activeElement = kind === 'background' ? {} : f.old; handlers.ref(f.old); handlers.onChange({ target: f.old });
    if (kind === 'moved') f.doc.activeElement = {};
    restoreCapabilityFocus(retired, f.refresh as unknown as HTMLButtonElement, false); assert.deepEqual(f.calls, []);
    if (kind !== 'moved') assert.equal(retired, null);
  }
});
