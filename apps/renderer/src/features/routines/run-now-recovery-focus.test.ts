import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { captureActionSource } from '../actions/action-source.js';

// Execute the production capture/layout code from RunNowRecovery with modeled event
// targets and refs. Real DOM focus, scrolling and Electron remain host validation.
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
    isConnected = true;
    focus(options?: unknown) { doc.activeElement = this; transfers.push({ node: this, options }); }
    blur() { doc.activeElement = doc.body; this.dispatchEvent(new Event('blur')); }
  }
  const origin = new Control(), target = new Control(); doc.activeElement = origin;
  const ports = {
    focus: { current: null as unknown }, document: doc, HTMLElement: Control,
    captureActionSource: (node: HTMLElement | null) => captureActionSource(node, () => null, doc as unknown as Document),
    blocked: false,
    root: { current: { closest: () => ({}), querySelector: () => target } },
    revealRoutineControl: (...args: unknown[]) => reveals.push(args),
  };
  const compile = (code: string) => new Function(...Object.keys(ports), ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(...Object.values(ports));
  return { doc, ports, origin, transfers, reveals,
    capture: () => compile(captureCode + ';captureFocus(document.activeElement);'),
    commit: () => compile(`const effect=()=>{${effectCode}};effect();`) };
}
for (const phase of ['accepted', 'absent'] as const) test(`direct blur of a mounted recovery control suppresses ${phase} completion focus and reveal`, () => {
  const f = fixture(); f.capture(); assert.ok(f.ports.focus.current);
  f.origin.blur(); assert.equal(f.doc.activeElement, f.doc.body);
  f.ports.blocked = false; f.commit();
  assert.equal(f.transfers.length, 0); assert.equal(f.reveals.length, 0); assert.equal(f.doc.activeElement, f.doc.body);
  f.commit(); assert.equal(f.transfers.length, 0, 'ordinary commits cannot replay retired focus');
});
