import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_EXECUTION_BUDGET } from '@wivyn/contracts';
import type { InboxItem, TaskResult } from '@wivyn/contracts';
import { createInboxPages } from '../inbox/page-controller.js';
import { createManualConfiguration } from './manual-configuration.js';
import { ManualTaskConfiguration } from './ManualTaskConfiguration.js';
import { TaskResultView } from './TaskHistory.js';
import { refuseResult } from './result-staging.js';

// Execute the spec's actual helper/assertion with controlled ports. These are
// ordering/selector diagnostics, not mounted DOM or actual Electron evidence.
function desktopSource(file: string) {
  const text = readFileSync(new URL(`../../../../../tests/desktop/${file}`, import.meta.url), 'utf8');
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
}
function executable(code: string, ports: Record<string, unknown>) {
  return new Function(...Object.keys(ports), ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(...Object.values(ports));
}
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const report: TaskResult = { resultId: id(1), taskId: id(2), conversationId: id(3), requestId: id(4), answer: 'exact report', committedAt: null, routineId: null, occurrenceId: null, sources: [], sourcesKnown: false };
const update = (resultId: string, n: number): InboxItem => ({ itemId: id(n), eventId: id(n + 10), conversationId: report.conversationId, taskId: report.taskId, routineId: null, target: { kind: 'result', resultId }, read: false, hidden: false, createdAt: '2026-10-19T00:00:00.000Z' });

test('native Inbox setup waits for the exact delivered report before its one explicit page refresh', async () => {
  const source = desktopSource('result-staging.spec.ts');
  const helper = source.statements.find((n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n) && n.name?.text === 'openRoute');
  assert.ok(helper);
  let delivered = false, refreshes = 0, reads = 0, selections = 0;
  const catalog = () => ({ items: delivered ? [update(report.resultId, 5)] : [update(id(99), 6)], next: null });
  const pages = createInboxPages(async () => catalog(), () => {});
  // The panel has already read an earlier first page before delivery settles.
  // Another result is deliberately available to catch a kind-only readiness test.
  await pages.refresh();
  const windowPort = { wivyn: { proactive: { inbox: async () => { reads++; return catalog(); } } } };
  const getByRole = (role: string, options: { name: string }) => ({
    getByRole,
    async click() {
      if (options.name === 'Refresh inbox') { refreshes++; await pages.refresh(); }
      if (options.name === 'Task result') {
        assert.ok(pages.getSnapshot().page?.items.some(i => i.target.kind === 'result' && i.target.resultId === report.resultId), 'the one refresh ran before exact Inbox delivery');
        selections++;
      }
    },
  });
  const page = { getByRole, locator(selector: string) { assert.equal(selector, '.result-answer'); return 'report-identity'; }, evaluate: (fn: (id: string) => unknown, resultId: string) => executable('return (' + fn.toString() + ')(resultId);', { window: windowPort, resultId }) };
  const expectPort = Object.assign((value: unknown) => ({
    async toHaveText(text: string) { assert.equal(value, 'report-region'); assert.equal(text, 'exact report'); },
    async toHaveAttribute(name: string, expected: string) { assert.equal(value, 'report-identity'); assert.equal(name, 'data-result-id'); assert.equal(expected, report.resultId); },
  }), {
    poll: (read: () => Promise<unknown>) => ({ async toBe(expected: boolean) {
      assert.equal(await read(), false, 'an unrelated result is not readiness for this report');
      delivered = true; assert.equal(await read(), expected);
    } }),
  });
  await executable(helper.getText(source) + '; return openRoute(page, "inbox", resultId);', { page, resultId: report.resultId, expect: expectPort, resultRegion: () => 'report-region', REPORT: report.answer });
  assert.equal(reads, 2); assert.equal(refreshes, 1); assert.equal(selections, 1);
});

for (const initial of ['empty', 'unrelated'] as const) test(`native report setup settles exact Inbox delivery before no-mutation baselines (${initial} catalog)`, async () => {
  const source = desktopSource('result-staging.spec.ts');
  const helper = source.statements.find((n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n) && n.name?.text === 'setup');
  assert.ok(helper);
  let delivered = false, inboxReads = 0, taskReads = 0;
  const unrelated = initial === 'unrelated' ? [update(id(99), 6)] : [];
  const catalog = () => ({ items: delivered ? [...unrelated, update(report.resultId, 5)] : unrelated, next: null });
  const windowPort = { wivyn: {
    automaticMemory: { async setEnabled(value: boolean) { assert.equal(value, false); } },
    async listConversations() { return { selectedConversationId: report.conversationId }; },
    proactive: {
      async tasks() { taskReads++; return { items: [{ status: 'completed', resultId: report.resultId }], next: null }; },
      async result(input: { resultId: string }) { assert.equal(input.resultId, report.resultId); return report; },
      async inbox() { inboxReads++; return catalog(); },
    },
  } };
  const page = {
    getByRole() { return { async fill() {}, async click() {} }; },
    evaluate: (fn: (input: unknown) => unknown, input: unknown) => executable('return (' + fn.toString() + ')(input);', { window: windowPort, input }),
  };
  const expectPort = Object.assign((value: unknown) => ({
    async toHaveText(text: string) { assert.equal(value, 'report-region'); assert.equal(text, report.answer); },
  }), {
    poll: (read: () => Promise<unknown>) => ({ async toBe(expected: unknown) {
      // Commitment/report rendering are already available; the independent
      // delivery wake occurs only after two reads of the earlier Inbox page.
      for (let attempt = 0; attempt < 3; attempt++) {
        const value = await read();
        if (value === expected) return;
        if (inboxReads === 2) delivered = true;
      }
      assert.fail('exact Inbox delivery never became ready');
    } }),
  });
  const opened = await executable(helper.getText(source) + '; return setup(desktop, page);', {
    desktop: {}, page, expect: expectPort, message: () => ({ async fill() {} }), resultRegion: () => 'report-region', REPORT: report.answer,
  });
  assert.equal(opened.result, report); assert.ok(taskReads > 0);
  // Reproduce the host comparison: a baseline taken after setup must already
  // contain this report, so the normal delivery wake cannot look like a click
  // changed the Inbox. Preserve the original whole-page equality assertion.
  const baseline = await windowPort.wivyn.proactive.inbox();
  delivered = true;
  assert.deepEqual(await windowPort.wivyn.proactive.inbox(), baseline, 'setup returned before the exact report delivery settled');
  assert.equal(inboxReads, 5, 'readiness must reject both an empty page and an unrelated result');
});

test('supplemental race refusal assertion remains exact with an independent capability-discovery alert', async () => {
  const controller = createManualConfiguration(async () => { throw new Error('unavailable'); }, DEFAULT_EXECUTION_BUDGET, { conversationId: report.conversationId, content: 'task', retryOf: null });
  await controller.refresh();
  const config = renderToStaticMarkup(React.createElement(ManualTaskConfiguration, { controller, state: controller.state(), disabled: false, onReview: () => false }));
  const refusal = refuseResult('retained'); assert.equal(refusal.status, 'refused');
  const result = renderToStaticMarkup(React.createElement(TaskResultView, { result: report, busy: false, onReference() {}, referenceError: refusal.message }));
  const alerts = (html: string) => [...html.matchAll(/<p role="alert">([^<]+)<\/p>/g)].map(m => m[1]!);
  const configurationAlerts = alerts(config), reportAlerts = alerts(result);
  assert.equal(configurationAlerts.length, 1); assert.match(configurationAlerts[0]!, /Capability discovery unavailable/);
  assert.equal(reportAlerts.length, 1); assert.match(reportAlerts[0]!, /retained admission/);
  assert.match(result, /<section aria-label="Committed task result"/);
  const host = { getByRole(role: string, options?: { name: string; exact: boolean }): unknown {
    if (role === 'alert') return [...configurationAlerts, ...reportAlerts];
    assert.equal(role, 'region'); assert.deepEqual(options, { name: 'Committed task result', exact: true });
    return { getByRole(role: string) { assert.equal(role, 'alert'); return reportAlerts; } };
  } };
  const source = desktopSource('result-staging-races.spec.ts'); let assertion = '';
  function visit(node: ts.Node) {
    if (ts.isAwaitExpression(node) && ts.isCallExpression(node.expression) && ts.isPropertyAccessExpression(node.expression.expression) && node.expression.expression.name.text === 'toContainText' && node.expression.arguments[0]?.getText(source) === "'retained admission'") assertion = node.getText(source);
    ts.forEachChild(node, visit);
  }
  visit(source); assert.ok(assertion);
  await executable('return (async () => {' + assertion + ';})();', { host, expect: (matches: string[]) => ({ async toContainText(text: string) { assert.equal(matches.length, 1, 'strict alert locator must resolve only the report refusal'); assert.ok(matches[0]!.includes(text)); } }) });
});
