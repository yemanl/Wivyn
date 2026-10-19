import { build } from 'esbuild';
import { resolve } from 'node:path';
import { test, expect } from './fixtures.js';

// Supplemental ordering/preservation evidence: actual production components in
// Electron with held public ports. Genuine native/restart evidence is separate.
for (const oldFailure of [false, true]) test(`saved task detail cannot ${oldFailure ? 'clear' : 'replace'} the newer Action source result`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  const ordinary = (await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId;
  const bundle = await build({ stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'task-result-ordering.tsx', loader: 'tsx', contents: `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { TaskWorkspace } from './TaskWorkspace';
    import { ActionDestination } from './features/actions/ActionDestination';
    import { useActionNavigation } from './features/actions/use-action-navigation';
    const host = document.createElement('section'); host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Task result navigation workspace');
    Object.assign(host.style, { position: 'fixed', inset: '45px 5px 5px', overflow: 'hidden', display: 'flex', flexDirection: 'column', background: 'var(--background)', zIndex: '100' }); document.body.append(host);
    const origin = '00000000-0000-4000-8000-000000000010';
    const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
    const resultId = n => id(n + 100), proposalId = n => id(n + 200);
    const binding = n => ({ taskId: id(n), conversationId: origin });
    const content = n => n === 1 ? 'Saved target T1' : n === 2 ? 'Newer explicit T2' : 'New saved target T3';
    const report = n => ({ resultId: resultId(n), taskId: id(n), conversationId: origin, requestId: id(n), routineId: null, occurrenceId: null,
      answer: n === 2 ? 'T2 report needle\\n' + 'Retained T2 reading line.\\n'.repeat(90) + 'needle T2 end' : 'Report T' + n,
      committedAt: null, sourcesKnown: true, sources: [{ kind: 'action', proposalId: proposalId(n) }] });
    const detail = n => ({ task: { schemaVersion: 1, ...binding(n), requestId: id(n), content: content(n), status: 'completed', reason: 'none', cancelRequested: false, answer: report(n).answer },
      resultId: resultId(n), archived: false, attentionClosedAt: null, retryOf: null, createdAt: null, settledAt: null, execution: null });
    const summary = n => { const { task, ...lifecycle } = detail(n); const { schemaVersion, content: preview, answer, ...fields } = task; return { ...lifecycle, ...fields, preview }; };
    const held = []; let released = false, failOldResult = false;
    host.dataset.detailReads = '0'; host.dataset.oldResultReads = '0'; host.dataset.thirdResultReads = '0'; host.dataset.mutations = '0';
    const mutate = () => { host.dataset.mutations = String(Number(host.dataset.mutations) + 1); throw new Error('unexpected mutation'); };
    const client = { capabilities: async () => [], tasks: async () => ({ items: [summary(1), summary(2), summary(3)], next: null }),
      task: async b => {
        if (b.taskId !== id(1)) return detail(3);
        host.dataset.detailReads = String(Number(host.dataset.detailReads) + 1);
        if (released) return detail(1);
        return new Promise(resolve => held.push(resolve));
      },
      result: async ({ resultId: value }) => {
        if (value === resultId(1)) { host.dataset.oldResultReads = String(Number(host.dataset.oldResultReads) + 1); if (failOldResult) throw new Error('private old-result failure'); return report(1); }
        if (value === resultId(3)) { host.dataset.thirdResultReads = String(Number(host.dataset.thirdResultReads) + 1); return report(3); }
        return report(2);
      }, admit: mutate, closeAttention: mutate };
    const action = n => ({ status: 'proposed', reason: 'none', proposal: { schemaVersion: 1, proposalId: proposalId(n), conversationId: origin, operation: 'create_text', workspaceIdentity: 'fixture:1', path: 'same-path.txt', parentIdentity: '1:2', baseline: null,
      content: 'T' + n + ' proposal preview', preview: { before: null, after: 'T' + n + ' proposal preview', diff: '+T' + n }, proposedDigest: 'a'.repeat(64), previewDigest: 'b'.repeat(64), proposalDigest: 'c'.repeat(64), createdAt: 1, expiresAt: 600001 } });
    const actions = { actions: async () => [action(1), action(2), action(3)], decide: mutate, resume: mutate };
    function Harness() {
      const [target, setTarget] = useState(binding(1));
      const nav = useActionNavigation(() => host.querySelector('button'));
      return <><button disabled={!!nav.target} onClick={() => setTarget(binding(3))}>Navigate third saved task</button>
        <div className="memory-content" style={{ flex: 1, minHeight: 0, overflow: 'auto' }} hidden={!!nav.target} inert={!!nav.target}>
          <TaskWorkspace conversationId={origin} target={target} connected={true} client={client} onAction={nav.openAction} />
        </div>
        {nav.target && <div className="memory-content" style={{ flex: 1, minHeight: 0 }}><ActionDestination target={nav.target} focusOnOpen={nav.focusOnOpen} connected={true} client={actions} onBack={nav.closeAction} /></div>}</>;
    }
    host.addEventListener('result-nav-release', e => { failOldResult = e.detail.failure; released = true; for (const resolve of held.splice(0)) resolve(detail(1)); });
    const root = createRoot(host); host.addEventListener('result-nav-dispose', () => { flushSync(() => root.unmount()); host.remove(); }); flushSync(() => root.render(<Harness />));
  ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const host = page.getByRole('region', { name: 'Task result navigation workspace', exact: true });
  const report = host.getByRole('region', { name: 'Committed task result', exact: true });
  const reader = report.getByRole('region', { name: 'Scrollable committed answer', exact: true });
  const find = report.getByRole('textbox', { name: 'Find saved result text', exact: true });
  const launch = report.getByRole('button', { name: 'Review file action', exact: true });
  const exact = host.getByRole('region', { name: 'Exact file action destination', exact: true });
  try {
    await expect.poll(async () => Number(await host.getAttribute('data-detail-reads'))).toBeGreaterThan(0);
    const row = host.getByRole('list', { name: 'Task summaries' }).getByRole('listitem').filter({ hasText: 'Newer explicit T2' });
    await row.getByRole('button', { name: 'View committed result', exact: true }).click();
    await expect(reader).toContainText('T2 report needle');
    await report.getByRole('button', { name: 'Find in result', exact: true }).click();
    await find.fill('needle'); await find.press('Enter');
    await expect(report.getByRole('search', { name: 'Find in result' }).getByRole('status')).toHaveText('2 of 2');
    await reader.evaluate(el => { el.scrollTop = 120; el.dispatchEvent(new Event('scroll')); });
    const top = await reader.evaluate(el => el.scrollTop); expect(top).toBeGreaterThan(0);
    const offset = await reader.locator('mark[data-active="true"]').getAttribute('data-result-offset');
    await launch.evaluate(el => { el.dataset.returnProbe = 'T2'; });
    await launch.focus(); await page.keyboard.press('Enter');
    const heading = exact.getByRole('heading', { name: 'Exact file action', exact: true });
    await expect(heading).toBeFocused(); await expect(exact).toContainText('T2 proposal preview');
    await host.evaluate((el, failure) => el.dispatchEvent(new CustomEvent('result-nav-release', { detail: { failure } })), oldFailure);
    // The actual held detail has committed before checking the subsequent effect.
    await expect(host.locator('.task-exact-detail [aria-label="Saved task instructions"]')).toHaveText('Saved target T1');
    let stable = 0;
    await expect.poll(async () => {
      await expect(host).toHaveAttribute('data-old-result-reads', '0');
      await expect(host.locator('.result-answer')).toHaveAttribute('data-result-id', '00000000-0000-4000-8000-000000000102');
      await expect(heading).toBeFocused(); await expect(exact).toContainText('T2 proposal preview');
      return ++stable;
    }, { intervals: [100] }).toBe(3);
    await expect(exact).not.toContainText('T1 proposal preview');
    await exact.getByRole('button', { name: 'Back to source', exact: true }).click();
    await expect(launch).toBeFocused(); await expect(launch).toHaveAttribute('data-return-probe', 'T2');
    await expect(find).toHaveValue('needle');
    await expect(report.getByRole('search', { name: 'Find in result' }).getByRole('status')).toHaveText('2 of 2');
    expect(await reader.evaluate(el => el.scrollTop)).toBe(top);
    await expect(reader.locator('mark[data-active="true"]')).toHaveAttribute('data-result-offset', offset!);
    await expect(reader).toContainText('T2 report needle');
    await expect(host).toHaveAttribute('data-mutations', '0'); expect(desktop.calls()).toBe(0);
    expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(ordinary);
    await desktop.capture(oldFailure ? 'task-result-old-failure-retired' : 'task-result-old-success-retired');
    await host.getByRole('button', { name: 'Navigate third saved task', exact: true }).click();
    await expect(reader).toHaveText('Report T3'); await expect(host).toHaveAttribute('data-third-result-reads', '1');
    await expect(host).toHaveAttribute('data-old-result-reads', '0'); await expect(host).toHaveAttribute('data-mutations', '0');
  } finally { await host.evaluate(el => el.dispatchEvent(new Event('result-nav-dispose'))); }
});
