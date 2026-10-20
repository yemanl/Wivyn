import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function source(relative: string) {
  const path = new URL(relative, import.meta.url);
  return ts.createSourceFile(path.pathname, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}
function executable(code: string, ports: Record<string, unknown>) {
  return new Function(...Object.keys(ports), ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(...Object.values(ports));
}

test('Result Find retained-admission setup awaits the shell launcher focus return before ordinary keyboard submission', async () => {
  const spec = source('../../../../../tests/desktop/result-find.spec.ts');
  const root = source('../../main.tsx');
  let setup = '', back = '';
  function visitSpec(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(spec) === 'test' && ts.isStringLiteral(node.arguments[0]!) && node.arguments[0].text.includes('unresolved ordinary admission')) {
      const callback = node.arguments[1]; assert.ok(callback && ts.isArrowFunction(callback) && ts.isBlock(callback.body));
      const statements = callback.body.statements;
      const end = statements.findIndex(s => ts.isVariableStatement(s) && s.declarationList.declarations.some(d => d.name.getText(spec) === 'bytes'));
      assert.ok(end > 0); setup = statements.slice(0, end).map(s => s.getText(spec)).join('\n');
    }
    ts.forEachChild(node, visitSpec);
  }
  function visitRoot(node: ts.Node) {
    if (ts.isJsxAttribute(node) && node.name.getText(root) === 'onBack' && node.initializer && ts.isJsxExpression(node.initializer) && node.initializer.expression?.getText(root).includes('setProactiveOpen(false)')) back = node.initializer.expression.getText(root);
    ts.forEachChild(node, visitRoot);
  }
  visitSpec(spec); visitRoot(root); assert.ok(setup); assert.ok(back);
  const frames: (() => void)[] = [];
  let panelOpen = true, focus = 'back', text = '', submissions = 0, awaitedReturn = false;
  const shellBack = executable('return (' + back + ');', {
    setProactiveOpen(value: boolean) { panelOpen = value; },
    requestAnimationFrame(callback: () => void) { frames.push(callback); },
    proactiveButton: { current: { focus() { focus = 'launcher'; } } },
  }) as () => void;
  const frame = () => { for (const callback of frames.splice(0)) callback(); };
  const getByRole = (_role: string, options?: { name: string; exact?: boolean }) => ({
    name: options?.name,
    async click() { assert.equal(options?.name, 'Back to conversation'); shellBack(); },
  });
  const page = { getByRole, evaluate: (fn: () => unknown) => executable('return (' + fn.toString() + ')();', { window: { wivyn: { automaticMemory: { async setEnabled(value: boolean) { assert.equal(value, false); } } } } }) };
  const editor = () => ({
    async fill(value: string) { assert.equal(panelOpen, false); focus = 'message'; text = value; },
    async press(key: string) {
      assert.equal(key, 'Enter'); focus = 'message';
      // Locator.press focuses its target before dispatch. A pending shell frame
      // can run between that focus and keyboard delivery, activating the launcher.
      frame();
      if (focus === 'message') submissions++;
      else if (focus === 'launcher') panelOpen = true;
    },
  });
  const expectPort = (locator: ReturnType<typeof getByRole>) => ({
    async toBeFocused() { frame(); assert.equal(locator.name, 'Routines & inbox'); assert.equal(focus, 'launcher'); awaitedReturn = true; },
    async toHaveCount(count: number) { assert.equal(locator.name, 'Routines and inbox'); assert.equal(Number(panelOpen), count); },
    async toContainText(expected: string) {
      assert.equal(expected, 'Admission unknown');
      assert.equal(submissions, 1, 'Back focus ran during Enter: the original ordinary request was never submitted');
    },
  });
  await executable('return (async () => {' + setup + '})();', {
    desktop: { answer() {}, async launch() { return { page }; } }, REPORT: 'synthetic saved report',
    page, editor, expect: expectPort, async openPanel() {}, async createTask() { return { taskId: 'saved-task' }; }, async committed() { return { resultId: 'saved-result' }; },
  });
  assert.equal(awaitedReturn, true); assert.equal(panelOpen, false); assert.equal(submissions, 1);
  assert.equal(text, 'Retained original ordinary request'); assert.equal(frames.length, 0);
});
