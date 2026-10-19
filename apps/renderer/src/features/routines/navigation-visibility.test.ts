import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as navigation from './occurrence-navigation.js';

// Execute the production commit callback with modeled scroll geometry. Actual
// compact viewport behavior remains covered by the unchanged native Electron assertion.
const file = new URL('../../ProactivePanel.tsx', import.meta.url);
const tree = ts.createSourceFile('ProactivePanel.tsx', readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let callback = '';
function visit(node: ts.Node) {
  if (ts.isCallExpression(node) && node.expression.getText(tree) === 'useLayoutEffect' && node.arguments[0]?.getText(tree).includes('pendingRunFocus.current')) callback = node.arguments[0].getText(tree);
  ts.forEachChild(node, visit);
}
visit(tree); assert.ok(callback);
function effect(ports: Record<string, unknown>) {
  new Function(...Object.keys(ports), ts.transpileModule('const effect = ' + callback + ';effect();', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(...Object.values(ports));
}
function geometry(height: number, contentTop: number, initialTop: number) {
  const doc = { activeElement: null as unknown };
  const focus: unknown[] = [];
  const scroller = { scrollTop: initialTop, scrollLeft: 17, clientHeight: height, clientTop: 2,
    getBoundingClientRect: () => ({ top: 50, bottom: 54 + height }), contains: (element: unknown) => element === control };
  const rect = () => ({ top: 52 + contentTop - scroller.scrollTop, bottom: 82 + contentTop - scroller.scrollTop, height: 30, width: 180 });
  const control = { ownerDocument: doc, isConnected: true, tabIndex: 0, getBoundingClientRect: rect, getClientRects: () => [rect()], closest: (): object | null => null,
    matches: () => false, focus: (options: unknown) => { focus.push(options); doc.activeElement = control; } };
  const visible = () => rect().top >= 52 && rect().bottom <= 52 + height;
  return { scroller, control, doc, focus, visible };
}
for (const height of [400, 540]) test(`intentional run destination reveals its focused return control from a retained offset in a ${height}px panel`, () => {
  const f = geometry(height, 140, 700); assert.equal(f.visible(), false);
  const pendingRunFocus = { current: { kind: 'destination', source: { finish: () => true } } as unknown };
  const ports = { pendingRunFocus, alive: { current: true }, connection: { current: true }, routineRun: {}, tab: 'tasks', runReturn: { current: f.control }, panel: { current: f.scroller },
    document: f.doc, HTMLElement: Object, revealRoutineControl: Reflect.get(navigation, 'revealRoutineControl') };
  effect(ports);
  assert.deepEqual(f.focus, [{ preventScroll: true }]);
  assert.equal(f.visible(), true, 'focus alone must not leave Back outside the panel viewport');
  const top = f.scroller.scrollTop; f.scroller.scrollTop = top + 70;
  effect(ports); assert.equal(f.scroller.scrollTop, top + 70, 'ordinary commits cannot replay navigation scrolling'); assert.equal(f.scroller.scrollLeft, 17);
});
test('explicit return reveals the restored launcher below the current panel viewport', () => {
  const f = geometry(400, 900, 0); assert.equal(f.visible(), false);
  const pendingRunFocus = { current: { kind: 'return', guard: { finish: () => true }, source: { restore: () => { f.control.focus({ preventScroll: true }); return true; }, dispose() {} } } as unknown };
  effect({ pendingRunFocus, alive: { current: true }, panel: { current: f.scroller }, document: f.doc, HTMLElement: Object, revealRoutineControl: Reflect.get(navigation, 'revealRoutineControl') });
  assert.equal(f.visible(), true, 'restored launcher must be usable without a second manual scroll'); assert.equal(f.scroller.scrollLeft, 17);
});
test('owner-moved focus, disconnect and failed return focus never move the panel', () => {
  for (const kind of ['destination', 'return']) for (const moved of [false, true]) {
    const f = geometry(400, 140, 700);
    const pendingRunFocus = { current: { kind, source: { finish: () => !moved, restore: () => false, dispose() {} }, guard: { finish: () => !moved } } as unknown };
    effect({ pendingRunFocus, alive: { current: true }, connection: { current: false }, routineRun: {}, tab: 'tasks', runReturn: { current: f.control }, panel: { current: f.scroller }, document: f.doc,
      revealRoutineControl: Reflect.get(navigation, 'revealRoutineControl') });
    assert.equal(f.scroller.scrollTop, 700); assert.deepEqual(f.focus, []);
  }
});

test('reveal leaves an already visible control and horizontal reading position unchanged', () => {
  const f = geometry(400, 120, 0); f.control.focus({ preventScroll: true });
  navigation.revealRoutineControl(f.scroller as unknown as HTMLElement, f.control as unknown as HTMLElement);
  assert.equal(f.scroller.scrollTop, 0); assert.equal(f.scroller.scrollLeft, 17);
});
test('reveal never scrolls for a hidden, inert, disabled, detached, foreign or no-longer-focused control', () => {
  for (const unavailable of ['hidden', 'inert', 'disabled', 'detached', 'foreign', 'moved', 'zero-height'] as const) {
    const f = geometry(400, 140, 700); f.control.focus({ preventScroll: true });
    if (unavailable === 'hidden' || unavailable === 'inert') f.control.closest = () => ({});
    if (unavailable === 'disabled') f.control.matches = () => true;
    if (unavailable === 'detached') f.control.isConnected = false;
    if (unavailable === 'foreign') f.scroller.contains = () => false;
    if (unavailable === 'moved') f.doc.activeElement = {};
    if (unavailable === 'zero-height') f.scroller.clientHeight = 0;
    navigation.revealRoutineControl(f.scroller as unknown as HTMLElement, f.control as unknown as HTMLElement);
    assert.equal(f.scroller.scrollTop, 700, unavailable);
  }
});

test('returning to runs cannot replay an earlier saved-routine heading reveal over the restored launcher', () => {
  let routineCallback = '';
  function find(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(tree) === 'useEffect' && node.arguments[0]?.getText(tree).includes('routineView.targetId') && node.arguments[0]?.getText(tree).includes('scrollIntoView')) routineCallback = node.arguments[0].getText(tree);
    ts.forEachChild(node, find);
  }
  find(tree); assert.ok(routineCallback);
  let reveals = 0;
  const page = { items: [], next: null }, revealedRoutinePage = { current: null };
  const run = (tab: string, currentPage = page) => {
    const ports = { routineView: { targetId: 'exact-routine', page: currentPage }, tab, revealedRoutinePage,
      panel: { current: { querySelector: () => ({ scrollIntoView: () => { reveals++; } }) } } };
    new Function(...Object.keys(ports), ts.transpileModule('const effect = ' + routineCallback + ';effect();', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(...Object.values(ports));
  };
  run('routines'); assert.equal(reveals, 1, 'initial saved navigation still reveals its routine');
  run('tasks'); run('routines');
  assert.equal(reveals, 1, 'same saved page on return must leave the focused occurrence in view');
  run('routines', { ...page }); assert.equal(reveals, 2, 'a genuinely new saved lookup can reveal the same routine again');
});
