import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { setImmediate as turn } from 'node:timers/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import type { InboxItem, TaskResult } from '@wivyn/contracts';
import { Inbox } from './Inbox.js';
import { createInboxSelection } from './result-selection.js';
import type { ResultLookupState } from '../tasks/result-lookup.js';

// Execute the production parent connection effect with the real selection/result
// controllers. Native mounted Find/focus/reading coverage stays in the two specs
// that reported the disconnect regression; this is not DOM/Electron evidence.
const text = readFileSync(new URL('../../ProactivePanel.tsx', import.meta.url), 'utf8');
const tree = ts.createSourceFile('ProactivePanel.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let connectionEffect = '';
function visit(node: ts.Node) {
  if (ts.isCallExpression(node) && node.expression.getText(tree) === 'useEffect' && node.arguments[0] && ts.isArrowFunction(node.arguments[0])) {
    const body = node.arguments[0].body.getText(tree);
    if (body.includes('if (!connected)') && body.includes('inboxPages.invalidateReads()')) connectionEffect = node.arguments[0].getText(tree);
  }
  ts.forEachChild(node, visit);
}
visit(tree); assert.ok(connectionEffect);
const js = ts.transpileModule('const effect = ' + connectionEffect, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
const item = (id: string): InboxItem => ({ itemId: id, eventId: id, conversationId: 'B', taskId: 'task-' + id, routineId: null, target: { kind: 'result', resultId: id }, createdAt: '2026-10-19T00:00:00.000Z', read: false, hidden: false });
const report = (id: string): TaskResult => ({ resultId: id, conversationId: 'B', taskId: 'task-' + id, requestId: id, routineId: null, occurrenceId: null, answer: 'Saved report ' + id, sources: [], sourcesKnown: true, committedAt: null });
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject };
}
function fixture(stage?: 'item' | 'result') {
  const heldItem = deferred<InboxItem>(), heldResult = deferred<TaskResult>();
  const selections: (InboxItem | null)[] = [], states: ResultLookupState[] = [], reads: string[] = [];
  const inboxSelection = createInboxSelection({ inboxItem: async ({ itemId }) => { reads.push('item:' + itemId); return stage === 'item' && itemId === 'new' ? heldItem.promise : item(itemId); }, result: async ({ resultId }) => { reads.push('result:' + resultId); return stage === 'result' && resultId === 'new' ? heldResult.promise : report(resultId); } }, value => selections.push(value), value => states.push(value));
  let disposed = 0, invalidatedPages = 0;
  const navigationGeneration = { current: 1 }, navigationPending = { current: null as number | null };
  return { inboxSelection, heldItem, heldResult, states, selections, reads, navigationGeneration, navigationPending,
    get disposed() { return disposed; }, get invalidatedPages() { return invalidatedPages; },
    connection(connected: boolean) {
      const ports = { connected, inboxSelection, navigationGeneration, navigationPending, navigationSource: { current: { dispose() { disposed++; } } }, failedSource: { current: { source: { dispose() { disposed++; } } } }, inboxPages: { invalidateReads() { invalidatedPages++; } }, routinePages: { connection() {} } };
      new Function(...Object.keys(ports), js + ';effect();')(...Object.values(ports));
    },
  };
}
test('parent disconnect retains the exact confirmed Inbox report without an emission that would remove Find', async () => {
  const f = fixture(); await f.inboxSelection.select('saved');
  const state = f.states.at(-1)!, selected = f.selections.at(-1)!, before = f.states.length;
  assert.equal(state.status, 'ready'); f.connection(false);
  assert.equal(f.states.at(-1), state, 'same confirmed result and ready state keep the answer/Find mounted');
  assert.equal(f.selections.at(-1), selected); assert.equal(f.states.length, before);
  assert.equal(f.navigationGeneration.current, 2); assert.equal(f.navigationPending.current, null);
  assert.equal(f.disposed, 2); assert.equal(f.invalidatedPages, 1);
  const html = renderToStaticMarkup(createElement(Inbox, { items: [selected], selected, result: state.result, resultStatus: state.status, connected: false, busy: false, hidden: false, next: null, onSelect() {}, onReload() {}, onNext() {}, onHidden() {}, onDecide() {}, onNavigate() {}, onReference() {} }));
  assert.match(html, /Saved report saved/); assert.match(html, /Find in result/);
  assert.match(html, /disabled=""[^>]*>Mark read/); assert.match(html, /disabled=""[^>]*>Open task result/);
  f.connection(true); assert.equal(f.states.length, before); assert.deepEqual(f.reads, ['item:saved', 'result:saved'], 'disconnect/reconnect do not read or replay anything');
  const explicit = f.inboxSelection.select('saved'); assert.deepEqual(f.states.at(-1), { status: 'loading', result: null });
  await explicit; assert.equal(f.states.at(-1)?.status, 'ready'); assert.deepEqual(f.reads, ['item:saved', 'result:saved', 'item:saved', 'result:saved']);
});
for (const stage of ['item', 'result'] as const) for (const failure of [false, true]) test(`disconnect fences pending ${stage} ${failure ? 'failure' : 'success'} without resurrecting a previous report`, async () => {
  const f = fixture(stage); await f.inboxSelection.select('saved'); assert.equal(f.states.at(-1)?.status, 'ready');
  const pending = f.inboxSelection.select('new'); await turn(); f.navigationPending.current = 1;
  assert.deepEqual(f.states.at(-1), { status: 'loading', result: null }); f.connection(false);
  assert.deepEqual(f.states.at(-1), { status: 'unavailable', result: null }, 'unresolved content cannot be retained as confirmed or left loading');
  const emissions = f.states.length, selections = f.selections.length, reads = [...f.reads];
  if (stage === 'item') { if (failure) f.heldItem.reject(new Error('private diagnostic')); else f.heldItem.resolve(item('new')); }
  else if (failure) f.heldResult.reject(new Error('private diagnostic')); else f.heldResult.resolve(report('new'));
  assert.equal(await pending, null); assert.equal(f.states.length, emissions); assert.equal(f.selections.length, selections);
  assert.deepEqual(f.reads, reads); assert.equal(f.navigationPending.current, null);
  f.connection(true); assert.equal(f.states.length, emissions); assert.deepEqual(f.reads, reads);
});

test('suspending a non-result saved update preserves metadata without inventing an unavailable report', async () => {
  const targets: InboxItem['target'][] = [{ kind: 'action_approval', proposalId: 'proposal' }, { kind: 'routine_proposal', proposalId: 'proposal' }, { kind: 'attention', taskId: 'task' }, { kind: 'routine', routineId: 'routine' }];
  for (const target of targets) {
    const saved = { ...item('saved'), target }, states: ResultLookupState[] = [];
    const selection = createInboxSelection({ inboxItem: async () => saved, result: async () => { throw new Error('unexpected result read'); } }, () => {}, value => states.push(value));
    await selection.select('saved'); const before = states.length; selection.suspend();
    assert.deepEqual(states.at(-1), { status: 'idle', result: null }, target.kind);
    assert.equal(states.length, before, 'there is no unresolved report to replace');
  }
});
