import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import type { ProactiveClient, RoutineProposalView } from '@wivyn/contracts';
import { createRepairSession, createRoutineRepair } from './repair-controller.js';

// Run the actual JSX callback and connected parent read/navigation handlers.
// Controlled ports provide reply ordering; actual DOM/Engine evidence is separate.
const source = ts.createSourceFile('ProactivePanel.tsx', readFileSync(new URL('../../ProactivePanel.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const functions = new Map<string, string>(); let reload = '';
function visit(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node.getText(source));
  if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(source) === 'RoutineCenter') {
    const attribute = node.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.getText(source) === 'onReload');
    if (attribute && ts.isJsxAttribute(attribute) && attribute.initializer && ts.isJsxExpression(attribute.initializer)) reload = attribute.initializer.expression!.getText(source);
  }
  ts.forEachChild(node, visit);
}
visit(source); assert.ok(reload);
function deferred<T>() { let resolve!: (v: T) => void, reject!: (e: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const original: RoutineProposalView = { state: 'pending', proposal: { proposalId: id(1), routineId: id(2), conversationId: id(3), expectedRevision: 0, title: 'Original plan', content: 'Saved original instructions', capabilities: [], budget: { modelRequests: 2, toolCalls: 0, durationMs: 120000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-01-01T00:00:00.000Z' }, digest: 'a'.repeat(64), expiresAt: '2099-01-01T00:15:00.000Z' } };
const newer: RoutineProposalView = { state: 'expired', proposal: { ...original.proposal, proposalId: id(4), routineId: id(5), title: 'New saved destination', content: 'New saved instructions' } };
type Page = Awaited<ReturnType<ProactiveClient['pendingProposals']>>;
function fixture(phase: 'page' | 'preview') {
  const pages: ReturnType<typeof deferred<Page>>[] = [], previews: ReturnType<typeof deferred<RoutineProposalView>>[] = [];
  const session = createRepairSession(); let writes = 0;
  const retainedInput = Object.freeze({ proposalId: id(70), content: 'Original unresolved reviewed payload' });
  const retained = async () => { writes++; void retainedInput; }; session.retain(retained);
  const repair = createRoutineRepair({ capabilities: async () => [], propose: async () => { throw new Error('No mutation permitted'); }, proposal: async () => original }, session, () => assert.fail('No review presentation permitted'));
  let failDestination = false, error = '', values: readonly RoutineProposalView[] = [original], next: string | null = 'original-cursor', routineReads = 0;
  const errors: string[] = [];
  const client = {
    pendingProposals() { const read = deferred<Page>(); pages.push(read); return read.promise; },
    proposal({ proposalId }: { proposalId: string }) {
      if (proposalId === newer.proposal.proposalId) return failDestination ? Promise.reject(new Error('runtime_unavailable')) : Promise.resolve(newer);
      const read = deferred<RoutineProposalView>(); previews.push(read); return read.promise;
    },
  };
  const ports = { client, repairSession: session, repair, expiredReview: { invalidate() {} }, alive: { current: true }, connection: { current: true }, connected: true, busy: false, mutating: { current: false }, proposalGeneration: { current: 0 }, navigationGeneration: { current: 0 }, navigationPending: { current: null }, navigationSource: { current: null }, failedSource: { current: null }, repairFocus: { current: null },
    inboxSelection: { async select() { return { conversationId: newer.proposal.conversationId, routineId: newer.proposal.routineId, target: { kind: 'routine_proposal', proposalId: newer.proposal.proposalId } }; } },
    routinePages: { async refresh() { routineReads++; } }, setProposals: (v: readonly RoutineProposalView[]) => { values = v; }, setProposalNext: (v: string | null) => { next = v; }, setTab() {},
    setError(value: string) { error = value; errors.push(value); },
  };
  const code = ['loadProposals', 'navigate', 'editRoutine'].map(name => { assert.ok(functions.has(name)); return functions.get(name); }).join('\n') + `;return { reload: ${reload}, loadProposals, navigate, editRoutine };`;
  const handlers = new Function(...Object.keys(ports), ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText)(...Object.values(ports)) as { reload(): void; loadProposals(cursor?: string): Promise<void>; navigate(id: string): Promise<void>; editRoutine(value: typeof original.proposal): void };
  async function start() {
    handlers.reload(); assert.equal(pages.length, 1);
    if (phase === 'preview') { pages[0]!.resolve({ items: [original.proposal], next: 'old-page' }); await turn(); assert.equal(previews.length, 1); }
  }
  const rejectOld = () => { (phase === 'page' ? pages[0]! : previews[0]!).reject(new Error('private old read failure')); };
  const succeedOld = () => { if (phase === 'page') pages[0]!.resolve({ items: [], next: 'obsolete-page' }); else previews[0]!.resolve(original); };
  return { ...handlers, ports, repair, session, retained, retainedInput, pages, previews, start, rejectOld, succeedOld, errors,
    failNavigation() { failDestination = true; }, state: () => ({ error, values, next, writes, routineReads }),
    assertCustody() { assert.equal(session.operation(), retained); assert.equal(session.execution(), null); assert.equal(writes, 0); assert.equal(retainedInput.proposalId, id(70)); assert.equal(retainedInput.content, 'Original unresolved reviewed payload'); },
  };
}

for (const phase of ['page', 'preview'] as const) for (const outcome of ['success', 'refusal'] as const) test(`explicit ${phase} refresh failure cannot replace newer saved ${outcome}`, async () => {
  const f = fixture(phase); await f.start(); if (outcome === 'refusal') f.failNavigation();
  if (outcome === 'refusal') await assert.rejects(f.navigate(id(10))); else await f.navigate(id(10));
  const state = f.state(), count = f.errors.length;
  assert.equal(state.error, outcome === 'refusal' ? 'Could not open saved destination. Refresh authoritative Engine state.' : '');
  if (outcome === 'success') assert.deepEqual(state.values, [newer]);
  f.rejectOld(); await turn(); assert.deepEqual(f.state(), state); assert.equal(f.errors.length, count); f.assertCustody(); f.repair.dispose();
});

for (const phase of ['page', 'preview'] as const) for (const outcome of ['success', 'failure'] as const) test(`older explicit ${phase} failure cannot overwrite a newer refresh ${outcome}`, async () => {
  const f = fixture(phase); await f.start(); f.reload(); assert.equal(f.pages.length, 2);
  if (outcome === 'success') f.pages[1]!.resolve({ items: [], next: 'newest-page' }); else f.pages[1]!.reject(new Error('runtime_unavailable'));
  await turn(); const state = f.state(), count = f.errors.length;
  assert.equal(state.error, outcome === 'failure' ? 'Could not refresh pending proposals. Refresh authoritative Engine state.' : '');
  f.rejectOld(); await turn(); assert.deepEqual(f.state(), state); assert.equal(f.errors.length, count); f.assertCustody(); f.repair.dispose();
});

for (const phase of ['page', 'preview'] as const) for (const transition of ['editor', 'edit', 'disconnect', 'unmount'] as const) test(`explicit ${phase} failure is retired by ${transition} ownership`, async () => {
  const f = fixture(phase);
  if (transition === 'edit') f.repair.open(original.proposal);
  await f.start();
  if (transition === 'editor') f.editRoutine(newer.proposal);
  if (transition === 'edit') f.repair.change({ ...f.repair.state().draft!.value, content: 'Owner edited the same draft' });
  if (transition === 'disconnect') f.ports.connection.current = false;
  if (transition === 'unmount') f.ports.alive.current = false;
  f.ports.setError('Newer editor or connection status'); const state = f.state(), draft = f.session.draft();
  f.rejectOld(); await turn(); assert.deepEqual(f.state(), state); assert.equal(f.session.draft(), draft); f.assertCustody(); f.repair.dispose();
});

for (const phase of ['page', 'preview'] as const) test(`current explicit ${phase} failure remains announced with no mutations`, async () => {
  const f = fixture(phase); await f.start(); f.rejectOld(); await turn();
  assert.equal(f.state().error, 'Could not refresh pending proposals. Refresh authoritative Engine state.');
  assert.deepEqual(f.state().values, [original]); assert.equal(f.state().next, 'original-cursor'); f.assertCustody(); f.repair.dispose();
});

test('stale successful proposal refresh also preserves newer navigation and current successful refresh publishes', async () => {
  const f = fixture('page'); await f.start(); await f.navigate(id(10)); const state = f.state(); f.succeedOld(); await turn(); assert.deepEqual(f.state(), state);
  f.reload(); f.pages[1]!.resolve({ items: [], next: null }); await turn(); assert.deepEqual(f.state().values, []); assert.equal(f.state().next, null); f.assertCustody(); f.repair.dispose();
});
