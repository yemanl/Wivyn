import { build } from 'esbuild';
import { resolve } from 'node:path';
import type { Desktop } from './fixtures.js';
import { test, expect } from './fixtures.js';

// Supplemental mounted production panel/root-navigation tests with controlled
// public ports. Native evidence, effects and full restart stay in action-destinations.
async function mount(desktop: Desktop) {
  const { app, page } = await desktop.launch({ keyless: true });
  const bundle = await build({ stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'saved-action-navigation.tsx', loader: 'tsx', contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { ProactivePanel } from './ProactivePanel';
    import { ActionDestination } from './features/actions/ActionDestination';
    import { useActionNavigation } from './features/actions/use-action-navigation';
    const host = document.createElement('section'); host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Saved Action navigation workspace');
    Object.assign(host.style, { position: 'fixed', inset: '45px 5px 5px', overflow: 'auto', background: 'var(--background)', zIndex: '100', padding: '8px' }); document.body.append(host);
    const origin = '00000000-0000-4000-8000-000000000003', older = '00000000-0000-4000-8000-000000000001', newer = '00000000-0000-4000-8000-000000000002';
    const taskId = '00000000-0000-4000-8000-000000000004', resultId = '00000000-0000-4000-8000-000000000005', itemId = '00000000-0000-4000-8000-000000000006';
    const item = { itemId, eventId: itemId, conversationId: origin, taskId: null, routineId: null, createdAt: '2026-10-19T00:00:00.000Z', read: false, hidden: false, target: { kind: 'action_approval', proposalId: older } };
    const result = { resultId, taskId, conversationId: origin, requestId: taskId, routineId: null, occurrenceId: null, answer: 'Committed controlled report', committedAt: null, sourcesKnown: true, sources: [{ kind: 'action', proposalId: newer }] };
    const summary = { taskId, conversationId: origin, requestId: taskId, preview: 'Controlled completed task', status: 'completed', reason: 'none', cancelRequested: false, resultId, archived: false, attentionClosedAt: null, retryOf: null, createdAt: null, settledAt: null, execution: null };
    const held = []; let hold = false, navigation = null;
    host.dataset.held = '0'; host.dataset.opens = '0'; host.dataset.mutations = '0';
    const mutate = () => { host.dataset.mutations = String(Number(host.dataset.mutations) + 1); throw new Error('unexpected mutation'); };
    const client = { capabilities: async () => [], pendingProposals: async () => ({ items: [], next: null }), resident: async () => ({ enabled: false, notifications: false }),
      inboxFiltered: async () => ({ items: [item], next: null }), inboxItem: async () => { if (!hold) return item; return new Promise((resolve, reject) => { held.push({ resolve, reject }); host.dataset.held = String(held.length); }); },
      tasks: async () => ({ items: [summary], next: null }), result: async () => result, admit: mutate, decideInbox: mutate };
    const action = id => ({ status: 'proposed', reason: 'none', proposal: { schemaVersion: 1, proposalId: id, conversationId: origin, operation: 'create_text', workspaceIdentity: 'fixture:1', path: 'same-path.txt', parentIdentity: '1:2', baseline: null, content: id, preview: { before: null, after: id, diff: '+' + id }, proposedDigest: 'a'.repeat(64), previewDigest: 'b'.repeat(64), proposalDigest: 'c'.repeat(64), createdAt: 1, expiresAt: 600001 } });
    const actions = { actions: async () => [action(older), action(newer)], decide: mutate, resume: mutate };
    const platform = async () => ({ resident: 'disabled', notification: 'disabled', navigation });
    function Harness() {
      const nav = useActionNavigation(() => host.querySelector('[data-inbox-refresh]'));
      return <><p>Ordinary conversation A stays selected</p><input aria-label="Deliberate navigation focus" />
        <div hidden={!!nav.target} inert={!!nav.target}>
          <ProactivePanel conversationId={origin} client={client} readPlatform={platform} connected={true} onBack={() => {}} onLocked={() => {}} onReference={() => {}}
            onAction={(...args) => { host.dataset.opens = String(Number(host.dataset.opens) + 1); nav.openAction(...args); }} />
        </div>
        {nav.target && <ActionDestination target={nav.target} focusOnOpen={nav.focusOnOpen} connected={true} client={actions} onBack={nav.closeAction} />}</>;
    }
    host.addEventListener('navigation-control', e => {
      if (e.detail.kind === 'hold') hold = true;
      if (e.detail.kind === 'notification') { hold = true; navigation = itemId; }
      if (e.detail.kind === 'reply') { hold = false; navigation = null; const pending = held[e.detail.index]; if (e.detail.failure) pending.reject(new Error('private raw failure')); else pending.resolve(item); }
    });
    const root = createRoot(host); host.addEventListener('navigation-dispose', () => { flushSync(() => root.unmount()); host.remove(); }); flushSync(() => root.render(<Harness />));
  ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const host = page.getByRole('region', { name: 'Saved Action navigation workspace', exact: true });
  const control = (kind: string, index = 0, failure = false) => host.evaluate((el, detail) => el.dispatchEvent(new CustomEvent('navigation-control', { detail })), { kind, index, failure });
  const exact = host.getByRole('region', { name: 'Exact file action destination', exact: true });
  const heading = exact.getByRole('heading', { name: 'Exact file action', exact: true });
  const dispose = () => host.evaluate(el => el.dispatchEvent(new Event('navigation-dispose')));
  return { host, page, control, exact, heading, dispose };
}

test('held notification authorization cannot replace a newer mounted task-result review or its focus', async ({ desktop }) => {
  const { host, page, control, exact, heading, dispose } = await mount(desktop);
  try {
    await expect(host.getByRole('button', { name: 'Tasks', exact: true })).toBeEnabled();
    await host.getByRole('button', { name: 'Tasks', exact: true }).click();
    await host.getByRole('button', { name: 'View committed result', exact: true }).click();
    const reference = host.getByRole('region', { name: 'Committed task result' }).getByRole('button', { name: 'Review file action', exact: true });
    await expect(reference).toBeEnabled(); await control('notification'); await expect(host).toHaveAttribute('data-held', '1');
    await reference.focus(); await page.keyboard.press('Enter');
    await expect(heading).toBeFocused(); await expect(exact).toContainText('00000000-0000-4000-8000-000000000002');
    await control('reply'); await expect(host).toHaveAttribute('data-opens', '1');
    await expect(exact).not.toContainText('00000000-0000-4000-8000-000000000001'); await expect(heading).toBeFocused();
    await exact.getByRole('button', { name: 'Back to source', exact: true }).click(); await expect(reference).toBeFocused();
    await expect(host).toHaveAttribute('data-mutations', '0'); expect(desktop.calls()).toBe(0);
    await desktop.capture('saved-action-stale-notification-new-reference');
  } finally { await dispose(); }
});

test('held keyboard Inbox Open restores its remounted control after Back and Escape; failure restores an enabled fallback', async ({ desktop }) => {
  const { host, page, control, exact, heading, dispose } = await mount(desktop);
  const inbox = host.getByRole('region', { name: 'Inbox', exact: true });
  const open = inbox.getByRole('button', { name: 'Open review file action', exact: true });
  try {
    await inbox.getByRole('list', { name: 'Saved updates' }).getByRole('button', { name: 'Review file action', exact: true }).click();
    for (const [index, key] of ['Enter', 'Space'].entries()) {
      await expect(open).toHaveAttribute('aria-disabled', 'false'); await control('hold'); await open.focus(); await page.keyboard.press(key);
      await expect(host).toHaveAttribute('data-held', String(index + 1)); await expect(open).toHaveCount(0);
      await control('reply', index); await expect(heading).toBeFocused();
      if (index === 0) await exact.getByRole('button', { name: 'Back to source', exact: true }).click(); else await page.keyboard.press('Escape');
      await expect(open).toBeFocused();
    }
    await control('hold'); await open.focus(); await page.keyboard.press('Enter'); await expect(host).toHaveAttribute('data-held', '3');
    await expect(open).toHaveCount(0); await control('reply', 2, true);
    await expect(exact).toHaveCount(0); await expect(inbox.getByRole('button', { name: 'Refresh inbox', exact: true })).toBeFocused();
    await expect(inbox.getByRole('alert')).toHaveText('Could not open saved destination. Refresh authoritative Engine state.'); await expect(host).not.toContainText('private raw failure');
    await expect(host).toHaveAttribute('data-mutations', '0'); expect(desktop.calls()).toBe(0);
    await desktop.capture('saved-action-held-authorization-return-failure');
  } finally { await dispose(); }
});

test('held authorization respects deliberate focus movement through success and failed-read blur', async ({ desktop }) => {
  const { host, page, control, exact, heading, dispose } = await mount(desktop);
  const inbox = host.getByRole('region', { name: 'Inbox', exact: true });
  const open = inbox.getByRole('button', { name: 'Open review file action', exact: true });
  const other = host.getByLabel('Deliberate navigation focus');
  try {
    await inbox.getByRole('list', { name: 'Saved updates' }).getByRole('button', { name: 'Review file action', exact: true }).click();
    await expect(open).toHaveAttribute('aria-disabled', 'false'); await control('hold'); await open.focus(); await page.keyboard.press('Enter');
    await expect(host).toHaveAttribute('data-held', '1'); await other.focus(); await control('reply');
    await expect(exact).toBeVisible(); await expect(other).toBeFocused(); await expect(heading).not.toBeFocused();
    await exact.getByRole('button', { name: 'Back to source', exact: true }).click(); await expect(other).toBeFocused();
    await expect(open).toHaveAttribute('aria-disabled', 'false'); await control('hold'); await open.focus(); await page.keyboard.press('Space');
    await expect(host).toHaveAttribute('data-held', '2'); await other.focus(); await other.evaluate(el => el.blur()); await control('reply', 1, true);
    await expect(inbox.getByRole('alert')).toHaveText('Could not open saved destination. Refresh authoritative Engine state.'); await expect(exact).toHaveCount(0); await expect(host).not.toContainText('private raw failure');
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await expect(host).toHaveAttribute('data-mutations', '0'); expect(desktop.calls()).toBe(0);
    await desktop.capture('saved-action-deliberate-focus-retained');
  } finally { await dispose(); }
});
