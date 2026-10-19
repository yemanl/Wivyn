import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { createElement } from 'react';
import type { ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { InboxItem, TaskResult } from '@wivyn/contracts';
import { createResultLookup } from './result-lookup.js';
import type { ResultLookupState } from './result-lookup.js';
import { createInboxSelection } from '../inbox/result-selection.js';
import { createTaskReportMemory, createProactiveReportMemory, restoreTaskReport, restoreInboxReport } from './report-memory.js';
import { ResultAnswer } from './ResultAnswer.js';

const id = '00000000-0000-4000-8000-000000000001';
const report: TaskResult = { resultId: id, taskId: id, conversationId: id, requestId: id, routineId: null, occurrenceId: null, answer: 'needle first\nneedle second', committedAt: null, sources: [], sourcesKnown: false };
const item: InboxItem = { itemId: id, eventId: id, conversationId: id, taskId: id, routineId: null, target: { kind: 'result', resultId: id }, read: false, hidden: false, createdAt: '2026-10-19T00:00:00.000Z' };
function cleanup(file: string, marker: string, ports: Record<string, unknown>) {
  const text = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); let code = '';
  function visit(node: ts.Node) {
    if (ts.isReturnStatement(node) && node.expression && ts.isArrowFunction(node.expression) && node.expression.getText(tree).includes(marker)) code = node.expression.getText(tree);
    ts.forEachChild(node, visit);
  }
  visit(tree); assert.ok(code);
  new Function(...Object.keys(ports), ts.transpileModule(`const dispose = ${code}; dispose();`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(...Object.values(ports));
}
test('ordinary Back task cleanup fences reads without erasing the confirmed report', async () => {
  const saved: { value: ResultLookupState } = { value: { status: 'idle', result: null } };
  const resultLookup = createResultLookup(async () => report, value => { saved.value = value; });
  await resultLookup.load({ resultId: id }); assert.equal(saved.value.result, report);
  cleanup('TaskWorkspace.tsx', 'clearTimeout(timer)', { alive: { current: true }, revision: { current: 0 }, resultLookup, timer: undefined, clearTimeout });
  assert.equal(saved.value.result, report, 'Back must preserve confirmed report for source reopening');
});
test('ordinary Back Inbox cleanup fences reads without erasing the confirmed selected report', async () => {
  const saved: { value: ResultLookupState } = { value: { status: 'idle', result: null } };
  const inboxSelection = createInboxSelection({ inboxItem: async () => item, result: async () => report }, () => {}, value => { saved.value = value; });
  await inboxSelection.select(id); assert.equal(saved.value.result, report);
  cleanup('ProactivePanel.tsx', 'clearTimeout(timer)', { routineRunSource: { current: null }, pendingRunFocus: { current: null }, alive: { current: true }, stopped: false, navigationGeneration: { current: 0 }, navigationPending: { current: null }, navigationSource: { current: null }, failedSource: { current: null }, inboxPages: { dispose() {} }, routinePages: { dispose() {} }, inboxSelection, timer: undefined, clearTimeout, onLocked() {} });
  assert.equal(saved.value.result, report, 'Back must preserve Inbox report for source reopening');
});
test('a remounted report restores its saved Find query and exact occurrence', () => {
  const reading = { current: { resultId: id, open: true, query: 'needle', occurrence: 1, top: 72, left: 0 } };
  const Component = ResultAnswer as ComponentType<{ result: TaskResult; reading: typeof reading }>;
  const html = renderToStaticMarkup(createElement(Component, { result: report, reading }));
  assert.match(html, /Find saved result text/); assert.match(html, />needle<\/textarea>/); assert.match(html, /2 of 2/);
  assert.match(html, /data-result-offset="13" data-active="true"/);
});

test('saved task presentation restores only in the exact source/navigation scope and does not reload', () => {
  const memory = createTaskReportMemory(); memory.scope = 'A/source-B/saved-T1/1'; memory.lookup = { status: 'ready', result: report };
  memory.reading.current = { resultId: id, open: true, query: 'needle', occurrence: 1, top: 72, left: 0 };
  const state = restoreTaskReport(memory, memory.scope, id);
  assert.equal(state.result, report); assert.equal(memory.reading.current?.occurrence, 1);
  restoreTaskReport(memory, 'A/source-B/saved-T1/2', id);
  assert.deepEqual(memory.lookup, { status: 'idle', result: null }); assert.equal(memory.reading.current, null, 'genuinely later saved navigation resets old presentation');
  memory.lookup = { status: 'ready', result: report }; restoreTaskReport(memory, memory.scope, 'another-origin');
  assert.equal(memory.lookup.result, null, 'a report cannot cross source ownership');
});
test('Inbox restoration requires the exact saved item/result/task/origin binding', () => {
  const memory = createProactiveReportMemory(); memory.selected = item; memory.lookup = { status: 'ready', result: report };
  assert.equal(restoreInboxReport(memory).result, report);
  memory.selected = { ...item, taskId: 'different-task' };
  assert.deepEqual(restoreInboxReport(memory), { status: 'unavailable', result: null });
});
for (const failure of [false, true]) test(`Back disposes an unresolved task ${failure ? 'failure' : 'success'} without overwriting a reopened source`, async () => {
  const memory = createTaskReportMemory();
  let resolve!: (r: TaskResult) => void, reject!: (e: Error) => void;
  const held = new Promise<TaskResult>((yes, no) => { resolve = yes; reject = no; });
  const old = createResultLookup(async () => held, value => { memory.lookup = value; });
  const pending = old.load({ resultId: id }); old.dispose();
  const state = () => memory.lookup;
  assert.deepEqual(memory.lookup, { status: 'unavailable', result: null }, 'unresolved work is never restored as confirmed');
  const newer = { ...report, resultId: 'new-result', answer: 'new exact report' };
  const current = createResultLookup(async () => newer, value => { memory.lookup = value; }); await current.load({ resultId: newer.resultId });
  if (failure) reject(new Error('private old failure')); else resolve(report); await pending;
  assert.equal(state().result, newer); await old.load({ resultId: id }); assert.equal(state().result, newer);
});
for (const failure of [false, true]) test(`Back disposes an unresolved Inbox ${failure ? 'failure' : 'success'} without changing a newer selected report`, async () => {
  const memory = createProactiveReportMemory();
  let resolve!: (r: InboxItem) => void, reject!: (e: Error) => void;
  const held = new Promise<InboxItem>((yes, no) => { resolve = yes; reject = no; });
  const old = createInboxSelection({ inboxItem: async () => held, result: async () => report }, value => { memory.selected = value; }, value => { memory.lookup = value; });
  const pending = old.select(id); old.dispose();
  const newer = { ...report, resultId: 'new-result' }, newerItem: InboxItem = { ...item, itemId: 'new-item', target: { kind: 'result', resultId: newer.resultId } };
  const current = createInboxSelection({ inboxItem: async () => newerItem, result: async () => newer }, value => { memory.selected = value; }, value => { memory.lookup = value; });
  await current.select(newerItem.itemId);
  if (failure) reject(new Error('private old failure')); else resolve(item); await pending;
  assert.equal(memory.selected, newerItem); assert.equal(memory.lookup.result, newer);
});
test('restored Find remains closed for another result identity and new window memories start empty', () => {
  const reading = { current: { resultId: 'other-report', open: true, query: 'needle', occurrence: 1, top: 72, left: 0 } };
  const html = renderToStaticMarkup(createElement(ResultAnswer, { result: report, reading }));
  assert.doesNotMatch(html, /<textarea|<mark/); assert.match(html, /aria-expanded="false"/);
  assert.equal(createTaskReportMemory().lookup.result, null); assert.equal(createProactiveReportMemory().selected, null);
});

test('production saved-target effect consumes restoration once, then fences genuinely newer navigation', () => {
  const source = readFileSync(new URL('../../TaskWorkspace.tsx', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('TaskWorkspace.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); let code = '';
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(tree) === 'useEffect' && node.arguments[0]?.getText(tree).includes('resultLookup.invalidate()') && node.arguments[0]?.getText(tree).includes('openedTargetResult.current')) code = node.arguments[0].getText(tree);
    ts.forEachChild(node, visit);
  }
  visit(tree); assert.ok(code);
  let resets = 0, deferrals = 0;
  const memory = createTaskReportMemory(), restoredReport = { current: true }, openedTargetResult: { current: unknown } = { current: 'old deferred opening' };
  const resultLookup = { invalidate() { resets++; }, defer() { deferrals++; return 'fresh deferred opening'; } };
  const run = (reportScope: string) => new Function('reportMemory', 'reportScope', 'restoredReport', 'openedTargetResult', 'resultLookup', ts.transpileModule(`const effect = ${code}; effect();`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(memory, reportScope, restoredReport, openedTargetResult, resultLookup);
  run('same saved destination'); assert.equal(resets, 0); assert.equal(deferrals, 0); assert.equal(openedTargetResult.current, null);
  run('genuinely later saved destination'); assert.equal(resets, 1); assert.equal(deferrals, 1); assert.equal(openedTargetResult.current, 'fresh deferred opening');
});

test('confirming a distinct task preserves the restored completed report and Find while its failed row has no result', async () => {
  const memory = createTaskReportMemory(); memory.scope = 'ordinary-task-tab';
  const resultLookup = createResultLookup(async () => report, value => { memory.lookup = value; });
  await resultLookup.load({ resultId: report.resultId });
  memory.reading.current = { resultId: report.resultId, open: true, query: 'needle', occurrence: 1, top: 72, left: 0 };
  cleanup('TaskWorkspace.tsx', 'clearTimeout(timer)', { alive: { current: true }, revision: { current: 0 }, resultLookup, timer: undefined, clearTimeout });
  restoreTaskReport(memory, memory.scope, report.conversationId);
  const source = readFileSync(new URL('../../TaskWorkspace.tsx', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('TaskWorkspace.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); let code = '';
  function visit(node: ts.Node) { if (ts.isFunctionDeclaration(node) && node.name?.text === 'confirm') code = node.getText(tree); ts.forEachChild(node, visit); }
  visit(tree); assert.ok(code);
  const failedId = '00000000-0000-4000-8000-000000000002';
  let confirmations = 0;
  const ports = { admissions: { async confirm(value: { taskId: string }) { assert.equal(value.taskId, failedId); confirmations++; } }, recovery: null, retry: { current: null }, drafts: new Map(), alive: { current: true }, conversationId: id, setAttempt() {}, setContent() {}, configuration: { begin() {}, async refresh() {} } };
  const confirm = new Function(...Object.keys(ports), ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText + ';return confirm;')(...Object.values(ports));
  await confirm({ taskId: failedId, conversationId: id, content: 'Distinct task that subsequently fails' });
  assert.equal(confirmations, 1); assert.equal(memory.lookup.result, report); assert.equal(memory.reading.current?.query, 'needle');
  // Synthetic failed projection tests presentation only. The Electron case
  // independently asserts the real Engine task has resultId=null and answer=null.
  const failed: import('@wivyn/contracts').TaskSummary = { taskId: failedId, conversationId: id, requestId: failedId, preview: 'Distinct failed task', status: 'failed', reason: 'provider_unavailable', cancelRequested: false, resultId: null, archived: false, attentionClosedAt: null, retryOf: null, createdAt: null, settledAt: null, execution: null };
  const { PagedTaskCenter, TaskResultView } = await import('./TaskHistory.js');
  const history = renderToStaticMarkup(createElement(PagedTaskCenter, { page: { items: [failed], next: null }, archived: false, detail: null, busy: false, onNext() {}, onReload() {}, onArchivedChange() {}, onDetail() {}, onArchive() {}, onCancel() {}, onCloseAttention() {}, onRetry() {}, onResult() {} }));
  assert.match(history, /Status: failed/); assert.doesNotMatch(history, /View committed result|Find in result|Scrollable committed answer/);
  const html = renderToStaticMarkup(createElement(TaskResultView, { result: memory.lookup.result!, reading: memory.reading, busy: false, onReference() {} }));
  assert.match(html, new RegExp(`data-result-id="${report.resultId}"`)); assert.match(html, /2 of 2/); assert.match(html, />needle<\/textarea>/);
  assert.ok(!html.includes(failedId), 'the displayed report remains bound to the completed task');
});
