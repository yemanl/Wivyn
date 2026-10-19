import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { setImmediate as turn } from 'node:timers/promises';
import ts from 'typescript';
import type { TaskBinding, TaskLifecycle, TaskResult } from '@wivyn/contracts';
import { createAttentionSession, createTaskDetail } from './attention-controller.js';
import { createResultLookup } from './result-lookup.js';
import { createTaskReportMemory } from './report-memory.js';
import type { ResultLookupState } from './result-lookup.js';

// Execute the production saved-target effects and history callback with the real
// detail/result controllers. This models React effect commits, not a DOM or Electron.
const source = readFileSync(new URL('../../TaskWorkspace.tsx', import.meta.url), 'utf8');
const tree = ts.createSourceFile('TaskWorkspace.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let automatic = '', reset = '', explicit = '';
function visit(node: ts.Node) {
  if (ts.isCallExpression(node) && node.expression.getText(tree) === 'useEffect' && node.arguments[0] && ts.isArrowFunction(node.arguments[0])) {
    const body = node.arguments[0].body.getText(tree);
    if (body.includes('detail.task.taskId') && body.includes('detail.resultId')) automatic = node.arguments[0].getText(tree);
    if (body.includes('openedTargetResult.current') && body.includes('resultLookup.invalidate()')) reset = node.arguments[0].getText(tree);
  }
  if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(tree) === 'PagedTaskCenter') {
    const prop = node.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.getText(tree) === 'onResult');
    if (prop && ts.isJsxAttribute(prop) && prop.initializer && ts.isJsxExpression(prop.initializer)) explicit = prop.initializer.expression!.getText(tree);
  }
  ts.forEachChild(node, visit);
}
visit(tree); assert.ok(automatic && reset && explicit);
function invoke(code: string, ports: Record<string, unknown>, ...args: unknown[]) {
  const js = ts.transpileModule('const handler = ' + code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  return new Function(...Object.keys(ports), js + ';return handler;')(...Object.values(ports))(...args);
}
const origin = '00000000-0000-4000-8000-000000000010';
const task = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const reportId = (n: number) => task(n + 100);
const binding = (n: number): TaskBinding => ({ conversationId: origin, taskId: task(n) });
const report = (n: number): TaskResult => ({ resultId: reportId(n), taskId: task(n), conversationId: origin, requestId: task(n), answer: `Report ${n}`, committedAt: null, sources: [{ kind: 'action', proposalId: task(n + 200) }], sourcesKnown: true, routineId: null, occurrenceId: null });
const detail = (n: number): TaskLifecycle => ({ task: { schemaVersion: 1, taskId: task(n), conversationId: origin, requestId: task(n), content: `Task ${n}`, status: 'completed', reason: 'none', cancelRequested: false, answer: `Report ${n}` }, resultId: reportId(n), archived: false, attentionClosedAt: null, retryOf: null, createdAt: null, settledAt: null, execution: null });
function fixture(failOld: boolean, holdResult = false) {
  let releaseDetail!: (value: TaskLifecycle) => void;
  const heldDetail = new Promise<TaskLifecycle>(resolve => { releaseDetail = resolve; });
  let releaseResult!: (value: TaskResult) => void, rejectResult!: (reason: Error) => void;
  const heldResult = new Promise<TaskResult>((resolve, reject) => { releaseResult = resolve; rejectResult = reject; });
  let target = binding(1); const states: ResultLookupState[] = [], reads: string[] = [];
  const session = createAttentionSession({ closeAttention: async () => { throw new Error('unexpected mutation'); } });
  const details = createTaskDetail({ task: async input => input.taskId === task(1) ? heldDetail : detail(3) }, session, () => {});
  const resultLookup = createResultLookup(async id => {
    reads.push(id);
    if (id === reportId(1)) { if (holdResult) return heldResult; if (failOld) throw new Error('private old-result failure'); return report(1); }
    return id === reportId(2) ? report(2) : report(3);
  }, state => states.push(state));
  const openedTargetResult = { current: null as unknown };
  const reportMemory = createTaskReportMemory(), restoredReport = { current: false }; const reportScope = ''; 
  const ports = () => ({ reportMemory, restoredReport, reportScope, connected: true, locked: false, onNavigate: undefined, target, detailController: details, detailState: details.state(), detail: details.state().detail, resultLookup, openedTargetResult, run: (fn: () => Promise<void>) => fn() });
  return {
    details, resultLookup, states, reads, releaseDetail, releaseResult, rejectResult,
    reset() { invoke(reset, ports()); }, automatic() { invoke(automatic, ports()); },
    explicit() { invoke(explicit, ports(), reportId(2), binding(2)); },
    changeTarget() { target = binding(3); invoke(reset, ports()); },
  };
}
for (const failOld of [false, true]) test(`late saved detail cannot ${failOld ? 'clear' : 'replace'} a newer explicit result`, async () => {
  const f = fixture(failOld); f.reset(); const old = f.details.select(binding(1));
  f.explicit(); await turn(); assert.equal(f.states.at(-1)?.result?.resultId, reportId(2));
  const before = f.states.length;
  f.releaseDetail(detail(1)); await old; f.automatic(); await turn();
  assert.equal(f.states.at(-1)?.result?.resultId, reportId(2));
  assert.equal(f.states.length, before, 'no loading/null emission that would unmount Find or its launcher');
  assert.deepEqual(f.reads, [reportId(2)], 'the superseded automatic read never starts'); f.details.dispose();
});
for (const failOld of [false, true]) test(`an already-started automatic ${failOld ? 'failure' : 'success'} remains fenced by explicit selection`, async () => {
  const f = fixture(failOld, true); f.reset(); const old = f.details.select(binding(1)); f.releaseDetail(detail(1)); await old;
  f.automatic(); await turn(); assert.deepEqual(f.reads, [reportId(1)]);
  f.explicit(); await turn(); const before = f.states.length;
  if (failOld) f.rejectResult(new Error('private old-result failure')); else f.releaseResult(report(1));
  await turn(); f.automatic(); await turn();
  assert.equal(f.states.at(-1)?.result?.resultId, reportId(2)); assert.equal(f.states.length, before);
  assert.deepEqual(f.reads, [reportId(1), reportId(2)]); f.details.dispose();
});
test('intentional new saved-target navigation re-enables its own automatic result opening', async () => {
  const f = fixture(false); f.reset(); const old = f.details.select(binding(1)); f.explicit(); await turn();
  f.releaseDetail(detail(1)); await old; f.automatic(); await turn(); assert.deepEqual(f.reads, [reportId(2)]);
  f.changeTarget(); assert.deepEqual(f.states.at(-1), { status: 'idle', result: null });
  await f.details.select(binding(3)); f.automatic(); await turn(); f.automatic(); await turn();
  assert.equal(f.states.at(-1)?.result?.resultId, reportId(3)); assert.deepEqual(f.reads, [reportId(2), reportId(3)]); f.details.dispose();
});
