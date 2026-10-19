import { build } from 'esbuild';
import { resolve } from 'node:path';
import { test, expect } from './fixtures.js';

// Supplemental mounted public-port ordering evidence. The shared fixture and
// genuine native/publication/restart journeys remain unchanged.
for (const failFresh of [false, true]) test(`later original saved result ${failFresh ? 'reports fresh unavailability' : 'reopens the same task and its exact Action'}`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  const ordinary = (await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId;
  const bundle = await build({ stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'repeated-saved-result.tsx', loader: 'tsx', contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { ProactivePanel } from './ProactivePanel';
    import { ActionDestination } from './features/actions/ActionDestination';
    import { useActionNavigation } from './features/actions/use-action-navigation';
    const host = document.createElement('section'); host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Repeated saved result workspace');
    Object.assign(host.style, { position: 'fixed', inset: '45px 5px 5px', display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'var(--background)', zIndex: '100' }); document.body.append(host);
    const origin = '00000000-0000-4000-8000-000000000010';
    const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
    const binding = n => ({ conversationId: origin, taskId: id(n) });
    const report = n => ({ resultId: id(n + 100), ...binding(n), requestId: id(n), routineId: null, occurrenceId: null, committedAt: null, sourcesKnown: true, sources: [{ kind: 'action', proposalId: id(n + 200) }],
      answer: n === 1 ? 'Saved report T1' : 'T2 report needle\\n' + 'T2 reading line.\\n'.repeat(90) + 'needle T2 end' });
    const detail = n => ({ task: { schemaVersion: 1, ...binding(n), requestId: id(n), content: n === 1 ? 'Saved T1 task' : 'Explicit T2 task', status: 'completed', reason: 'none', cancelRequested: false, answer: report(n).answer },
      resultId: id(n + 100), archived: false, attentionClosedAt: null, retryOf: null, createdAt: null, settledAt: null, execution: null });
    const details = [null, detail(1), detail(2)], reports = [null, report(1), report(2)];
    const summary = n => { const { task, ...lifecycle } = details[n]; const { schemaVersion, content: preview, answer, ...fields } = task; return { ...lifecycle, ...fields, preview }; };
    const saved = { itemId: id(400), eventId: id(400), ...binding(1), routineId: null, target: { kind: 'result', resultId: id(101) }, createdAt: '2026-10-19T00:00:00.000Z', read: false, hidden: false };
    let navigation = null, repeating = false, failure = false, heldDetails = [];
    for (const name of ['detailReads', 'historyReads', 'platformReads', 'initialSources', 'accepted', 'freshAuthorizations', 'freshSources', 'mutations']) host.dataset[name] = '0';
    const increment = name => host.dataset[name] = String(Number(host.dataset[name]) + 1);
    const mutate = () => { increment('mutations'); throw new Error('unexpected mutation'); };
    const client = { capabilities: async () => [], pendingProposals: async () => ({ items: [], next: null }), resident: async () => ({ enabled: false, notifications: false }),
      inboxFiltered: async () => ({ items: [saved], next: null }), inboxItem: async () => saved,
      tasks: async () => { increment('historyReads'); return { items: [summary(1), summary(2)], next: null }; },
      task: async b => { if (b.taskId !== id(1)) return details[2]; increment('detailReads'); if (repeating) await new Promise(resolve => { heldDetails.push(resolve); }); return details[1]; },
      result: async ({ resultId }) => {
        if (resultId !== id(101)) return reports[2];
        if (!repeating) { increment('initialSources'); return reports[1]; }
        increment('freshAuthorizations');
        if (Number(host.dataset.freshAuthorizations) <= 2) return reports[1];
        increment('freshSources'); if (failure) throw new Error('private fresh-result failure'); return reports[1];
      }, admit: mutate, decideInbox: mutate, closeAttention: mutate };
    const action = n => ({ status: 'proposed', reason: 'none', proposal: { schemaVersion: 1, proposalId: id(n + 200), conversationId: origin, operation: 'create_text', workspaceIdentity: 'fixture:1', path: 'same-path.txt', parentIdentity: '1:2', baseline: null,
      content: 'T' + n + ' immutable preview', preview: { before: null, after: 'T' + n + ' immutable preview', diff: '+T' + n }, proposedDigest: 'a'.repeat(64), previewDigest: 'b'.repeat(64), proposalDigest: 'c'.repeat(64), createdAt: 1, expiresAt: 600001 } });
    const actions = { actions: async () => [action(1), action(2)], decide: mutate, resume: mutate };
    const platform = async () => { increment('platformReads'); return { resident: 'disabled', notification: 'disabled', navigation }; };
    function Harness() {
      const nav = useActionNavigation(() => host.querySelector('button:not(:disabled)'));
      return <><p>Ordinary chat A stays selected</p>
        <div className="memory-content" style={{ flex: 1, minHeight: 0, overflow: 'auto' }} hidden={!!nav.target} inert={!!nav.target}>
          <ProactivePanel conversationId={origin} client={client} readPlatform={platform} connected={true} onBack={() => {}} onReference={() => {}} onLocked={() => {}} onAction={nav.openAction} onTaskTarget={() => increment('accepted')} />
        </div>
        {nav.target && <div className="memory-content" style={{ flex: 1, minHeight: 0 }}><ActionDestination target={nav.target} focusOnOpen={nav.focusOnOpen} connected={true} client={actions} onBack={nav.closeAction} /></div>}</>;
    }
    host.addEventListener('repeat-saved-control', e => {
      if (e.detail.kind === 'notify') { repeating = true; failure = e.detail.failure; navigation = saved.itemId; }
      if (e.detail.kind === 'release') { navigation = null; const pending = heldDetails; heldDetails = []; for (const resolve of pending) resolve(); }
    });
    const root = createRoot(host); host.addEventListener('repeat-saved-dispose', () => { flushSync(() => root.unmount()); host.remove(); }); flushSync(() => root.render(<Harness />));
  ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const host = page.getByRole('region', { name: 'Repeated saved result workspace', exact: true });
  const control = (kind: string) => host.evaluate((el, detail) => el.dispatchEvent(new CustomEvent('repeat-saved-control', { detail })), { kind, failure: failFresh });
  const result = host.getByRole('region', { name: 'Committed task result', exact: true });
  const reader = result.getByRole('region', { name: 'Scrollable committed answer', exact: true });
  const query = result.getByRole('textbox', { name: 'Find saved result text', exact: true });
  const instructions = host.getByLabel('Task instructions', { exact: true });
  try {
    const inbox = host.getByRole('region', { name: 'Inbox', exact: true });
    await inbox.getByRole('list', { name: 'Saved updates' }).getByRole('button', { name: 'Task result', exact: true }).click();
    await inbox.getByRole('button', { name: 'Open task result', exact: true }).click(); await expect(reader).toHaveText('Saved report T1');
    await expect(host).toHaveAttribute('data-accepted', '1');
    const initialDetails = Number(await host.getAttribute('data-detail-reads')); expect(initialDetails).toBeGreaterThan(0);
    await instructions.fill('Unconfirmed task draft stays here'); await instructions.evaluate(el => { el.dataset.draftProbe = 'original-control'; });
    const row = host.getByRole('list', { name: 'Task summaries' }).getByRole('listitem').filter({ hasText: 'Explicit T2 task' });
    await row.getByRole('button', { name: 'View committed result', exact: true }).click();
    await result.getByRole('button', { name: 'Find in result', exact: true }).click(); await query.fill('needle'); await query.press('Enter');
    await expect(result.getByRole('search', { name: 'Find in result' }).getByRole('status')).toHaveText('2 of 2');
    await reader.evaluate(el => { el.scrollTop = 120; el.dispatchEvent(new Event('scroll')); });
    const top = await reader.evaluate(el => el.scrollTop); expect(top).toBeGreaterThan(0); await query.focus();
    const originalReads = await host.getAttribute('data-initial-sources');
    const history = Number(await host.getAttribute('data-history-reads')), polls = Number(await host.getAttribute('data-platform-reads'));
    await expect.poll(async () => Number(await host.getAttribute('data-history-reads'))).toBeGreaterThan(history);
    await expect.poll(async () => Number(await host.getAttribute('data-platform-reads'))).toBeGreaterThan(polls);
    await expect(query).toBeFocused(); await expect(query).toHaveValue('needle'); await expect(reader).toContainText('T2 report needle');
    expect(await reader.evaluate(el => el.scrollTop)).toBe(top); await expect(host).toHaveAttribute('data-initial-sources', originalReads!);
    await control('notify'); await expect(host).toHaveAttribute('data-accepted', '2');
    await expect.poll(async () => Number(await host.getAttribute('data-detail-reads'))).toBeGreaterThan(initialDetails);
    await expect(host).toHaveAttribute('data-fresh-sources', '0'); await expect(host.locator('.result-answer')).toHaveCount(0);
    await expect(host.getByText('Reading authoritative task detail…', { exact: true })).toBeVisible();
    await control('release'); await expect(host).toHaveAttribute('data-fresh-sources', '1');
    await expect(instructions).toHaveValue('Unconfirmed task draft stays here'); await expect(instructions).toHaveAttribute('data-draft-probe', 'original-control');
    if (failFresh) {
      await expect(host.getByText('Committed result unavailable. Refresh authoritative Engine state.', { exact: true })).toBeVisible();
      await expect(result).toHaveCount(0); await expect(query).toHaveCount(0); await expect(host).not.toContainText('private fresh-result failure');
    } else {
      await expect(reader).toHaveText('Saved report T1'); await expect(query).toHaveCount(0);
      await result.getByRole('button', { name: 'Review file action', exact: true }).focus(); await page.keyboard.press('Enter');
      const exact = host.getByRole('region', { name: 'Exact file action destination', exact: true });
      await expect(exact).toContainText('T1 immutable preview'); await expect(exact).toContainText('00000000-0000-4000-8000-000000000201');
      await expect(exact).not.toContainText('T2 immutable preview'); await exact.getByRole('button', { name: 'Back to source', exact: true }).click();
      await expect(reader).toHaveText('Saved report T1'); await expect(result.getByRole('button', { name: 'Review file action', exact: true })).toBeFocused();
    }
    await expect(host).toHaveAttribute('data-mutations', '0'); expect(desktop.calls()).toBe(0);
    expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(ordinary);
    await desktop.capture(failFresh ? 'same-saved-result-fresh-unavailable' : 'same-saved-result-fresh-action');
  } finally { await host.evaluate(el => el.dispatchEvent(new Event('repeat-saved-dispose'))); }
});
