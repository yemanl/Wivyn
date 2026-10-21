import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { captureActionSource } from '../actions/action-source.js';
import { createRepairSession, createRoutineRepair } from './repair-controller.js';
import { RevisionRecovery } from './RevisionRecovery.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Routine } from '@wivyn/contracts';
import { randomUUID } from 'node:crypto';

// Execute production capture/layout code with modeled event targets and refs.
// Actual DOM focus, scrolling and Electron remain separate host validation.
const source = ts.createSourceFile('RevisionRecovery.tsx', readFileSync(new URL('./RevisionRecovery.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let captureCode = '', effectCode = '';
function visit(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'capture') captureCode = node.getText(source);
  if (ts.isCallExpression(node) && node.expression.getText(source) === 'useLayoutEffect' && node.arguments[0]?.getText(source).includes('const pending = focus.current')) effectCode = node.arguments[0].getText(source);
  ts.forEachChild(node, visit);
}
visit(source); assert.ok(captureCode); assert.ok(effectCode);
function fixture() {
  const doc = new EventTarget() as EventTarget & { activeElement: object; body: object };
  doc.body = {}; const transfers: unknown[] = [], reveals: unknown[] = [];
  class Control extends EventTarget {
    isConnected = true;
    focus(options?: unknown) { doc.activeElement = this; transfers.push(options); }
    blur() { doc.activeElement = doc.body; this.dispatchEvent(new Event('blur')); }
  }
  const origin = new Control(), target = new Control(); doc.activeElement = origin;
  const ports = {
    focus: { current: null as unknown }, document: doc, HTMLElement: Control,
    captureActionSource: (node: HTMLElement | null) => captureActionSource(node, () => null, doc as unknown as Document),
    connected: true, disabled: false, state: { inspection: { status: 'loading' } },
    root: { current: { closest: () => ({}), parentElement: { querySelector: () => target }, querySelector: () => target } },
    revealRoutineControl: (...args: unknown[]) => reveals.push(args),
  };
  const compile = (code: string) => new Function(...Object.keys(ports), ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(...Object.values(ports));
  const capture = (kind: string) => compile(captureCode + `;capture('${kind}');`);
  const commit = () => compile(`const effect=${effectCode};effect();`);
  return { doc, ports, origin, target, transfers, reveals, capture, commit };
}
for (const status of ['ready', 'unavailable']) test(`direct blur of mounted Inspect suppresses ${status} completion focus and reveal`, () => {
  const f = fixture(); f.capture('inspect'); f.commit(); assert.ok(f.ports.focus.current);
  f.origin.blur(); assert.equal(f.doc.activeElement, f.doc.body);
  f.ports.state.inspection.status = status; f.commit();
  assert.equal(f.transfers.length, 0); assert.equal(f.reveals.length, 0); assert.equal(f.doc.activeElement, f.doc.body);
  f.commit(); assert.equal(f.transfers.length, 0, 'ordinary commits cannot replay retired focus');
});
for (const kind of ['cancel', 'adopt']) test(`${kind} removal still transfers intentional focus after enabled render`, () => {
  const f = fixture(); f.capture(kind); f.origin.isConnected = false; f.origin.blur();
  f.ports.disabled = true; f.ports.state.inspection.status = 'idle'; f.commit(); assert.equal(f.transfers.length, 0);
  f.ports.disabled = false; f.commit(); assert.deepEqual(f.transfers, [{ preventScroll: true }]); assert.equal(f.reveals.length, 1);
  f.commit(); assert.equal(f.transfers.length, 1);
});

test('ready inspection candidate disconnect removes adoption without changing the complete draft or issuing work', async () => {
  const routine: Routine = { routineId: randomUUID(), conversationId: randomUUID(), revision: 1, status: 'active', title: 'Saved title', content: 'Saved instructions', schedule: { kind: 'weekly', zone: 'UTC', time: '14:05', weekdays: [2, 6] }, capabilities: [{ id: randomUUID(), label: '<Exact saved pair>' }], budget: { modelRequests: 3, toolCalls: 0, durationMs: 123457 }, confirmedAt: '2026-10-21T00:00:00.000Z', nextAt: null };
  let reads = 0, writes = 0; const session = createRepairSession();
  const repair = createRoutineRepair({ async capabilities() { return routine.capabilities; }, async propose() { writes++; throw new Error('conflict'); }, async proposal() { throw new Error(); }, async routine() { reads++; return { ...routine, revision: 2, status: 'paused' as const }; } }, session, () => {});
  repair.open(routine); await repair.refresh(); repair.change({ ...session.draft()!.value, title: '<Edited title>', content: 'Retained instructions', schedule: { kind: 'daily', zone: 'Asia/Tokyo', time: '09:15' } });
  await assert.rejects(repair.review()!.execute(), /conflict/); repair.field('toolCalls', ''); repair.field('durationMs', '1e3');
  await repair.inspectRevision(); assert.equal(repair.canAdoptRevision(), true);
  const before = structuredClone(session.draft());
  repair.connection(false);
  assert.equal(repair.state().inspection.status, 'idle'); assert.equal(repair.state().inspection.current, null); assert.equal(repair.adoptRevision(), false); assert.deepEqual(session.draft(), before);
  const html = renderToStaticMarkup(createElement(RevisionRecovery, { controller: repair, state: repair.state(), disabled: false, connected: false }));
  assert.ok(!html.includes('Inspected current saved plan')); assert.ok(!html.includes('Prepare retained edits against revision'));
  assert.match(html, /data-inspect-revision=""[^>]*disabled=""/);
  repair.connection(true); assert.equal(repair.adoptRevision(), false); assert.equal(reads, 1); assert.equal(writes, 1); assert.deepEqual(session.draft(), before);
  repair.dispose();
});
