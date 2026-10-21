import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { InboxItem } from '@wivyn/contracts';
import { ProactiveErrorSchema } from '@wivyn/contracts';
import { Inbox } from './Inbox.js';
import { createInboxSelection } from './result-selection.js';
import { createRepairSession } from '../routines/repair-controller.js';

// Execute the mounted route's actual parent callback/handlers and selection
// controller. DOM focus behavior stays in the unchanged Electron journeys.
const panel = ts.createSourceFile('ProactivePanel.tsx', readFileSync(new URL('../../ProactivePanel.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const functions = new Map<string, string>(); let activate = '';
function visit(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node.getText(panel));
  if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(panel) === 'Inbox') {
    const attr = node.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.getText(panel) === 'onNavigate');
    if (attr && ts.isJsxAttribute(attr) && attr.initializer && ts.isJsxExpression(attr.initializer)) activate = attr.initializer.expression!.getText(panel);
  }
  ts.forEachChild(node, visit);
}
visit(panel); assert.ok(activate);
const safeFailure = 'Could not open saved destination. Refresh authoritative Engine state.';
async function failedSavedOpen() {
  let reject!: (e: Error) => void;
  const held = new Promise<InboxItem>((_resolve, no) => { reject = no; });
  let error = '', busy = false, actionOpens = 0;
  const errors: string[] = [], selected: (InboxItem | null)[] = [], locks: boolean[] = [];
  const repairSession = createRepairSession(), pendingWrites = new Map();
  const item: InboxItem = { itemId: '00000000-0000-4000-8000-000000000001', eventId: '00000000-0000-4000-8000-000000000002', conversationId: '00000000-0000-4000-8000-000000000003', taskId: null, routineId: null, target: { kind: 'action_approval', proposalId: '00000000-0000-4000-8000-000000000004' }, createdAt: '2026-10-19T00:00:00.000Z', read: false, hidden: false };
  const source = { dispose() {}, restoreFailure() {} };
  const ports = { ProactiveErrorSchema, connected: true, mutating: { current: false }, alive: { current: true }, connection: { current: true }, navigationGeneration: { current: 0 }, proposalGeneration: { current: 0 }, navigationPending: { current: null }, navigationSource: { current: null }, failedSource: { current: null as null | { source: typeof source } }, repairFocus: { current: null }, repair: { invalidatePresentation() {} }, expiredReview: { invalidate() {} },
    inboxSelection: createInboxSelection({ inboxItem: () => held, result: async () => { throw new Error('Unexpected report read'); } }, value => selected.push(value), () => {}),
    captureInboxSource: () => source, repairSession, pendingWrites, routineWrites: new Set(), proposalWrites: new Set(), settledRefreshes: new WeakMap(), runningOperations: new WeakSet(), pending: { current: null }, conversationId: item.conversationId,
    setBusy(value: boolean) { busy = value; }, setError(value: string) { error = value; errors.push(value); }, onLocked: (value: boolean) => locks.push(value), onAction: () => { actionOpens++; },
  };
  const code = ['run', 'navigate'].map(name => { assert.ok(functions.has(name)); return functions.get(name); }).join('\n') + ';return (' + activate + ');';
  const open = new Function(...Object.keys(ports), ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText)(...Object.values(ports)) as (item: InboxItem) => void;
  open(item); assert.equal(busy, true); assert.equal(ports.mutating.current, true); assert.deepEqual(selected, [null]);
  reject(new Error('private raw failure')); await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(error, safeFailure); assert.deepEqual(errors, ['', safeFailure]);
  assert.equal(busy, false); assert.equal(ports.mutating.current, false); assert.deepEqual(locks, [true, false]);
  assert.equal(ports.failedSource.current?.source, source, 'navigation retains its explicit focus recovery source');
  assert.equal(actionOpens, 0); assert.equal(pendingWrites.size, 0); assert.equal(repairSession.operation(), null); assert.equal(repairSession.execution(), null);
  const html = renderToStaticMarkup(React.createElement(Inbox, { items: [item], selected: null, result: null, resultStatus: 'unavailable', hidden: false, next: null, busy: false, error,
    onSelect() {}, onReload() {}, onNext() {}, onHidden() {}, onDecide() {}, onNavigate() {}, onReference() {} }));
  assert.ok(html.includes(`<p role="alert">${safeFailure}</p>`)); assert.doesNotMatch(html, /private raw failure|Could not complete the operation/);
  return html;
}

test('held saved Inbox Open preserves its specific safe navigation alert through the outer operation handler', async () => { await failedSavedOpen(); });

// Reuse the literal expectations authored in the two previously failing journeys
// against the real connected handler output, detecting stale generic copy offline.
const spec = ts.createSourceFile('action-navigation.spec.ts', readFileSync(new URL('../../../../../tests/desktop/action-navigation.spec.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const expectations: string[] = [];
function findExpectations(node: ts.Node) {
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ['toContainText', 'toHaveText'].includes(node.expression.name.text)
    && node.expression.expression.getText(spec).startsWith('expect(inbox') && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text.startsWith('Could not ')) expectations.push(node.arguments[0].text);
  ts.forEachChild(node, findExpectations);
}
findExpectations(spec); assert.equal(expectations.length, 2);
for (const [index, expected] of expectations.entries()) test(`Action navigation Electron failure expectation ${index + 1} matches the production saved-destination alert`, async () => {
  const html = await failedSavedOpen();
  assert.ok(html.includes(expected), `Electron assertion expects ${JSON.stringify(expected)}, but the connected saved read renders ${JSON.stringify(safeFailure)}`);
});
