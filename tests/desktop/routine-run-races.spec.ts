import { build } from 'esbuild';
import { resolve } from 'node:path';
import { test, expect } from './fixtures.js';

// Supplemental mounted production-component evidence with held public ports.
// Genuine Harness/SQLite binding and process restart live in routine-runs.spec.ts.
for (const boundary of ['detail', 'result'] as const) for (const failure of [false, true]) test(`routine run ${boundary} ${failure ? 'failure' : 'success'} cannot cross Back/new selection; repeat opens afresh`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(760, 560));
  const selected = (await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId;
  const bundle = await build({ stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'routine-run-races.tsx', loader: 'tsx', contents: `
    import React from 'react'; import { createRoot } from 'react-dom/client'; import { flushSync } from 'react-dom';
    import { ProactivePanel } from './ProactivePanel';
    import { ActionDestination } from './features/actions/ActionDestination'; import { useActionNavigation } from './features/actions/use-action-navigation';
    const boundary = ${JSON.stringify(boundary)}, failure = ${failure};
    const host = document.createElement('section'); host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Routine run race workspace');
    Object.assign(host.style, { position: 'fixed', inset: '40px 4px 4px', background: 'var(--background)', zIndex: '100', display: 'flex', flexDirection: 'column', overflow: 'hidden' }); document.body.append(host);
    const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0'); const origin = id(10);
    const binding = n => ({ conversationId: origin, taskId: id(n) });
    const report = n => ({ ...binding(n), requestId: id(n + 30), resultId: id(n + 100), answer: 'T' + n + ' needle report\\n' + 'Read saved line.\\n'.repeat(80) + 'needle end', committedAt: null, sourcesKnown: true,
      sources: [{ kind: 'action', proposalId: id(201) }], routineId: id(50), occurrenceId: id(n + 300) });
    const detail = n => ({ task: { ...binding(n), schemaVersion: 1, requestId: id(n + 30), content: 'Original instructions T' + n, status: 'completed', reason: 'none', cancelRequested: false, answer: report(n).answer },
      resultId: id(n + 100), archived: true, attentionClosedAt: null, retryOf: null, createdAt: null, settledAt: null, execution: null });
    const row = n => { const { task, ...fields } = detail(n); const { schemaVersion, content: preview, answer, ...identities } = task; return { ...fields, ...identities, preview }; };
    const r = { routineId: id(50), conversationId: origin, title: 'Current plan', content: 'Changed current instructions\\n' + 'Source reading line\\n'.repeat(60), revision: 8, status: 'active', confirmedAt: '2026-10-19T00:00:00.000Z', nextAt: null,
      schedule: { kind: 'once', zone: 'UTC', at: '2099-10-19T00:00:00.000Z' }, capabilities: [], budget: { modelRequests: 2, toolCalls: 0, durationMs: 60000 } };
    const occurrence = n => ({ occurrenceId: id(n + 300), routineId: r.routineId, revision: 1, kind: n === 1 ? 'scheduled' : 'run_now', scheduledAt: '2026-10-18T09:00:00.000Z', taskId: id(n), status: 'settled', reason: 'none' });
    const noTask = { ...occurrence(4), taskId: null, status: 'blocked', reason: 'capacity' };
    const preview = { proposal: { conversationId: origin, title: 'Pending original preview', content: 'Never executed', schedule: r.schedule, capabilities: [], budget: r.budget, routineId: id(51), proposalId: id(52), expectedRevision: 0, digest: 'a'.repeat(64), expiresAt: '2099-10-19T00:00:00.000Z' }, state: 'pending' };
    const saved = { itemId: id(70), eventId: id(71), ...binding(2), routineId: null, target: { kind: 'attention', taskId: id(2) }, createdAt: '2026-10-19T00:00:00.000Z', read: false, hidden: false };
    const savedRoutine = { ...saved, itemId: id(72), eventId: id(73), taskId: null, routineId: r.routineId, target: { kind: 'routine', routineId: r.routineId } };
    let navigation = null, holds = [], parentHolds = [], connected = true, old = true;
    for (const name of ['mutations', 'detailReads', 'resultReads', 'historyReads', 'routineReads', 'occurrenceReads', 'parentReads']) host.dataset[name] = '0';
    const inc = name => host.dataset[name] = String(Number(host.dataset[name]) + 1);
    const mutate = () => { inc('mutations'); throw new Error('unexpected mutation'); };
    const client = { capabilities: async () => [], pendingProposals: async () => ({ items: [{ proposalId: id(52) }], next: null }), proposal: async () => preview, resident: async () => ({ enabled: false, notifications: false }),
      routinesFiltered: async input => { inc('routineReads'); return input.cursor ? { items: [r], next: null } : { items: [], next: 'next-routine-page' }; },
      routine: async () => { inc('routineReads'); return r; },
      occurrences: async input => { inc('occurrenceReads'); return input.cursor ? { items: [occurrence(3)], next: null } : { items: [occurrence(1), noTask], next: 'next-run-page' }; },
      inboxFiltered: async () => ({ items: [saved], next: null }), inboxItem: async ({ itemId }) => { inc('parentReads'); if (itemId === savedRoutine.itemId) return savedRoutine; await new Promise(resolve => parentHolds.push(resolve)); return saved; },
      tasks: async () => { inc('historyReads'); return { items: [row(2)], next: null }; },
      task: async b => { const n = b.taskId === id(1) ? 1 : b.taskId === id(3) ? 3 : 2; if (n === 1) { inc('detailReads'); const wasOld = old; if (wasOld && boundary === 'detail') { await new Promise(resolve => holds.push(resolve)); if (failure) throw new Error('private old detail failure'); } } return detail(n); },
      result: async ({ resultId }) => { const n = resultId === id(101) ? 1 : resultId === id(103) ? 3 : 2; if (n === 1) { inc('resultReads'); const wasOld = old; if (wasOld && boundary === 'result') { await new Promise(resolve => holds.push(resolve)); if (failure) throw new Error('private old result failure'); } if (failure) return { ...report(1), taskId: id(999) }; } return report(n); },
      admit: mutate, closeAttention: mutate, archive: mutate, decideInbox: mutate, confirm: mutate, runNow: mutate };
    const action = { status: 'proposed', reason: 'none', proposal: { schemaVersion: 1, proposalId: id(201), conversationId: origin, operation: 'create_text', workspaceIdentity: 'fixture:1', path: 'exact.txt', parentIdentity: '1:2', baseline: null,
      content: 'Immutable preview', preview: { before: null, after: 'Immutable preview', diff: '+Immutable preview' }, proposedDigest: 'a'.repeat(64), previewDigest: 'b'.repeat(64), proposalDigest: 'c'.repeat(64), createdAt: 1, expiresAt: 600001 } };
    const actions = { actions: async () => [action], decide: mutate, resume: mutate };
    let rerender;
    function Harness() {
      const [version, setVersion] = React.useState(0); rerender = () => setVersion(n => n + 1);
      const nav = useActionNavigation(() => host.querySelector('button:not(:disabled)'));
      return <><button onClick={() => {}}>Owner focus choice</button><div className="memory-content" style={{ flex: 1, minHeight: 0, overflow: 'auto' }} hidden={!!nav.target} inert={!!nav.target}>
        <ProactivePanel conversationId={id(99)} connected={connected} client={client} readPlatform={async () => ({ resident: 'disabled', notification: 'disabled', navigation })} onBack={() => {}} onLocked={() => {}} onReference={() => ({ status: 'refused', message: 'No staging in diagnostic' })} onAction={nav.openAction} />
      </div>{nav.target && <div className="memory-content" style={{ flex: 1, minHeight: 0 }}><ActionDestination target={nav.target} connected={connected} focusOnOpen={nav.focusOnOpen} client={actions} onBack={nav.closeAction} /></div>}</>;
    }
    host.addEventListener('routine-race-control', e => {
      if (e.detail === 'notify') navigation = saved.itemId;
      if (e.detail === 'notify-routine') navigation = savedRoutine.itemId;
      if (e.detail === 'release') { old = false; navigation = null; const pending = [...holds, ...parentHolds]; holds = []; parentHolds = []; for (const resolve of pending) resolve(); }
      if (e.detail === 'disconnect') { connected = false; rerender(); }
    });
    const root = createRoot(host); host.addEventListener('routine-race-dispose', () => { flushSync(() => root.unmount()); host.remove(); }); flushSync(() => root.render(<Harness />));
  ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const host = page.getByRole('region', { name: 'Routine run race workspace', exact: true });
  const control = (detail: string) => host.evaluate((el, detail) => el.dispatchEvent(new CustomEvent('routine-race-control', { detail })), detail);
  const first = host.locator('[data-occurrence-open="00000000-0000-4000-8000-000000000301"]');
  const third = host.locator('[data-occurrence-open="00000000-0000-4000-8000-000000000303"]');
  const back = host.getByRole('button', { name: 'Back to routine runs', exact: true });
  const report = host.getByRole('region', { name: 'Committed task result', exact: true });
  const reader = report.getByRole('region', { name: 'Scrollable committed answer', exact: true });
  try {
    await host.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Routines', exact: true }).click();
    const active = host.getByLabel('Show only active routines', { exact: true }); await expect(active).toHaveAttribute('aria-disabled', 'false'); await active.check();
    await host.getByRole('button', { name: 'Load more routines', exact: true }).click(); await expect(first).toBeEnabled();
    await host.getByRole('button', { name: 'More occurrences: Current plan', exact: true }).click(); await expect(third).toBeEnabled();
    await host.getByRole('button', { name: 'Modify plan', exact: true }).click(); const draft = host.getByRole('form', { name: 'Modify routine' }).getByLabel('Title', { exact: true }); await draft.fill('Retained draft'); await draft.evaluate(el => el.dataset.sourceProbe = 'same-element');
    await expect(host).toContainText('No task is available for this run');
    const reads = [await host.getAttribute('data-routine-reads'), await host.getAttribute('data-occurrence-reads')];
    await control('notify'); await expect.poll(async () => Number(await host.getAttribute('data-parent-reads'))).toBeGreaterThan(0);
    await first.focus(); await page.keyboard.press('Enter'); await expect(back).toBeFocused(); await expect(back).toBeInViewport(); await expect(host.locator('[data-routine-source]')).toHaveAttribute('inert', '');
    await expect(host).toHaveAttribute(boundary === 'detail' ? 'data-detail-reads' : 'data-result-reads', '1');
    const owner = host.getByRole('button', { name: 'Owner focus choice', exact: true }); await owner.focus(); await owner.evaluate(el => (el as HTMLElement).blur());
    if (boundary === 'result') {
      await host.getByRole('list', { name: 'Task summaries' }).getByRole('button', { name: 'Task details', exact: true }).click();
      await control('release');
      await expect(host.getByRole('region', { name: 'Selected task state', exact: true })).toContainText('Original instructions T2');
      await expect(report).toHaveCount(0); await expect(host.getByText('Loading selected result…', { exact: true })).toHaveCount(0);
    }
    // Back disposes unresolved child reads. A different saved run becomes current.
    await back.click(); await expect(first).toBeFocused(); await expect(first).toBeInViewport(); await expect(draft).toHaveValue('Retained draft'); await expect(draft).toHaveAttribute('data-source-probe', 'same-element'); await expect(active).toBeChecked();
    await third.focus(); await page.keyboard.press('Space'); await expect(back).toBeFocused(); await expect(back).toBeInViewport(); await expect(reader).toContainText('T3 needle report');
    // A newer explicit report and Action retain their independent binding and reading.
    await host.getByRole('list', { name: 'Task summaries' }).getByRole('button', { name: 'View committed result', exact: true }).click(); await expect(reader).toContainText('T2 needle report');
    await report.getByRole('button', { name: 'Find in result', exact: true }).click(); const query = report.getByLabel('Find saved result text', { exact: true }); await query.fill('needle'); await query.press('Enter');
    const top = await reader.evaluate(el => { el.scrollTop = 110; el.dispatchEvent(new Event('scroll')); return el.scrollTop; });
    await query.focus(); const panelTop = await host.getByRole('region', { name: 'Routines and inbox', exact: true }).evaluate(el => el.scrollTop); const history = Number(await host.getAttribute('data-history-reads')); await expect.poll(async () => Number(await host.getAttribute('data-history-reads'))).toBeGreaterThan(history); await expect(query).toBeFocused(); expect(await host.getByRole('region', { name: 'Routines and inbox', exact: true }).evaluate(el => el.scrollTop)).toBe(panelTop);
    await report.getByRole('button', { name: 'Review file action', exact: true }).click();
    const action = host.getByRole('region', { name: 'Exact file action destination', exact: true }); await expect(action).toContainText('Immutable preview');
    await control('release'); await expect(action).toContainText('00000000-0000-4000-8000-000000000201');
    await action.getByRole('button', { name: 'Back to source', exact: true }).click(); await expect(query).toHaveValue('needle'); expect(await reader.evaluate(el => el.scrollTop)).toBe(top); await expect(report.getByRole('button', { name: 'Review file action', exact: true })).toBeFocused();
    await back.click(); await expect(third).toBeFocused(); await expect(draft).toHaveValue('Retained draft'); await expect(draft).toHaveAttribute('data-source-probe', 'same-element');
    expect([await host.getAttribute('data-routine-reads'), await host.getAttribute('data-occurrence-reads')]).toEqual(reads);
    await expect(host.getByRole('list', { name: 'Plans awaiting confirmation' })).toContainText('Pending original preview');
    // Intentional repeat must not restore T2 or reuse its reading lifetime.
    await first.click(); await owner.focus();
    if (failure) { await expect(host.getByText('Committed result unavailable. Refresh authoritative Engine state.', { exact: true })).toBeVisible(); await expect(report).toHaveCount(0); }
    else { await expect(reader).toContainText('T1 needle report'); await expect(report.getByLabel('Find saved result text', { exact: true })).toHaveCount(0); }
    await expect(owner).toBeFocused();
    // A newly accepted saved routine reveals its heading once. Returning from a
    // run on that exact page must reveal the launcher without replaying the heading scroll.
    await control('notify-routine'); await expect(active).not.toBeChecked(); await expect(first).toBeEnabled();
    await first.focus(); await page.keyboard.press('Enter'); await expect(back).toBeFocused(); await expect(back).toBeInViewport();
    await back.click(); await expect(first).toBeFocused(); await expect(first).toBeInViewport();
    await expect(draft).toHaveValue('Retained draft');
    await first.click();
    await control('disconnect'); await expect(host.getByRole('button', { name: 'Refresh selected task detail', exact: true })).toBeDisabled(); await back.click(); await expect(host.locator('[data-routine-tab]')).toBeFocused();
    await expect(host).toHaveAttribute('data-mutations', '0'); expect(desktop.calls()).toBe(0); expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(selected);
    await desktop.capture('routine-race-' + boundary + '-' + (failure ? 'failure' : 'success'));
  } finally { await host.evaluate(el => el.dispatchEvent(new Event('routine-race-dispose'))); }
});
