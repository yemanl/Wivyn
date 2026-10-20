import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import type { InboxItem } from '@wivyn/contracts';
import { createInboxSelection } from './result-selection.js';

/** Execute the connected production handlers and real selection controller.
 * DOM/React timing is separately exercised by the mounted Electron regressions. */
function panelHandlers(ports: Record<string, unknown>) {
  const text = readFileSync(new URL('../../ProactivePanel.tsx', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('ProactivePanel.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const functions = new Map<string, string>(); let direct = '';
  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node.getText(tree));
    if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(tree) === 'TaskWorkspace') {
      const attribute = node.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.getText(tree) === 'onAction');
      if (attribute && ts.isJsxAttribute(attribute) && attribute.initializer && ts.isJsxExpression(attribute.initializer)) direct = attribute.initializer.expression!.getText(tree);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree); assert.ok(direct);
  const code = ['navigate', 'retireSavedNavigation', direct].filter((n, i, all) => all.indexOf(n) === i && functions.has(n)).map(n => functions.get(n)).join('\n');
  const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  return new Function(...Object.keys(ports), js + `;return { navigate, direct: ${direct} };`)(...Object.values(ports)) as {
    navigate(itemId: string): Promise<void>; direct(target: { conversationId: string; proposalId: string }): void;
  };
}
function fixture() {
  let resolve!: (item: InboxItem) => void, reject!: (error: Error) => void;
  const held = new Promise<InboxItem>((yes, no) => { resolve = yes; reject = no; });
  const calls: string[] = [], selected: (InboxItem | null)[] = [], errors: string[] = [];
  const selection = createInboxSelection({ inboxItem: () => held, result: async () => { throw new Error('unexpected result read'); } }, item => selected.push(item), () => {});
  const handlers = panelHandlers({ inboxSelection: selection, repair: { invalidatePresentation() {} }, expiredReview: { invalidate() {} }, repairFocus: { current: null }, proposalGeneration: { current: 0 }, navigationGeneration: { current: 0 }, navigationPending: { current: null }, navigationSource: { current: null }, failedSource: { current: null }, alive: { current: true }, connection: { current: true }, onAction: (t: { proposalId: string }) => calls.push(t.proposalId), setError: (message: string) => errors.push(message), requestAnimationFrame: (fn: () => void) => fn() });
  const item: InboxItem = { itemId: 'saved', eventId: 'event', conversationId: 'B', taskId: null, routineId: null, createdAt: '2026-10-19T00:00:00.000Z', read: false, hidden: false, target: { kind: 'action_approval', proposalId: 'older' } };
  return { ...handlers, resolve, reject, calls, selected, errors, item };
}
test('a newer recorded Action invalidates a held saved-item success before root navigation', async () => {
  const f = fixture(), pending = f.navigate('saved');
  assert.equal(f.selected.at(-1), null, 'obsolete selected detail clears immediately');
  f.direct({ conversationId: 'B', proposalId: 'newer' }); f.resolve(f.item); await pending;
  assert.deepEqual(f.calls, ['newer']); assert.equal(f.selected.at(-1), null);
});
test('a held saved-item failure after direct navigation cannot replace newer state or errors', async () => {
  const f = fixture(), pending = f.navigate('saved'); f.direct({ conversationId: 'B', proposalId: 'newer' });
  f.reject(new Error('private raw diagnostic')); await pending;
  assert.deepEqual(f.calls, ['newer']); assert.deepEqual(f.errors, []);
});
test('saved Action navigation still requires the exact authorized item without a newer request', async () => {
  const f = fixture(), pending = f.navigate('saved'); assert.deepEqual(f.calls, []);
  f.resolve(f.item); await pending; assert.deepEqual(f.calls, ['older']);
});
