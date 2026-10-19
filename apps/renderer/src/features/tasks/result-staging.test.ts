import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { prepareResultDraft, refuseResult } from './result-staging.js';
import type { TaskResult } from '@wivyn/contracts';
import { createResultLookup, matchesResultTarget } from './result-lookup.js';
import type { ResultLookupState } from './result-lookup.js';

// Routing regression supplements mounted/native journeys; this alone is not UI evidence.
for (const [file, child] of [['main.tsx', 'CapabilityManager'], ['Capabilities.tsx', 'ExecutionManager'], ['Execution.tsx', 'TaskWorkspace']] as const) {
  test(`${file} passes the shell staging callback to ${child}`, () => {
    const source = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let forwarded = false;
    function visit(node: ts.Node) {
      if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(tree) === child) forwarded = node.attributes.properties.some(p => ts.isJsxAttribute(p) && p.name.getText(tree) === 'onReference');
      ts.forEachChild(node, visit);
    }
    visit(tree); assert.ok(forwarded, `Missing staging callback at ${child}`);
  });
}

function stageFunction() {
  const text = readFileSync(new URL('../../useConversation.ts', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('useConversation.ts', text, ts.ScriptTarget.Latest, true);
  let code = '';
  function visit(node: ts.Node) { if (ts.isFunctionDeclaration(node) && node.name?.text === 'stageResult') code = node.getText(tree); ts.forEachChild(node, visit); }
  visit(tree); assert.ok(code);
  return (ports: Record<string, unknown>, ...args: unknown[]) => new Function(...Object.keys(ports), ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText + ';return stageResult;')(...Object.values(ports))(...args);
}
test('retained admission staging returns an observable refusal without touching draft/reference identity', () => {
  const original = { requestId: 'original-request', message: 'original immutable message' };
  const retained = { current: new Map([['a', original]]) }, references = { current: new Map([['a', 'old-result']]) }, drafts = { current: new Map([['a', 'original draft']]) };
  const outcome = stageFunction()({ selectedRef: { current: 'a' }, retained, references, drafts, inFlight: { current: new Set() }, setDraft() { assert.fail('draft changed'); }, setError() {}, connected: true, snapshot: { conversationId: 'a' }, conversations: [{ conversationId: 'a', archived: false }], prepareResultDraft }, {});
  assert.equal((outcome as { status: string })?.status, 'refused');
  assert.equal(retained.current.get('a'), original); assert.equal(references.current.get('a'), 'old-result'); assert.equal(drafts.current.get('a'), 'original draft');
});
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const report: TaskResult = { resultId: id(1), taskId: id(2), conversationId: id(3), requestId: id(4), answer: '中文😀 "\\\n'.repeat(300), routineId: null, occurrenceId: null, committedAt: null, sources: [], sourcesKnown: false };
const destination = { conversationId: id(5), available: true, retained: false, sending: false, draft: 'Original A draft 中文😀' };
test('exact loaded B report is encoded and bounded alongside A draft; JSON expansion counts toward complete 4000 units', () => {
  const outcome = prepareResultDraft({ ...report, answer: 'Plain😀'.repeat(500) }, destination);
  assert.equal(outcome.status, 'prepared'); if (outcome.status !== 'prepared') return;
  assert.equal(outcome.conversationId, id(5)); assert.ok(outcome.message.endsWith(destination.draft));
  assert.deepEqual(JSON.parse(outcome.message.split('\n')[1]!), { resultId: report.resultId, excerpt: 'Plain😀'.repeat(500).slice(0, 1800) });
  const empty = prepareResultDraft({ ...report, answer: '"\\\n中文😀' }, { ...destination, draft: '' });
  assert.equal(empty.status, 'prepared'); if (empty.status !== 'prepared') return;
  const fits = prepareResultDraft({ ...report, answer: '"\\\n中文😀' }, { ...destination, draft: 'x'.repeat(4000 - empty.message.length) });
  assert.equal(fits.status, 'prepared'); if (fits.status === 'prepared') assert.equal(fits.message.length, 4000);
  assert.deepEqual(prepareResultDraft({ ...report, answer: '"\\\n中文😀' }, { ...destination, draft: 'x'.repeat(4001 - empty.message.length) }), { status: 'refused', reason: 'length', message: 'Keep your draft shorter before adding the result reference. The complete quoted message must fit 4,000 characters; nothing was changed.' });
  assert.equal(prepareResultDraft({ ...report, answer: '\u0001'.repeat(1800) }, destination).status, 'refused', 'escaping can exceed 4000 despite an excerpt under 1800 units');
});
for (const [patch, reason] of [[{ available: false }, 'unavailable'], [{ retained: true }, 'retained'], [{ sending: true }, 'sending']] as const) test(`staging ${reason} refusal keeps existing draft and reference atomically`, () => {
  const retained = { requestId: id(7), message: 'immutable prior payload' };
  const drafts = { current: new Map([[id(5), destination.draft]]) }, references = { current: new Map([[id(5), id(8)]]) };
  const ports = { selectedRef: { current: id(5) }, retained: { current: new Map(patch.retained ? [[id(5), retained]] : []) }, inFlight: { current: new Set(patch.sending ? [id(5)] : []) }, drafts, references,
    connected: patch.available !== false, snapshot: { conversationId: id(5) }, conversations: [{ conversationId: id(5), archived: false }], prepareResultDraft, setDraft() { assert.fail('refused draft changed'); } };
  const outcome = stageFunction()(ports, report) as { status: string; reason: string; message: string };
  assert.equal(outcome.status, 'refused'); assert.equal(outcome.reason, reason); assert.ok(outcome.message);
  assert.equal(drafts.current.get(id(5)), destination.draft); assert.equal(references.current.get(id(5)), id(8));
  if (patch.retained) assert.equal(ports.retained.current.get(id(5)), retained);
});
test('shell staging changes only the exact selected draft and association; captured stale destinations refuse', () => {
  const drafts = { current: new Map([[id(5), destination.draft], [id(3), 'B draft']]) }, references = { current: new Map([[id(3), id(9)]]) };
  const ports = { selectedRef: { current: id(5) }, retained: { current: new Map() }, inFlight: { current: new Set() }, drafts, references, connected: true, snapshot: { conversationId: id(5) }, conversations: [{ conversationId: id(5), archived: false }], prepareResultDraft,
    setDraft(message: string) { drafts.current.set(id(5), message); } };
  assert.equal((stageFunction()(ports, report, id(3)) as { status: string }).status, 'refused');
  const result = { ...report, answer: 'exact B loaded answer' };
  assert.deepEqual(stageFunction()(ports, result, id(5)), { status: 'staged', conversationId: id(5) });
  assert.equal(references.current.get(id(5)), report.resultId); assert.equal(drafts.current.get(id(3)), 'B draft'); assert.equal(references.current.get(id(3)), id(9));
  assert.ok(drafts.current.get(id(5))!.endsWith(destination.draft)); assert.equal(ports.retained.current.size, 0); assert.equal(ports.inFlight.current.size, 0);
});
for (const failure of [false, true]) for (const retirement of ['replacement', 'disconnect', 'close/remount'] as const) test(`late result ${failure ? 'failure' : 'success'} after ${retirement} cannot stage or replace confirmed report`, async () => {
  let resolve!: (r: TaskResult) => void, reject!: (e: Error) => void;
  const held = new Promise<TaskResult>((yes, no) => { resolve = yes; reject = no; });
  const states: ResultLookupState[] = []; let stages = 0;
  const lookup = createResultLookup(async key => key === id(1) ? held : { ...report, resultId: id(10), answer: 'new exact report' }, state => states.push(state));
  const old = lookup.load({ resultId: id(1), taskId: report.taskId, conversationId: report.conversationId });
  if (retirement === 'replacement') await lookup.load({ resultId: id(10) });
  else if (retirement === 'disconnect') lookup.suspend(); else lookup.invalidate();
  const before = states.length;
  if (failure) reject(new Error('private obsolete failure')); else resolve(report);
  await old; assert.equal(states.length, before); assert.equal(stages, 0, 'reads never invoke staging');
  if (retirement === 'replacement') { const loaded = states.at(-1)!.result!; const plan = prepareResultDraft(loaded, destination); assert.equal(plan.status, 'prepared'); stages++; assert.equal(loaded.resultId, id(10)); }
});
test('malformed and mismatched reports never become staging data', async () => {
  assert.equal(prepareResultDraft({ ...report, taskId: 'invalid' }, destination).status, 'refused');
  assert.equal(prepareResultDraft({ ...report, answer: 7 } as unknown as TaskResult, destination).status, 'refused');
  for (const value of [{ ...report, taskId: id(9) }, { ...report, conversationId: id(9) }, { ...report, resultId: id(9) }]) {
    const states: ResultLookupState[] = [];
    const lookup = createResultLookup(async () => value as TaskResult, state => states.push(state));
    await lookup.load({ resultId: report.resultId, taskId: report.taskId, conversationId: report.conversationId });
    assert.deepEqual(states.at(-1), { status: 'unavailable', result: null });
  }
});

function jsxHandler(file: string, component: string, prop: string) {
  const text = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); let code = '';
  function visit(node: ts.Node) {
    if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(tree) === component) {
      for (const p of node.attributes.properties) if (ts.isJsxAttribute(p) && p.name.getText(tree) === prop && p.initializer && ts.isJsxExpression(p.initializer)) code = p.initializer.expression!.getText(tree);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree); assert.ok(code);
  return (ports: Record<string, unknown>, ...args: unknown[]) => new Function(...Object.keys(ports), ts.transpileModule(`const handler = ${code}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText + ';return handler;')(...Object.values(ports))(...args);
}
test('Inbox activation uses its exact loaded report synchronously without any late result read, stages only after explicit activation', () => {
  let stages = 0; let refused = '';
  const loaded = { ...report, answer: 'exact currently displayed report' };
  let retirements = 0;
  const ports = { retireSavedNavigation() { retirements++; }, alive: { current: true }, connection: { current: true }, resultState: { status: 'ready', result: loaded }, selected: { target: { kind: 'result', resultId: report.resultId }, taskId: report.taskId, conversationId: report.conversationId },
    client: { result() { assert.fail('staging started another asynchronous result read'); } }, onReference(value: TaskResult) { stages++; assert.equal(value, loaded); return refuseResult('length'); }, refuseResult, matchesResultTarget, setReferenceError(value: string) { refused = value; } };
  assert.equal(stages, 0); const callback = jsxHandler('ProactivePanel.tsx', 'Inbox', 'onReference');
  assert.equal(callback(ports, report.resultId), undefined); assert.equal(stages, 1); assert.equal(retirements, 1); assert.match(refused, /4,000/);
  ports.connection.current = false; callback(ports, report.resultId); assert.equal(stages, 1); assert.match(refused, /disconnected/);
  ports.connection.current = true; ports.selected.taskId = id(9); callback(ports, report.resultId); assert.equal(stages, 1); assert.match(refused, /does not match/);
  ports.selected.taskId = report.taskId; ports.alive.current = false; callback(ports, report.resultId); assert.equal(stages, 1);
});

test('TaskWorkspace displays every refusal at the report and forwards only that report object', () => {
  const callback = jsxHandler('TaskWorkspace.tsx', 'TaskResultView', 'onReference'); let error = '';
  for (const reason of ['retained', 'sending', 'length', 'unavailable', 'result'] as const) {
    callback({ onNavigate: undefined, refuseResult, onReference(value: TaskResult) { assert.equal(value, report); return refuseResult(reason); }, setReferenceError(value: string) { error = value; } }, report);
    assert.equal(error, refuseResult(reason).message);
  }
});

// Execute the production commit-time focus effect with a modeled DOM. Native
// Electron cases separately verify React rendering, inert removal and focus.
function focusEffect() {
  const text = readFileSync(new URL('../../main.tsx', import.meta.url), 'utf8'); const tree = ts.createSourceFile('main.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); let code = '';
  function visit(node: ts.Node) { if (ts.isCallExpression(node) && node.expression.getText(tree) === 'useLayoutEffect' && node.arguments[0]?.getText(tree).includes('stagedFocus.current')) code = node.arguments[0].getText(tree); ts.forEachChild(node, visit); }
  visit(tree); assert.ok(code);
  return (ports: Record<string, unknown>) => new Function(...Object.keys(ports), ts.transpileModule(`const effect = ${code}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText + ';effect();')(...Object.values(ports));
}
for (const guard of ['ready', 'selected', 'capabilitiesOpen', 'proactiveOpen', 'memoryOpen', 'actionTarget', 'connected'] as const) test(`composer focus waits for active matching destination: ${guard}`, () => {
  let focuses = 0;
  const ports: Record<string, unknown> = { stagedFocus: { current: id(5) }, selected: id(5), capabilitiesOpen: false, proactiveOpen: false, memoryOpen: false, actionTarget: null, connected: true,
    document: { getElementById(name: string) { assert.equal(name, 'message'); return { focus(options: unknown) { assert.deepEqual(options, { preventScroll: true }); focuses++; } }; } } };
  if (guard === 'selected') ports.selected = id(6); else if (guard === 'connected') ports.connected = false; else if (guard !== 'ready') ports[guard] = true;
  focusEffect()(ports); assert.equal(focuses, guard === 'ready' ? 1 : 0); focusEffect()(ports); assert.equal(focuses, guard === 'ready' ? 1 : 0, 'the request is consumed once; no delayed focus theft');
});
