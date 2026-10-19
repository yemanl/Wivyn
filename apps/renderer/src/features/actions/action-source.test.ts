import assert from 'node:assert/strict';
import test from 'node:test';
import { captureActionSource, usableActionSource } from './action-source.js';

// Model only document focus/removal events. Actual mounted controls are covered
// in action-navigation.spec.ts; this is not browser or accessibility evidence.
function fixture() {
  const events = new Set<(event: FocusEvent) => void>();
  const focused: { node: HTMLElement; options?: FocusOptions }[] = [];
  const doc = { body: null as unknown as HTMLElement, documentElement: null as unknown as HTMLElement, activeElement: null as unknown as HTMLElement,
    addEventListener: (_: string, fn: (e: FocusEvent) => void) => events.add(fn), removeEventListener: (_: string, fn: (e: FocusEvent) => void) => events.delete(fn) };
  function node(tabIndex = 0) {
    return { ownerDocument: doc, isConnected: true, tabIndex, closest: () => null, matches: () => false, getClientRects: () => [{}],
      focus(options?: FocusOptions) { focused.push({ node: this as unknown as HTMLElement, ...(options ? { options } : {}) }); doc.activeElement = this as unknown as HTMLElement; } } as unknown as HTMLElement;
  }
  doc.body = node(-1); doc.documentElement = node(-1); doc.activeElement = doc.body;
  const move = (target: HTMLElement) => { doc.activeElement = target; for (const fn of events) fn({ target } as unknown as FocusEvent); };
  return { doc: doc as unknown as Document, model: doc, focused, node, move, events };
}
test('held authorization captures source before removal and restores its remounted control', () => {
  const f = fixture(), initial = f.node(), remounted = f.node(); f.move(initial);
  const source = captureActionSource(initial, () => remounted, f.doc);
  Object.defineProperty(initial, 'isConnected', { value: false }); f.model.activeElement = f.doc.body;
  assert.equal(source.finish(), true); assert.equal(source.restore(), true);
  assert.deepEqual(f.focused, [{ node: remounted, options: { preventScroll: true } }]); assert.equal(f.events.size, 0);
});
test('body and non-focusable connected elements cannot suppress the usable root fallback', () => {
  const f = fixture(), fallback = f.node();
  for (const origin of [f.doc.body, f.doc.documentElement, f.node(-1)]) {
    f.model.activeElement = f.doc.body; const source = captureActionSource(origin, () => null, f.doc); source.finish();
    assert.equal(usableActionSource(origin), false); assert.equal(source.restore(() => fallback), true);
  }
  assert.equal(f.focused.length, 3);
});
test('failed authorization restores an enabled fallback but respects deliberate move and blur', () => {
  const f = fixture(), origin = f.node(), fallback = f.node(), other = f.node(); f.move(origin);
  const source = captureActionSource(origin, () => fallback, f.doc);
  Object.defineProperty(origin, 'isConnected', { value: false }); f.model.activeElement = f.doc.body;
  assert.equal(source.restoreFailure(), true); assert.equal(f.model.activeElement, fallback);
  f.move(origin); const next = captureActionSource(origin, () => fallback, f.doc); f.move(other); f.model.activeElement = f.doc.body;
  assert.equal(next.finish(), false); assert.equal(next.restoreFailure(), false); assert.equal(f.focused.length, 1);
});
test('explicit Back restores the deliberately preferred control and never overrides later focus', () => {
  const f = fixture(), origin = f.node(), other = f.node(), later = f.node(); f.move(origin);
  const source = captureActionSource(origin, () => null, f.doc); f.move(other); assert.equal(source.finish(), false);
  f.model.activeElement = f.doc.body; source.restore(); assert.equal(f.model.activeElement, other);
  f.move(later); assert.equal(source.restore(), false); assert.equal(f.model.activeElement, later);
});
