import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { setImmediate as turn } from 'node:timers/promises';
import ts from 'typescript';
import type { InboxItem, TaskBinding, TaskLifecycle, TaskResult } from '@wivyn/contracts';
import { createInboxSelection } from '../inbox/result-selection.js';
import { createAttentionSession, createTaskDetail, initialTaskDetail } from './attention-controller.js';
import { createResultLookup, matchesResultTarget } from './result-lookup.js';
import { createTaskReportMemory } from './report-memory.js';
import type { ResultLookupState } from './result-lookup.js';

// Dependency-aware modeled React commits execute the actual parent navigation,
// child effect bodies/dependencies and history callback with real read controllers.
// Actual mounted/keyboard behavior is covered separately by the Electron spec.
function parse(path: string) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const functions = new Map<string, string>();
  const effects: { callback: string; dependencies: string }[] = [];
  let explicit = '', navigation = 'undefined', forwardedNavigation = '0';
  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node.getText(tree));
    if (ts.isCallExpression(node) && node.expression.getText(tree) === 'useEffect' && node.arguments[0] && ts.isArrowFunction(node.arguments[0]) && node.arguments[1]) {
      const body = node.arguments[0].body.getText(tree);
      if (body.includes('detailController.select(target)') || body.includes('openedTargetResult.current') && (body.includes('resultLookup.invalidate()') || body.includes('detail.resultId'))) effects.push({ callback: node.arguments[0].getText(tree), dependencies: node.arguments[1].getText(tree) });
    }
    if (ts.isJsxSelfClosingElement(node) && ['TaskWorkspace', 'PagedTaskCenter'].includes(node.tagName.getText(tree))) {
      for (const prop of node.attributes.properties) if (ts.isJsxAttribute(prop) && prop.initializer && ts.isJsxExpression(prop.initializer) && prop.initializer.expression) {
        if (node.tagName.getText(tree) === 'TaskWorkspace' && prop.name.getText(tree) === 'targetNavigation') forwardedNavigation = prop.initializer.expression.getText(tree);
        if (node.tagName.getText(tree) === 'TaskWorkspace' && prop.name.getText(tree) === 'onNavigate') navigation = prop.initializer.expression.getText(tree);
        if (node.tagName.getText(tree) === 'PagedTaskCenter' && prop.name.getText(tree) === 'onResult') explicit = prop.initializer.expression.getText(tree);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree); return { functions, effects, explicit, navigation, forwardedNavigation };
}
const parent = parse('../../ProactivePanel.tsx'), child = parse('../../TaskWorkspace.tsx');
assert.equal(child.effects.length, 3); assert.ok(child.explicit);
function evaluate(code: string, ports: Record<string, unknown>) {
  const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  return new Function(...Object.keys(ports), js)(...Object.values(ports));
}
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const binding = (n: number): TaskBinding => ({ taskId: id(n), conversationId: id(10) });
const report = (n: number): TaskResult => ({ resultId: id(n + 100), ...binding(n), requestId: id(n), answer: `Report T${n}`, committedAt: null, sources: [{ kind: 'action', proposalId: id(n + 200) }], sourcesKnown: true, routineId: null, occurrenceId: null });
const savedDetail: TaskLifecycle = { task: { schemaVersion: 1, ...binding(1), requestId: id(1), content: 'Saved T1', status: 'completed', reason: 'none', cancelRequested: false, answer: report(1).answer }, resultId: id(101), archived: false, attentionClosedAt: null, retryOf: null, createdAt: null, settledAt: null, execution: null };
function fixture(failResult: boolean) {
  let target: TaskBinding | undefined, targetNavigation = 0, taskReads = 0, sourceReads = 0;
  let committedDetail = initialTaskDetail, pendingDetail = initialTaskDetail;
  let releaseDetail!: () => void; const held = new Promise<void>(resolve => { releaseDetail = resolve; });
  const states: ResultLookupState[] = [];
  const session = createAttentionSession({ closeAttention: async () => { throw new Error('unexpected mutation'); } });
  const detailController = createTaskDetail({ task: async () => { taskReads++; if (taskReads > 1) await held; return savedDetail; } }, session, value => { pendingDetail = value; });
  const resultLookup = createResultLookup(async resultId => { if (resultId === id(101)) { sourceReads++; if (sourceReads > 1 && failResult) throw new Error('private result failure'); return report(1); } return report(2); }, value => states.push(value));
  const client = { inboxItem: async () => ({ itemId: id(400), eventId: id(400), ...binding(1), routineId: null, target: { kind: 'result', resultId: id(101) }, createdAt: '2026-10-19T00:00:00.000Z', read: false, hidden: false } satisfies InboxItem), result: async () => report(1) };
  const inboxSelection = createInboxSelection(client, () => {}, () => {});
  const ports = { client, inboxSelection, conversationId: id(10), taskTargets: new Map(), repair: { invalidatePresentation() {} }, expiredReview: { invalidate() {} }, repairFocus: { current: null }, proposalGeneration: { current: 0 }, navigationGeneration: { current: 0 }, navigationPending: { current: null }, navigationSource: { current: null }, failedSource: { current: null }, alive: { current: true }, connection: { current: true }, matchesResultTarget, setTaskTarget: (value: TaskBinding) => { target = value; }, setTaskNavigation: (version: number) => { targetNavigation = version; }, onTaskTarget: undefined, setTab: () => {}, setError: () => {} };
  const definitions = ['retireSavedNavigation', 'navigate'].filter(name => parent.functions.has(name)).map(name => parent.functions.get(name)).join('\n');
  const panel = evaluate(definitions + `;return { navigate, onNavigate: ${parent.navigation} };`, ports) as { navigate(itemId: string): Promise<void>; onNavigate?: () => void };
  const openedTargetResult = { current: null as unknown };
  const reportMemory = createTaskReportMemory(), restoredReport = { current: false }; const reportScope = ''; 
  const previous = new Map<number, unknown[]>();
  const viewPorts = () => ({ reportMemory, restoredReport, reportScope, target: target ? { ...target } : undefined, targetNavigation: evaluate('return (' + parent.forwardedNavigation + ');', { taskNavigation: targetNavigation }), connected: true, locked: false, detailState: committedDetail, detail: committedDetail.detail, detailController, resultLookup, openedTargetResult, onNavigate: panel.onNavigate, run: (fn: () => Promise<void>) => fn() });
  function render() {
    // Every effect from a commit sees that commit's same state snapshot.
    const values = viewPorts();
    child.effects.forEach((effect, index) => {
      const dependencies = evaluate('return (' + effect.dependencies + ');', values) as unknown[];
      const old = previous.get(index);
      if (!old || dependencies.length !== old.length || dependencies.some((value, i) => !Object.is(value, old[i]))) {
        previous.set(index, dependencies);
        evaluate('const effect = ' + effect.callback + ';return effect();', values);
      }
    });
  }
  async function flush() {
    for (let i = 0; i < 4; i++) { render(); await turn(); if (committedDetail !== pendingDetail) committedDetail = pendingDetail; }
    render(); await turn();
  }
  return { panel, states, releaseDetail, flush, get taskReads() { return taskReads; }, get sourceReads() { return sourceReads; },
    async explicit() { evaluate('const handler = ' + child.explicit + ';return handler;', viewPorts())(id(102), binding(2)); await flush(); },
    dispose() { detailController.dispose(); },
  };
}
for (const failResult of [false, true]) test(`accepted same-task navigation ${failResult ? 'shows unavailable after a fresh failure' : 'reopens the original recorded result'}`, async () => {
  const f = fixture(failResult); await f.panel.navigate(id(400)); await f.flush();
  assert.equal(f.states.at(-1)?.result?.resultId, id(101));
  await f.explicit(); assert.equal(f.states.at(-1)?.result?.resultId, id(102));
  const before = f.states.length; await f.flush(); assert.equal(f.states.length, before, 'unrelated commits do not reopen the saved target');
  await f.panel.navigate(id(400)); await f.flush();
  assert.equal(f.taskReads, 2, 'each accepted saved navigation gets a fresh detail read');
  assert.equal(f.sourceReads, 1, 'wait for the fresh detail rather than using the older ready snapshot');
  assert.equal(f.states.at(-1)?.result, null, 'T2 is cleared for the newly accepted destination');
  f.releaseDetail(); await f.flush(); assert.equal(f.sourceReads, 2);
  if (failResult) assert.deepEqual(f.states.at(-1), { status: 'unavailable', result: null });
  else { assert.equal(f.states.at(-1)?.result?.resultId, id(101)); assert.deepEqual(f.states.at(-1)?.result?.sources, report(1).sources); }
  const settled = f.states.length; await f.flush(); assert.equal(f.states.length, settled, 'poll commits do not reset settled result state'); f.dispose();
});

