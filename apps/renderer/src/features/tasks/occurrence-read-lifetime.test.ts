import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import type { TaskResult } from '@wivyn/contracts';
import { createResultLookup } from './result-lookup.js';
import type { ResultLookupState } from './result-lookup.js';
const source = readFileSync(new URL('../../TaskWorkspace.tsx', import.meta.url), 'utf8');
const tree = ts.createSourceFile('workspace.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX); let handler = '';
function visit(node: ts.Node) {
  if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(tree) === 'PagedTaskCenter') {
    for (const p of node.attributes.properties) if (ts.isJsxAttribute(p) && p.name.getText(tree) === 'onDetail' && p.initializer && ts.isJsxExpression(p.initializer)) handler = p.initializer.expression!.getText(tree);
  }
  ts.forEachChild(node, visit);
}
visit(tree); assert.ok(handler);
for (const failure of [false, true]) test(`explicit task-detail selection fences an older run result ${failure ? 'failure' : 'success'} before it can restore obsolete content`, async () => {
  const states: ResultLookupState[] = [];
  let release!: (r: TaskResult) => void, reject!: (e: Error) => void;
  const held = new Promise<TaskResult>((yes, no) => { release = yes; reject = no; });
  const resultLookup = createResultLookup(async () => held, s => states.push(s));
  const pending = resultLookup.load({ resultId: 'run-result', taskId: 'run-task', conversationId: 'B' });
  let selected = '', retired = 0;
  const ports = { locked: false, resultLookup, onNavigate: () => { retired++; }, detailController: { async select(b: { taskId: string }) { selected = b.taskId; } } };
  const fn = new Function(...Object.keys(ports), ts.transpileModule('const fn = ' + handler, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText + ';return fn;')(...Object.values(ports));
  fn({ taskId: 'new-task', conversationId: 'B' });
  assert.equal(selected, 'new-task'); assert.equal(retired, 1);
  const before = states.length;
  if (failure) reject(new Error('private failure')); else release({ resultId: 'run-result', taskId: 'run-task', conversationId: 'B' } as TaskResult);
  await pending;
  assert.equal(states.length, before, 'older completion must not emit after another task selection');
  assert.notEqual(states.at(-1)?.status, 'loading', 'superseded unresolved content must be unavailable');
  assert.equal(states.at(-1)?.result, null);
});
