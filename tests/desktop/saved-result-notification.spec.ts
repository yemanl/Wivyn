import { build } from 'esbuild';
import { resolve } from 'node:path';
import { test, expect } from './fixtures.js';

// Supplemental production panel/workspace/root composition with controlled public
// authorization ports. Genuine native/restart journeys stay in action-destinations.
for (const failOldSource of [false, true]) test(`explicit result survives older saved notification and ${failOldSource ? 'failing' : 'successful'} downstream backend`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  const ordinary = (await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId;
  const bundle = await build({ stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'saved-result-notification.tsx', loader: 'tsx', contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { ProactivePanel } from './ProactivePanel';
    import { ActionDestination } from './features/actions/ActionDestination';
    import { useActionNavigation } from './features/actions/use-action-navigation';
    const host = document.createElement('section'); host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Saved result notification workspace');
    Object.assign(host.style, { position: 'fixed', inset: '45px 5px 5px', display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'var(--background)', zIndex: '100' }); document.body.append(host);
    const origin = '00000000-0000-4000-8000-000000000010';
    const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
    const binding = n => ({ conversationId: origin, taskId: id(n) });
    const report = n => ({ resultId: id(n + 100), ...binding(n), requestId: id(n), routineId: null, occurrenceId: null, committedAt: null, sourcesKnown: true, sources: [{ kind: 'action', proposalId: id(n + 200) }],
      answer: n === 2 ? 'T2 report needle\\n' + 'Preserved T2 reading line.\\n'.repeat(90) + 'needle T2 end' : 'Report T' + n });
    const detail = n => ({ task: { schemaVersion: 1, ...binding(n), requestId: id(n), content: n === 0 ? 'Original saved T0' : n === 2 ? 'Explicit T2' : 'Saved T' + n, status: 'completed', reason: 'none', cancelRequested: false, answer: report(n).answer },
      resultId: id(n + 100), archived: false, attentionClosedAt: null, retryOf: null, createdAt: null, settledAt: null, execution: null });
    const summary = n => { const { task, ...lifecycle } = detail(n); const { schemaVersion, content: preview, answer, ...fields } = task; return { ...lifecycle, ...fields, preview }; };
    const item = (itemNumber, taskNumber) => ({ itemId: id(itemNumber), eventId: id(itemNumber), ...binding(taskNumber), routineId: null, target: { kind: 'result', resultId: id(taskNumber + 100) }, createdAt: '2026-10-19T00:00:00.000Z', read: false, hidden: false });
    let navigation = null, stage = 'none', failure = false, held = null;
    host.dataset.held = '0'; host.dataset.savedReads = '0'; host.dataset.oldSourceReads = '0'; host.dataset.supersededTargets = '0'; host.dataset.laterTargets = '0'; host.dataset.mutations = '0';
    const mutate = () => { host.dataset.mutations = String(Number(host.dataset.mutations) + 1); throw new Error('unexpected mutation'); };
    const wait = () => new Promise(resolve => { held = resolve; host.dataset.held = String(Number(host.dataset.held) + 1); });
    const client = { capabilities: async () => [], resident: async () => ({ enabled: false, notifications: false }), pendingProposals: async () => ({ items: [], next: null }),
      inboxFiltered: async () => ({ items: [item(400, 0)], next: null }),
      inboxItem: async ({ itemId }) => {
        if (itemId === id(400)) return item(400, 0);
        if (itemId === id(403)) return item(403, 3);
        if (stage === 'item') await wait();
        return item(itemId === id(401) ? 401 : 402, 1);
      },
      tasks: async () => ({ items: [summary(0), summary(1), summary(2), summary(3)], next: null }),
      task: async b => detail([0, 1, 2, 3].find(n => id(n) === b.taskId)),
      result: async ({ resultId }) => {
        if (resultId === id(101)) {
          host.dataset.savedReads = String(Number(host.dataset.savedReads) + 1);
          if (stage === 'final_result' && host.dataset.savedReads === '2') await wait();
          if (Number(host.dataset.savedReads) > 2) { host.dataset.oldSourceReads = String(Number(host.dataset.oldSourceReads) + 1); if (failure) throw new Error('private downstream failure'); }
          return report(1);
        }
        return report([0, 2, 3].find(n => id(n + 100) === resultId));
      }, admit: mutate, decideInbox: mutate, closeAttention: mutate };
    const action = n => ({ status: 'proposed', reason: 'none', proposal: { schemaVersion: 1, proposalId: id(n + 200), conversationId: origin, operation: 'create_text', workspaceIdentity: 'fixture:1', path: 'same-path.txt', parentIdentity: '1:2', baseline: null,
      content: 'T' + n + ' preview', preview: { before: null, after: 'T' + n + ' preview', diff: '+T' + n }, proposedDigest: 'a'.repeat(64), previewDigest: 'b'.repeat(64), proposalDigest: 'c'.repeat(64), createdAt: 1, expiresAt: 600001 } });
    const actions = { actions: async () => [action(0), action(1), action(2), action(3)], decide: mutate, resume: mutate };
    const platform = async () => ({ resident: 'disabled', notification: 'disabled', navigation });
    function Harness() {
      const nav = useActionNavigation(() => host.querySelector('button:not(:disabled)'));
      return <><p>Ordinary chat A remains selected</p>
        <div className="memory-content" style={{ flex: 1, minHeight: 0, overflow: 'auto' }} hidden={!!nav.target} inert={!!nav.target}>
          <ProactivePanel conversationId={origin} client={client} readPlatform={platform} connected={true} onBack={() => {}} onReference={() => {}} onLocked={() => {}} onAction={nav.openAction}
            onTaskTarget={b => { if (b.taskId === id(1)) host.dataset.supersededTargets = String(Number(host.dataset.supersededTargets) + 1); if (b.taskId === id(3)) host.dataset.laterTargets = String(Number(host.dataset.laterTargets) + 1); }} />
        </div>
        {nav.target && <div className="memory-content" style={{ flex: 1, minHeight: 0 }}><ActionDestination target={nav.target} focusOnOpen={nav.focusOnOpen} connected={true} client={actions} onBack={nav.closeAction} /></div>}</>;
    }
    host.addEventListener('saved-notification-control', e => {
      const command = e.detail;
      if (command.kind === 'start') { stage = command.stage; failure = command.failure; host.dataset.savedReads = '0'; navigation = id(command.stage === 'item' ? 401 : 402); }
      if (command.kind === 'release') { stage = 'none'; navigation = null; const resolve = held; held = null; resolve(); }
      if (command.kind === 'later') { stage = 'none'; navigation = id(403); }
    });
    const root = createRoot(host); host.addEventListener('saved-notification-dispose', () => { flushSync(() => root.unmount()); host.remove(); }); flushSync(() => root.render(<Harness />));
  ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const host = page.getByRole('region', { name: 'Saved result notification workspace', exact: true });
  const control = (kind: string, stage = 'none') => host.evaluate((el, command) => el.dispatchEvent(new CustomEvent('saved-notification-control', { detail: command })), { kind, stage, failure: failOldSource });
  const report = host.getByRole('region', { name: 'Committed task result', exact: true });
  const reader = report.getByRole('region', { name: 'Scrollable committed answer', exact: true });
  const query = report.getByRole('textbox', { name: 'Find saved result text', exact: true });
  const reference = report.getByRole('button', { name: 'Review file action', exact: true });
  const exact = host.getByRole('region', { name: 'Exact file action destination', exact: true });
  try {
    const inbox = host.getByRole('region', { name: 'Inbox', exact: true });
    await inbox.getByRole('list', { name: 'Saved updates' }).getByRole('button', { name: 'Task result', exact: true }).click();
    await inbox.getByRole('button', { name: 'Open task result', exact: true }).click();
    await expect(reader).toHaveText('Report T0');
    for (const [index, stage] of ['item', 'final_result'].entries()) {
      await control('start', stage); await expect(host).toHaveAttribute('data-held', String(index + 1));
      const row = host.getByRole('list', { name: 'Task summaries' }).getByRole('listitem').filter({ hasText: 'Explicit T2' });
      await row.getByRole('button', { name: 'View committed result', exact: true }).click();
      await expect(reader).toContainText('T2 report needle');
      await report.getByRole('button', { name: 'Find in result', exact: true }).click(); await query.fill('needle'); await query.press('Enter');
      await expect(report.getByRole('search', { name: 'Find in result' }).getByRole('status')).toHaveText('2 of 2');
      await reader.evaluate(el => { el.scrollTop = 120; el.dispatchEvent(new Event('scroll')); });
      const top = await reader.evaluate(el => el.scrollTop); expect(top).toBeGreaterThan(0);
      const offset = await reader.locator('mark[data-active="true"]').getAttribute('data-result-offset');
      await reference.evaluate((el, marker) => { el.dataset.sourceProbe = marker; }, String(index));
      await query.focus(); const reads = await host.getAttribute('data-saved-reads'); await control('release');
      let stable = 0;
      await expect.poll(async () => {
        await expect(host).toHaveAttribute('data-superseded-targets', '0'); await expect(host).toHaveAttribute('data-old-source-reads', '0');
        await expect(host).toHaveAttribute('data-saved-reads', reads!); await expect(query).toBeFocused();
        await expect(reader).toContainText('T2 report needle'); return ++stable;
      }, { intervals: [100] }).toBe(3);
      await expect(query).toHaveValue('needle'); expect(await reader.evaluate(el => el.scrollTop)).toBe(top);
      await expect(reader.locator('mark[data-active="true"]')).toHaveAttribute('data-result-offset', offset!);
      await expect(reference).toHaveAttribute('data-source-probe', String(index));
      await reference.focus(); await page.keyboard.press('Enter'); await expect(exact).toContainText('T2 preview'); await expect(exact).not.toContainText('T1 preview');
      await exact.getByRole('button', { name: 'Back to source', exact: true }).click(); await expect(reference).toBeFocused();
      await expect(query).toHaveValue('needle'); await expect(report.getByRole('search', { name: 'Find in result' }).getByRole('status')).toHaveText('2 of 2');
      expect(await reader.evaluate(el => el.scrollTop)).toBe(top); await expect(reference).toHaveAttribute('data-source-probe', String(index));
    }
    await expect(host).toHaveAttribute('data-mutations', '0'); expect(desktop.calls()).toBe(0);
    expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(ordinary);
    await desktop.capture(failOldSource ? 'saved-result-notification-failure-retired' : 'saved-result-notification-success-retired');
    await control('later'); await expect(reader).toHaveText('Report T3'); await expect(host).toHaveAttribute('data-later-targets', '1');
    await expect(host).toHaveAttribute('data-superseded-targets', '0'); await expect(host).toHaveAttribute('data-old-source-reads', '0'); await expect(host).toHaveAttribute('data-mutations', '0');
  } finally { await host.evaluate(el => el.dispatchEvent(new Event('saved-notification-dispose'))); }
});
