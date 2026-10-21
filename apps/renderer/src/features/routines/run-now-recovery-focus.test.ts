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
  let active: object;
  Object.defineProperty(doc, 'activeElement', { get: () => active, set: value => { active = value; }, configurable: true });
  class Control extends EventTarget {
    isConnected = true; tabIndex = 0; textContent = 'control';
    get ownerDocument() { return doc; }
    matches() { return false; }
    getClientRects() { return [{ width: 10, height: 10 }]; }
    focus(options?: unknown) {
      doc.activeElement = this; transfers.push({ node: this, options });
      // A real browser dispatches focusin when focus moves to another element; the
      // production movement observer records that as a deliberate owner choice.
      const focusin = new Event('focusin'); Object.defineProperty(focusin, 'target', { value: this });
      doc.dispatchEvent(focusin);
    }
    blur() { doc.activeElement = doc.body; this.dispatchEvent(new Event('blur')); }
    /** Models React unmounting this control (it leaves the document). */
    remove() { this.isConnected = false; }
  }
  const origin = new Control(), target = new Control(), refreshControl = new Control(); doc.activeElement = origin;
  // Every ref referenced by the extracted layout callback is supplied explicitly.
  const ports: Record<string, any> = {
    focus: { current: null as unknown }, document: doc, HTMLElement: Control,
    captureActionSource: (node: HTMLElement | null) => captureActionSource(node, () => null, doc as unknown as Document),
    blocked: false, removedFocus: { current: null }, state: { removed: false },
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
test('removal focus returns to discovery only while the initiator still owns focus (modeled)', () => {
  const f = fixture(); f.capture(); f.ports.state = { removed: true }; f.ports.blocked = false; f.commit();
  assert.equal(f.transfers.length, 1, 'an owning initiator returns focus to discovery');
  assert.equal((f.transfers[0] as { node: unknown }).node, (f as unknown as { ports: { refresh: { current: unknown } } }).ports.refresh.current);
  assert.equal(f.reveals.length, 1, 'removal reveals the control to the owner');
  f.commit(); assert.equal(f.transfers.length, 1, 'a later commit cannot replay the removal focus');
});
test('removal after a deliberate move or a direct blur keeps the owner position (modeled)', () => {
  for (const moved of ['focusin', 'blur'] as const) {
    const f = fixture(); f.capture();
    if (moved === 'focusin') {
      const elsewhere = new (f.origin.constructor as new () => { focus(): void })();
      elsewhere.focus();
      // The owner's move is delivered as a focusin on the document, exactly as a real
      // browser would; the capture listener records it as deliberate movement.
      const focusin = new Event('focusin'); Object.defineProperty(focusin, 'target', { value: elsewhere });
      f.doc.dispatchEvent(focusin);
      f.transfers.length = 0;
    } else { f.origin.blur(); }
    f.ports.state = { removed: true }; f.ports.blocked = false; f.commit();
    assert.equal(f.transfers.length, 0, `${moved}: removal must not steal focus`);
    assert.equal(f.reveals.length, 0, `${moved}: removal must not scroll/reveal`);
    if (moved === 'blur') assert.equal(f.doc.activeElement, f.doc.body, 'blur leaves focus on nonfocusable content');
    f.commit(); assert.equal(f.transfers.length, 0, `${moved}: no later replay`);
  }
});
test('removal whose own focused control disappeared still returns focus (modeled)', () => {
  const f = fixture(); f.capture(); f.ports.removedFocus = { current: { finish: () => true, dispose: () => {} } }; f.ports.state = { removed: true }; f.ports.blocked = false; f.commit();
  assert.equal(f.transfers.length, 1, 'a removed focused control returns focus to discovery');
  assert.equal(f.reveals.length, 1);
});
test('removal whose initiating control unmounted without a blur still restores discovery (modeled)', () => {
  // The host failure: the action clears proof, so the focused control is removed by
  // React and no blur event is dispatched to the still-referenced node. Ownership must
  // therefore be decided from the DOM at commit time, not from blur-event ordering.
  const f = fixture(); f.capture();
  f.origin.remove();
  f.ports.state = { removed: true }; f.ports.blocked = false; f.commit();
  assert.equal(f.transfers.length, 1, 'an intentionally removed control returns focus to discovery');
  assert.equal((f.transfers[0] as { node: unknown }).node, (f as unknown as { ports: { refresh: { current: unknown } } }).ports.refresh.current);
  assert.equal(f.reveals.length, 1, 'removal reveals the control to the owner');
  f.commit(); assert.equal(f.transfers.length, 1, 'a later commit cannot replay the removal focus');
});
test('removal whose initiating control unmounted while a blur event fired still restores discovery (modeled)', () => {
  // Chromium dispatches blur when a focused element is removed from the document. That
  // is not an owner decision, so ownership must not depend on the blur event at all.
  const f = fixture(); f.capture();
  f.origin.blur();          // browser-dispatched blur during removal
  f.origin.remove();        // ...and the element leaves the document
  f.ports.state = { removed: true }; f.ports.blocked = false; f.commit();
  assert.equal(f.transfers.length, 1, 'a removed focused control returns focus to discovery');
  assert.equal((f.transfers[0] as { node: unknown }).node, (f as unknown as { ports: { refresh: { current: unknown } } }).ports.refresh.current);
  assert.equal(f.reveals.length, 1);
});
test('a direct blur of a still-mounted initiator is an owner decision even after a removal (modeled)', () => {
  const f = fixture(); f.capture();
  f.origin.blur();          // direct blur to nonfocusable content, element stays mounted
  f.ports.state = { removed: true }; f.ports.blocked = false; f.commit();
  assert.equal(f.transfers.length, 0, 'a deliberate blur keeps the owner position');
  assert.equal(f.reveals.length, 0);
  assert.equal(f.doc.activeElement, f.doc.body);
});
test('removal-triggered blur followed by a deliberate owner focus keeps the owner position (modeled)', () => {
  // The action clears proof, so React removes the focused control. Chromium dispatches
  // blur during that removal; the owner then deliberately moves to another control while
  // cleanup is still pending. Detachment must not override that later deliberate choice.
  const f = fixture(); f.capture();
  f.origin.blur();       // removal-triggered blur
  f.origin.remove();     // ...and detachment
  const owner = new (f.origin.constructor as new () => { focus(): void })();
  owner.focus();
  f.transfers.length = 0;
  f.ports.state = { removed: true }; f.ports.blocked = false; f.commit();
  assert.equal(f.transfers.length, 0, 'a later deliberate move must not be overridden');
  assert.equal(f.reveals.length, 0, 'and must not scroll/reveal');
  assert.equal(f.doc.activeElement, owner);
  // Even a later blur of that chosen control leaves the owner's position alone.
  (owner as unknown as { blur(): void }).blur();
  f.commit();
  assert.equal(f.transfers.length, 0, 'no later replay of the removal restoration');
  assert.equal(f.doc.activeElement, f.doc.body);
});
test('removal-triggered blur without later owner movement still restores discovery once (modeled)', () => {
  const f = fixture(); f.capture();
  f.origin.blur(); f.origin.remove();
  f.ports.state = { removed: true }; f.ports.blocked = false; f.commit();
  assert.equal(f.transfers.length, 1, 'no owner movement means discovery is restored');
  assert.equal((f.transfers[0] as { node: unknown }).node, (f as unknown as { ports: { refresh: { current: unknown } } }).ports.refresh.current);
  assert.equal(f.reveals.length, 1);
  f.commit(); assert.equal(f.transfers.length, 1, 'restoration is one-shot');
});
test('removal whose focused detail disappeared still respects a later deliberate owner move (modeled)', () => {
  // The detail can vanish without a local action. Its captured ownership is recorded at
  // that instant, so a later deliberate move must win over restoration.
  const f = fixture();
  const detailControl = new (f.origin.constructor as new () => { focus(): void; remove(): void })();
  detailControl.focus();
  const source = captureActionSource(detailControl as unknown as HTMLElement, () => null, f.doc as unknown as Document);
  f.ports.removedFocus = { current: { finish: () => source.finish(), dispose: () => {} } };
  detailControl.remove();
  const owner = new (f.origin.constructor as new () => { focus(): void })();
  owner.focus(); f.transfers.length = 0;
  f.ports.state = { removed: true }; f.ports.blocked = false; f.commit();
  assert.equal(f.transfers.length, 0, 'a later deliberate move is not overridden');
  assert.equal(f.reveals.length, 0);
  assert.equal(f.doc.activeElement, owner);
});