test('late exact-detail reveal respects a focused parent return control and consumes its one-time request', () => {
  const source = readFileSync(new URL('../../TaskWorkspace.tsx', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('TaskWorkspace.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let callback = '';
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(tree) === 'useLayoutEffect' && node.arguments[0]?.getText(tree).includes('Reveal a new detail destination once')) callback = node.arguments[0].getText(tree);
    ts.forEachChild(node, visit);
  }
  visit(tree); assert.ok(callback);
  for (const owner of ['body', 'return', 'instructions'] as const) {
    const body = {}, back = {};
    const document = { body, activeElement: body };
    const panel = { scrollTop: 100, clientHeight: 100, getBoundingClientRect: () => ({ top: 0 }) };
    const node = { ownerDocument: document, contains: (value: unknown) => value === node, closest: (selector: string) => selector === '.capability-manager' ? panel : null, getBoundingClientRect: () => ({ top: 300, bottom: 350 }) };
    document.activeElement = owner === 'body' ? body : owner === 'return' ? back : node;
    const target = binding(1), detailState = { status: 'ready' }, targetSource = { current: { finish: () => true, dispose() {} } as unknown };
    const effect = evaluate('return (' + callback + ');', { targetSource, connected: true, detailController: { state: () => detailState }, detailState, target, detail: { task: target, resultId: null }, selectedTaskRegion: { current: { querySelector: () => node } } }) as () => void;
    effect(); assert.equal(panel.scrollTop, owner === 'return' ? 100 : 350, owner);
    assert.equal(targetSource.current, null, 'the request is consumed even when parent focus prevents reveal');
    panel.scrollTop = 55; effect(); assert.equal(panel.scrollTop, 55, 'later commits cannot replay reveal');
  }
});
