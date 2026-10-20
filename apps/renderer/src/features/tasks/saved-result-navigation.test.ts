import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { setImmediate as turn } from 'node:timers/promises';
import ts from 'typescript';
import type { InboxItem, TaskBinding, TaskLifecycle, TaskResult } from '@wivyn/contracts';
import { createInboxSelection } from '../inbox/result-selection.js';
import { createAttentionSession, createTaskDetail } from './attention-controller.js';
import { createResultLookup, matchesResultTarget } from './result-lookup.js';
import { createTaskReportMemory } from './report-memory.js';
import type { ResultLookupState } from './result-lookup.js';

// Connected production navigation/effects with real read controllers. React
// commits are modeled; the mounted saved-result-notification spec is separate.
function parse(path: string) {
  const text = readFileSync(new URL(path, import.meta.url), 'utf8');
  const tree = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const functions = new Map<string, string>(), props = new Map<string, string>();
  let reset = '', automatic = '';
  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node.getText(tree));
    if (ts.isJsxSelfClosingElement(node) && ['TaskWorkspace', 'PagedTaskCenter'].includes(node.tagName.getText(tree))) {
      for (const prop of node.attributes.properties) if (ts.isJsxAttribute(prop) && prop.initializer && ts.isJsxExpression(prop.initializer) && prop.initializer.expression) props.set(prop.name.getText(tree), prop.initializer.expression.getText(tree));
    }
    if (ts.isCallExpression(node) && node.expression.getText(tree) === 'useEffect' && node.arguments[0] && ts.isArrowFunction(node.arguments[0])) {
      const body = node.arguments[0].body.getText(tree);
      if (body.includes('openedTargetResult.current') && body.includes('resultLookup.invalidate()')) reset = node.arguments[0].getText(tree);
      if (body.includes('detail.task.taskId') && body.includes('detail.resultId')) automatic = node.arguments[0].getText(tree);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree); return { functions, props, reset, automatic };
}
const panel = parse('../../ProactivePanel.tsx'), workspace = parse('../../TaskWorkspace.tsx');
function evaluate(code: string, ports: Record<string, unknown>) {
  const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  return new Function(...Object.keys(ports), js)(...Object.values(ports));
}
const origin = '00000000-0000-4000-8000-000000000010';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const binding = (n: number): TaskBinding => ({ taskId: id(n), conversationId: origin });
const report = (n: number): TaskResult => ({ resultId: id(n + 100), ...binding(n), requestId: id(n), answer: `Report ${n}`, committedAt: null, sources: [], sourcesKnown: false, routineId: null, occurrenceId: null });
const detail = (n: number): TaskLifecycle => ({ task: { schemaVersion: 1, ...binding(n), requestId: id(n), content: `Task ${n}`, status: 'completed', reason: 'none', cancelRequested: false, answer: `Report ${n}` }, resultId: id(n + 100), archived: false, attentionClosedAt: null, retryOf: null, createdAt: null, settledAt: null, execution: null });
type Stage = 'item' | 'selection_result' | 'final_result';
function fixture(stage: Stage, failSource: boolean) {
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  let authorized = 0, hold = true;
  const applied: TaskBinding[] = [], sourceReads: string[] = [], states: ResultLookupState[] = [], inboxStates: ResultLookupState[] = [];
  const item: InboxItem = { itemId: id(400), eventId: id(400), ...binding(1), routineId: null, target: { kind: 'result', resultId: id(101) }, createdAt: '2026-10-19T00:00:00.000Z', read: false, hidden: false };
  const client = {
    inboxItem: async () => { if (hold && stage === 'item') await held; return item; },
    result: async () => { authorized++; if (hold && authorized === (stage === 'selection_result' ? 1 : stage === 'final_result' ? 2 : 0)) await held; return report(1); },
  };
  const inboxSelection = createInboxSelection(client, () => {}, state => inboxStates.push(state));
  const ports = { inboxSelection, client, repair: { invalidatePresentation() {} }, expiredReview: { invalidate() {} }, repairFocus: { current: null }, proposalGeneration: { current: 0 }, navigationGeneration: { current: 0 }, navigationPending: { current: null as number | null }, navigationSource: { current: null }, failedSource: { current: null }, alive: { current: true }, connection: { current: true }, conversationId: origin, taskTargets: new Map(), setTaskTarget: (b: TaskBinding) => applied.push(b), onTaskTarget: undefined, setTaskNavigation: () => {}, setTab: () => {}, setError: () => {}, matchesResultTarget };
  const definitions = ['retireSavedNavigation', 'navigate'].filter(n => panel.functions.has(n)).map(n => panel.functions.get(n)).join('\n');
  const callback = panel.props.get('onNavigate') ?? 'undefined';
  const handlers = evaluate(definitions + `;return { navigate, explicitNavigation: ${callback} };`, ports) as { navigate(id: string): Promise<void>; explicitNavigation?: () => void };
  const session = createAttentionSession({ closeAttention: async () => { throw new Error('unexpected mutation'); } });
  const details = createTaskDetail({ task: async b => detail(b.taskId === id(0) ? 0 : b.taskId === id(2) ? 2 : 1) }, session, () => {});
  const reader = createResultLookup(async resultId => { sourceReads.push(resultId); if (resultId === id(101)) { if (failSource) throw new Error('private downstream failure'); return report(1); } return resultId === id(100) ? report(0) : report(2); }, state => states.push(state));
  let target = binding(0); const openedTargetResult = { current: null as unknown };
  const reportMemory = createTaskReportMemory(), restoredReport = { current: false }; const reportScope = ''; 
  const viewPorts = () => ({ reportMemory, restoredReport, reportScope, resultLookup: reader, openedTargetResult, target, connected: true, locked: false, detailState: details.state(), detail: details.state().detail, onNavigate: handlers.explicitNavigation, detailController: details, run: (fn: () => Promise<void>) => fn() });
  const invoke = (arrow: string, ...args: unknown[]) => { const fn = evaluate('const fn = ' + arrow + ';return fn;', viewPorts()); return fn(...args); };
  return {
    ...handlers, applied, sourceReads, states, inboxStates, details, release,
    async initialize() { invoke(workspace.reset); await details.select(target); invoke(workspace.automatic); await turn(); },
    async explicit() { invoke(workspace.props.get('onResult')!, id(102), binding(2)); await turn(); },
    async explicitDetail() { invoke(workspace.props.get('onDetail')!, binding(2)); await turn(); },
    async commitApplied() { if (applied.length) { target = applied.at(-1)!; invoke(workspace.reset); await details.select(target); invoke(workspace.automatic); await turn(); } },
    stopHolding() { hold = false; },
    async selectInbox() { await inboxSelection.select(item.itemId); },
  };
}
for (const stage of ['item', 'selection_result', 'final_result'] as const) for (const failed of [false, true]) test(`explicit result retires held saved ${stage} before ${failed ? 'failed' : 'successful'} downstream source read`, async () => {
  const f = fixture(stage, failed); await f.initialize(); const older = f.navigate(id(400)); await turn();
  await f.explicit(); assert.equal(f.states.at(-1)?.result?.resultId, id(102)); const count = f.states.length;
  f.release(); await older; await f.commitApplied();
  assert.deepEqual(f.applied, [], 'the older saved destination cannot set taskTarget');
  assert.equal(f.states.at(-1)?.result?.resultId, id(102)); assert.equal(f.states.length, count, 'no report-clearing emission');
  assert.deepEqual(f.sourceReads, [id(100), id(102)]); f.details.dispose();
});
test('a genuinely later saved result still applies after explicit result selection', async () => {
  const f = fixture('item', false); await f.initialize(); await f.explicit(); f.stopHolding();
  await f.navigate(id(400)); await f.commitApplied(); assert.deepEqual(f.applied, [binding(1)]);
  assert.equal(f.states.at(-1)?.result?.resultId, id(101)); f.details.dispose();
});
test('explicit task navigation without a pending saved handoff preserves confirmed Inbox content', async () => {
  const f = fixture('item', false); f.stopHolding(); await f.selectInbox();
  const confirmed = f.inboxStates.at(-1); assert.equal(confirmed?.result?.resultId, id(101));
  await f.explicit(); assert.equal(f.inboxStates.at(-1), confirmed); f.details.dispose();
});

test('explicit task-detail navigation also retires an older saved destination', async () => {
  const f = fixture('item', false); await f.initialize(); const older = f.navigate(id(400));
  await f.explicitDetail(); f.release(); await older; await f.commitApplied();
  assert.deepEqual(f.applied, []); assert.deepEqual(f.details.state().binding, binding(2));
  assert.deepEqual(f.sourceReads, [id(100)]); f.details.dispose();
});
