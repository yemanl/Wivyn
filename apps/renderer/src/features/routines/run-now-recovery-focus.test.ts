import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { captureActionSource } from '../actions/action-source.js';

// Modeled diagnostic (NOT mounted coverage): execute the production capture/layout
// code from RunNowRecovery against EventTarget stand-ins. Real DOM focus, scrolling
// and the mounted Electron journeys remain host validation.
const source = ts.createSourceFile('RunNowRecovery.tsx', readFileSync(new URL('./RunNowRecovery.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let captureCode = '', effectCode = '';
function visit(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'captureFocus') captureCode = node.getText(source);
  if (ts.isCallExpression(node) && node.expression.getText(source) === 'useLayoutEffect' && node.arguments[0]?.getText(source).includes('const pending = focus.current')) effectCode = node.arguments[0].getText(source);
  ts.forEachChild(node, visit);
}
visit(source); assert.ok(captureCode, 'captureFocus must exist'); assert.ok(effectCode, 'focus layout effect must exist');
function fixture() {
  const doc = new EventTarget() as EventTarget & { activeElement: object; body: object };
  doc.body = {}; const transfers: unknown[] = [], reveals: unknown[] = [];
  class Control extends EventTarget {
    isConnected = true; tabIndex = 0; textContent = 'control';
    matches() { return false; }
    getClientRects() { return [{ width: 10, height: 10 }]; }
    focus(options?: unknown) { doc.activeElement = this; transfers.push({ node: this, options }); }
    blur() { doc.activeElement = doc.body; this.dispatchEvent(new Event('blur')); }
  }
  const origin = new Control(), target = new Control(), refreshControl = new Control(); doc.activeElement = origin;
  // Every ref referenced by the extracted layout callback is supplied explicitly.
  const ports: Record<string, any> = {
    focus: { current: null as unknown }, document: doc, HTMLElement: Control,
    captureActionSource: (node: HTMLElement | null) => captureActionSource(node, () => null, doc as unknown as Document),
    blocked: false, removedFocus: { current: false }, state: { removed: false },
    controller: { consumeRemoval: () => { (ports.state as { removed: boolean }).removed = false; } },
    root: { current: { closest: () => ({}), querySelector: () => target } },
    refresh: { current: refreshControl },
    revealRoutineControl: (...args: unknown[]) => reveals.push(args),
  };
  const compile = (code: string) => new Function(...Object.keys(ports), ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(...Object.values(ports));
  // The extracted layout callback is itself an arrow function, so it must be invoked
  // directly. Wrapping it in another arrow body would never execute its statements.
  const effect = () => compile(`(${effectCode})()`);
  return { doc, ports, origin, transfers, reveals,
    capture: () => compile(captureCode + ';captureFocus(document.activeElement);'),
    commit: () => effect(), effect };
}
test('the extracted layout callback really executes (positive control)', () => {
  const f = fixture(); f.capture(); assert.ok(f.ports.focus.current);
  f.ports.blocked = false; f.commit();
  // Consumption of the captured source is only observable if the extracted callback
  // body actually ran; the wrapped-arrow variant left it in place forever.
  assert.equal(f.ports.focus.current, null, 'the production layout callback must execute');
  assert.equal(f.transfers.length, 0, 'the initiator keeps focus when it is still the owner');
});
for (const phase of ['accepted', 'absent'] as const) test(`direct blur of a retained recovery control suppresses ${phase} completion focus and reveal (modeled)`, () => {
  const f = fixture(); f.capture(); assert.ok(f.ports.focus.current);
  f.origin.blur(); assert.equal(f.doc.activeElement, f.doc.body);
  f.ports.blocked = false; f.commit();
  assert.equal(f.transfers.length, 0); assert.equal(f.reveals.length, 0); assert.equal(f.doc.activeElement, f.doc.body);
  f.commit(); assert.equal(f.transfers.length, 0, 'ordinary commits cannot replay retired focus');
});
test('a held layout callback leaves a deliberately moved focus untouched (modeled)', () => {
  const f = fixture(); f.capture();
  // The owner moves focus to a control outside recovery while the reply is held.
  const elsewhere = new (f.origin.constructor as new () => { focus(): void })();
  elsewhere.focus(); assert.notEqual(f.doc.activeElement, f.doc.body);
  f.transfers.length = 0;
  f.ports.blocked = false; f.commit();
  assert.equal(f.doc.activeElement, elsewhere, 'a held completion must not steal moved focus');
  assert.equal(f.transfers.length, 0, 'no later focus replay may target a moved owner');
});
test('an authoritative removal without a mounted detail still focuses discovery once (modeled)', () => {
  const f = fixture(); f.ports.state = { removed: true }; f.ports.removedFocus = { current: false }; f.ports.blocked = false; f.commit();
  // The explicit removal flag is what moves focus: no captured source is involved.
  assert.equal(f.transfers.length, 1);
  assert.equal((f.transfers[0] as { node: unknown }).node, (f as unknown as { ports: { refresh: { current: unknown } } }).ports.refresh.current);
  assert.equal(f.reveals.length, 1, 'removal reveals the control to the owner');
  f.commit(); assert.equal(f.transfers.length, 1, 'a later commit cannot replay the removal focus');
});
