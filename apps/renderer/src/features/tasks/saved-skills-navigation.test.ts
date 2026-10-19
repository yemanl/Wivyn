import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import type { TaskBinding, TaskLifecycle, TaskResult } from '@wivyn/contracts';
import { createTaskReportMemory, createProactiveReportMemory, restoreTaskReport } from './report-memory.js';
import { createResultLookup } from './result-lookup.js';

// Connected production root handoff, restoration and saved-target effects with
// real result lookup. React commits are modeled; native mounted cases are separate.
function source(file: string) {
  const text = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}
const root = source('main.tsx'), workspace = source('TaskWorkspace.tsx');
let handoff = '', scope = '', reset = '', automatic = '';
function rootVisit(node: ts.Node) {
  if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(root) === 'ProactivePanel') {
    for (const p of node.attributes.properties) if (ts.isJsxAttribute(p) && p.name.getText(root) === 'onTaskTarget' && p.initializer && ts.isJsxExpression(p.initializer)) handoff = p.initializer.expression!.getText(root);
  }
  ts.forEachChild(node, rootVisit);
}
function workspaceVisit(node: ts.Node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(workspace) === 'reportScope') scope = node.initializer!.getText(workspace);
  if (ts.isCallExpression(node) && node.expression.getText(workspace) === 'useEffect' && node.arguments[0]) {
    const code = node.arguments[0].getText(workspace);
    if (code.includes('openedTargetResult.current') && code.includes('resultLookup.invalidate()')) reset = code;
    if (code.includes('openedTargetResult.current') && code.includes('detail.resultId')) automatic = code;
  }
  ts.forEachChild(node, workspaceVisit);
}
rootVisit(root); workspaceVisit(workspace); assert.ok(handoff && scope && reset && automatic);
function evaluate(code: string, ports: Record<string, unknown>) {
  return new Function(...Object.keys(ports), ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(...Object.values(ports));
}
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const a = id(1), b = id(2), target: TaskBinding = { conversationId: b, taskId: id(3) };
const t1: TaskResult = { resultId: id(10), ...target, requestId: id(11), answer: 'Exact saved T1 report', routineId: null, occurrenceId: null, committedAt: null, sources: [], sourcesKnown: false };
const t2: TaskResult = { ...t1, taskId: id(4), resultId: id(20), requestId: id(21), answer: 'Distinct T2 report needle needle' };
const detail: TaskLifecycle = { task: { schemaVersion: 1, ...target, requestId: t1.requestId, content: 'Saved T1 instructions', status: 'completed', reason: 'none', answer: t1.answer, cancelRequested: false }, resultId: t1.resultId, archived: false, attentionClosedAt: null, retryOf: null, createdAt: null, settledAt: null, execution: null };
for (const failure of [false, true]) test(`accepted repeated T1 handoff replaces retained Skills T2 with ${failure ? 'safe unavailable state' : 'the exact T1 report'}`, async () => {
  const skills = createTaskReportMemory(), proactive = createProactiveReportMemory();
  const scopePorts = { conversationId: b, target, targetNavigation: 0 };
  const reportScope = evaluate(`return ${scope};`, scopePorts) as string;
  skills.scope = reportScope; skills.lookup = { status: 'ready', result: t2 };
  skills.reading.current = { resultId: t2.resultId, open: true, query: 'needle', occurrence: 1, top: 92, left: 0 };
  // Back alone preserves the explicitly loaded T2 even under saved T1 context.
  assert.equal(restoreTaskReport(skills, reportScope, b).result, t2);
  let saved: Record<string, TaskBinding> = { [a]: target };
  const other = createTaskReportMemory(); other.lookup = { status: 'ready', result: t2 };
  const reportViews = new Map([[a, { skills, proactive }], [id(9), { skills: other, proactive: createProactiveReportMemory() }]]);
  evaluate(`return (${handoff});`, { reportViews, selected: a, setSavedTaskTargets(update: (value: typeof saved) => typeof saved) { saved = update(saved); } })(target);
  const initial = restoreTaskReport(skills, reportScope, b);
  const restoredReport = { current: initial.status === 'ready' };
  const state = () => skills.lookup;
  assert.equal(initial.result, null, 'a newly accepted same-pair navigation must expire cached T2 before Skills remount');
  assert.equal(skills.reading.current, null); assert.equal(other.lookup.result, t2, 'another ordinary destination is untouched');
  assert.deepEqual(saved[a], target);
  let resolve!: (value: TaskResult) => void, reject!: (error: Error) => void;
  const held = new Promise<TaskResult>((yes, no) => { resolve = yes; reject = no; });
  const reads: string[] = [];
  const resultLookup = createResultLookup(async resultId => { reads.push(resultId); return held; }, value => { skills.lookup = value; }, initial);
  const openedTargetResult = { current: null };
  const detailState = { status: 'ready', detail };
  const ports = { ...scopePorts, reportScope, reportMemory: skills, restoredReport, resultLookup, openedTargetResult,
    connected: true, detailState, detail, detailController: { state: () => detailState } };
  evaluate(`(${reset})();`, ports); evaluate(`(${automatic})();`, ports);
  assert.deepEqual(reads, [t1.resultId], 'the production saved-target effect starts the intended fresh T1 lookup');
  assert.equal(state().result, null);
  if (failure) reject(new Error('private fresh lookup failure')); else resolve(t1);
  await new Promise<void>(resolve => setImmediate(resolve));
  if (failure) assert.deepEqual(skills.lookup, { status: 'unavailable', result: null });
  else assert.equal(state().result, t1);
});
