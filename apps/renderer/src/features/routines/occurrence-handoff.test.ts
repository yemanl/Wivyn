import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import type { InboxItem, Occurrence, Routine, TaskBinding } from '@wivyn/contracts';
import { DEFAULT_EXECUTION_BUDGET } from '@wivyn/contracts';
import { occurrenceBinding } from './occurrence-navigation.js';
import { createRoutinePages } from './page-controller.js';
import { createInboxSelection } from '../inbox/result-selection.js';

// Production parent handlers, with modeled React state/ref ports. Mounted focus
// and hidden/inert ownership are exercised separately by the Electron journeys.
const source = readFileSync(new URL('../../ProactivePanel.tsx', import.meta.url), 'utf8');
const tree = ts.createSourceFile('panel.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const definitions: string[] = [];
function visit(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) && node.name && ['openRoutineRun', 'returnToRoutineRuns', 'retireSavedNavigation', 'navigate', 'setTab'].includes(node.name.text)) definitions.push(node.getText(tree));
  ts.forEachChild(node, visit);
}
visit(tree);
const code = ts.transpileModule(definitions.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const routine: Routine = { routineId: id(1), conversationId: id(2), revision: 7, title: 'Changed plan', content: 'New instructions', status: 'active', confirmedAt: '2026-10-19T00:00:00.000Z', nextAt: null, capabilities: [], budget: DEFAULT_EXECUTION_BUDGET, schedule: { kind: 'daily', time: '09:00', zone: 'UTC' } };
const run: Occurrence = { occurrenceId: id(3), routineId: id(1), revision: 1, kind: 'run_now', scheduledAt: '2026-10-18T09:00:00.000Z', taskId: id(4), status: 'settled', reason: 'none' };
function fixture(failOld = false) {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const item: InboxItem = { itemId: id(30), eventId: id(31), conversationId: id(9), taskId: id(8), routineId: null, target: { kind: 'attention', taskId: id(8) }, createdAt: run.scheduledAt, read: false, hidden: false };
  const inboxSelection = createInboxSelection({ inboxItem: async () => { await held; if (failOld) throw new Error('private old failure'); return item; }, result: async () => { throw new Error('unexpected result read'); } }, () => {}, () => {});
  const targets: TaskBinding[] = [], tokens: number[] = [], errors: string[] = [];
  const reportMemory = { tab: 'routines' }, routineRunSource = { current: null }, pendingRunFocus = { current: null };
  const connection = { current: true }, alive = { current: true };
  const origin = {};
  const ports = { document: { activeElement: origin }, HTMLElement: Object, captureActionSource: () => ({ dispose() {}, finish: () => true }),
    occurrenceBinding, routines: { items: [routine] }, occurrences: [run], routineRunSource, pendingRunFocus, reportMemory,
    setRoutineRun: () => {}, updateTab: (tab: string) => { reportMemory.tab = tab; }, panel: { current: null },
    alive, connection, busy: false, mutating: { current: false }, conversationId: id(99),
    inboxSelection, repair: { invalidatePresentation() {} }, expiredReview: { invalidate() {} }, repairFocus: { current: null }, proposalGeneration: { current: 0 }, navigationGeneration: { current: 0 }, navigationPending: { current: null }, navigationSource: { current: null }, failedSource: { current: null },
    taskTargets: new Map(), setTaskTarget: (b: TaskBinding) => targets.push(b), setTaskNavigation: (n: number) => tokens.push(n), onTaskTarget: undefined, setError: (s: string) => errors.push(s) };
  const handlers = new Function(...Object.keys(ports), code + ';return { openRoutineRun, returnToRoutineRuns, navigate };')(...Object.values(ports)) as {
    openRoutineRun(r: Routine, o: Occurrence): void; returnToRoutineRuns(): void; navigate(id: string): Promise<void>;
  };
  return { ...handlers, targets, tokens, errors, release, connection, alive, reportMemory, pendingRunFocus, ports };
}
for (const fail of [false, true]) test(`occurrence opening retires older parent ${fail ? 'rejection' : 'authorization'} and Back cannot reapply it`, async () => {
  const f = fixture(fail), pending = f.navigate(id(30));
  f.openRoutineRun(routine, run);
  assert.deepEqual(f.targets, [{ conversationId: routine.conversationId, taskId: run.taskId }]);
  assert.equal(f.reportMemory.tab, 'tasks');
  f.returnToRoutineRuns(); f.release(); await pending;
  assert.equal(f.reportMemory.tab, 'routines'); assert.equal(f.targets.length, 1); assert.deepEqual(f.errors, []);
});
test('same occurrence after another accepted target starts fresh navigation; idle renders cannot advance it', () => {
  const f = fixture(); f.openRoutineRun(routine, run); const first = f.tokens[0]!;
  f.returnToRoutineRuns(); f.openRoutineRun(routine, run);
  assert.equal(f.tokens.length, 2); assert.ok(f.tokens[1]! > first); assert.deepEqual(f.targets[0], f.targets[1]);
  f.connection.current = false; f.openRoutineRun(routine, run); assert.equal(f.tokens.length, 2);
  f.connection.current = true; f.alive.current = false; f.openRoutineRun(routine, run); assert.equal(f.tokens.length, 2);
});
test('handoff and return keep page/filter/loaded continuation and separate pending draft owners untouched', async () => {
  const f = fixture();
  const pages = createRoutinePages({ routinesFiltered: async () => ({ items: [routine], next: 'routine-next' }), routine: async () => routine,
    occurrences: async () => ({ items: [run], next: 'run-next' }) }, () => {});
  await pages.filter(true); const before = pages.getSnapshot();
  f.openRoutineRun(routine, run); f.returnToRoutineRuns();
  assert.equal(pages.getSnapshot(), before); assert.equal(before.activeOnly, true); assert.equal(before.occurrenceNext[routine.routineId], 'run-next');
  assert.match(source, /\(tab === 'routines' \|\| routineRun\) && <div hidden=\{tab !== 'routines'\} inert=\{tab !== 'routines'\}/);
  pages.dispose();
});


test('navigation retains the original unknown admission and attention-operation payload without resending', async () => {
  const { createAttentionSession } = await import('../tasks/attention-controller.js');
  const { createTaskAdmissions } = await import('../tasks/admission-recovery.js');
  const f = fixture(); let closures = 0, sends = 0;
  const attention = createAttentionSession({ closeAttention: async () => { closures++; throw new Error('runtime_unavailable'); } });
  const close = { conversationId: routine.conversationId, taskId: id(80), requestId: id(81) };
  await attention.send(close); const operation = attention.get(routine.conversationId);
  const admissions = createTaskAdmissions({ admit: async () => { sends++; throw new Error('runtime_unavailable'); }, task: async () => { throw new Error('unexpected read'); } });
  const input = { conversationId: routine.conversationId, taskId: id(82), requestId: id(83), content: 'Original immutable review', budget: DEFAULT_EXECUTION_BUDGET, capabilities: [], retryOf: null };
  await assert.rejects(admissions.confirm(input), /runtime_unavailable/);
  f.openRoutineRun(routine, run); f.returnToRoutineRuns(); f.openRoutineRun(routine, run);
  assert.equal(admissions.get(routine.conversationId), input); assert.equal(attention.get(routine.conversationId), operation);
  assert.deepEqual(operation?.input, close); assert.equal(operation?.status, 'unknown'); assert.equal(sends, 1); assert.equal(closures, 1);
});

// Execute the actual layout-commit callback; these modeled focus ports supplement
// the real DOM focus/visibility assertions in the Electron specs.
function runFocus(ports: Record<string, unknown>) {
  let callback = '';
  function find(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(tree) === 'useLayoutEffect' && node.arguments[0]?.getText(tree).includes('pendingRunFocus.current')) callback = node.arguments[0].getText(tree);
    ts.forEachChild(node, find);
  }
  find(tree); assert.ok(callback);
  new Function(...Object.keys(ports), ts.transpileModule('const effect = ' + callback + ';effect();', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(...Object.values(ports));
}
test('destination focus waits for the rendered return control, is one-use and respects owner movement/disconnect', () => {
  for (const moved of [false, true]) for (const connected of [false, true]) {
    const options: unknown[] = [];
    const pendingRunFocus = { current: { kind: 'destination', source: { finish: () => !moved } } as unknown };
    const ports = { pendingRunFocus, alive: { current: true }, connection: { current: connected }, routineRun: {}, tab: 'tasks', runReturn: { current: { focus: (value: unknown) => options.push(value) } }, panel: { current: null }, revealRoutineControl() {} };
    runFocus(ports); runFocus(ports);
    assert.deepEqual(options, !moved && connected ? [{ preventScroll: true }] : []);
  }
});
test('return focus retires after a deliberate move, including a later blur, and cannot replay on polls', () => {
  for (const moved of [false, true]) {
    let restored = 0, disposed = 0;
    const pendingRunFocus = { current: { kind: 'return', guard: { finish: () => !moved }, source: { restore: () => { restored++; }, dispose: () => { disposed++; } } } as unknown };
    const ports = { pendingRunFocus, alive: { current: true } };
    runFocus(ports); runFocus(ports); assert.equal(restored, moved ? 0 : 1); assert.equal(disposed, 1);
  }
});
