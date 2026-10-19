import { build } from 'esbuild';
import { resolve } from 'node:path';
import { test, expect } from './fixtures.js';

// Supplemental production-component ordering/focus test. Public ports are held
// here; native custody, real proposal evidence and full restart live in the sibling spec.
test('mounted exact Action reads, mutation uncertainty, navigation, reconnect and remount never replay or steal focus', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  const bundle = await build({ stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'action-races.tsx', loader: 'tsx', contents: `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { ActionDestination } from './features/actions/ActionDestination';
    import { TaskResultView } from './features/tasks/TaskHistory';
    const host = document.createElement('section'); host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Action race workspace');
    Object.assign(host.style, { position: 'fixed', inset: '50px 8px 8px', overflow: 'auto', background: 'var(--background)', padding: '8px', zIndex: '100' }); document.body.append(host);
    const a = '00000000-0000-4000-8000-000000000001', b = '00000000-0000-4000-8000-000000000002', origin = '00000000-0000-4000-8000-000000000003';
    const action = id => ({ status: 'proposed', reason: 'none', proposal: { schemaVersion: 1, proposalId: id, conversationId: origin, operation: 'create_text', workspaceIdentity: 'synthetic:1', path: 'same-label.txt', parentIdentity: '1:2', baseline: null, content: id + '<inert>', preview: { before: null, after: id + '<inert>', diff: '+' + id }, proposedDigest: 'a'.repeat(64), previewDigest: 'b'.repeat(64), proposalDigest: 'c'.repeat(64), createdAt: 1, expiresAt: 600001 } });
    const reads = [], writes = []; host.dataset.reads = '0'; host.dataset.writes = '0';
    const client = { actions: id => new Promise((resolve, reject) => { reads.push({ resolve, reject, id }); host.dataset.reads = String(reads.length); }),
      decide: input => new Promise((resolve, reject) => { writes.push({ resolve, reject, input }); host.dataset.writes = String(writes.length); host.dataset.lastWrite = JSON.stringify(input); }),
      resume: () => { throw new Error('unexpected_resume'); } };
    const result = { resultId: a, taskId: b, conversationId: origin, requestId: a, routineId: null, occurrenceId: null, answer: 'Saved report from B', committedAt: null, sourcesKnown: true, sources: [{ kind: 'action', proposalId: a }, { kind: 'action', proposalId: b }] };
    function Harness() {
      const [target, setTarget] = useState({ conversationId: origin, proposalId: a });
      const [connected, setConnected] = useState(true), [mount, setMount] = useState(0), [visible, setVisible] = useState(true);
      return <><button onClick={() => setTarget({ conversationId: origin, proposalId: a })}>Navigate first</button>
        <button onClick={() => setTarget({ conversationId: origin, proposalId: b })}>Navigate second</button>
        <button onClick={() => setConnected(v => !v)}>Toggle connection</button>
        <button onClick={() => setVisible(v => !v)}>Toggle destination</button>
        <button onClick={() => setMount(v => v + 1)}>Remount destination</button>
        <input aria-label="Deliberate other focus" />
        <TaskResultView result={result} busy={false} onReference={() => {}} onAction={setTarget} />
        {visible && <ActionDestination key={mount} target={target} connected={connected} client={client} onBack={() => setVisible(false)} />}</>;
    }
    host.addEventListener('action-reply', e => {
      const { index, write, failure, status, mismatch, empty } = e.detail; const reply = (write ? writes : reads)[index];
      if (failure) reply.reject(new Error('private raw diagnostic')); else if (write) reply.resolve({ ...action(reply.input.proposalId), status: status || 'applied' });
      else reply.resolve(empty ? [] : [action(a), { ...action(b), status: status || 'proposed', ...(mismatch ? { proposal: { ...action(b).proposal, content: 'changed' } } : {}) }]);
    });
    const root = createRoot(host); host.addEventListener('action-dispose', () => { flushSync(() => root.unmount()); host.remove(); }); flushSync(() => root.render(<Harness />));
  ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const host = page.getByRole('region', { name: 'Action race workspace', exact: true });
  const exact = host.getByRole('region', { name: 'Exact file action destination', exact: true });
  const reply = (index: number, options: { write?: boolean; failure?: boolean; status?: string; mismatch?: boolean; empty?: boolean } = {}) => host.evaluate((el, detail) => el.dispatchEvent(new CustomEvent('action-reply', { detail })), { index, ...options });
  const heading = exact.getByRole('heading', { name: 'Exact file action', exact: true });
  const refresh = exact.getByRole('button', { name: 'Refresh exact file action', exact: true });
  const deny = exact.getByRole('button', { name: 'Deny', exact: true });
  const other = host.getByLabel('Deliberate other focus');
  try {
    await expect(host).toHaveAttribute('data-reads', '1'); await expect(heading).toBeFocused();
    await host.getByRole('button', { name: 'Navigate second', exact: true }).click(); await expect(host).toHaveAttribute('data-reads', '2');
    await expect(heading).toBeFocused(); await other.focus();
    await reply(1); await reply(0, { failure: true }); await expect(other).toBeFocused();
    await expect(exact).toContainText('00000000-0000-4000-8000-000000000002<inert>'); await expect(exact).not.toContainText('private raw diagnostic');
    await refresh.click(); await expect(host).toHaveAttribute('data-reads', '3');
    await expect(deny).toHaveAttribute('aria-disabled', 'true'); await deny.focus(); await page.keyboard.press('Enter'); await expect(host).toHaveAttribute('data-writes', '0');
    await reply(2); await deny.focus(); await page.keyboard.press('Space'); await expect(host).toHaveAttribute('data-writes', '1');
    await expect(deny).toBeFocused(); await page.keyboard.press('Enter'); await expect(host).toHaveAttribute('data-writes', '1');
    const input = JSON.parse((await host.getAttribute('data-last-write'))!); expect(input).toMatchObject({ conversationId: '00000000-0000-4000-8000-000000000003', proposalId: '00000000-0000-4000-8000-000000000002', proposalDigest: 'c'.repeat(64), decision: 'deny' });
    await reply(0, { write: true, failure: true }); await expect(host).toHaveAttribute('data-reads', '4');
    await expect(deny).toBeFocused(); await reply(3, { failure: true }); await expect(exact.getByRole('alert')).toContainText('unavailable'); await expect(deny).toBeFocused();
    await host.getByRole('button', { name: 'Remount destination', exact: true }).click(); await expect(host).toHaveAttribute('data-reads', '5');
    await expect(heading).toBeFocused(); await reply(4, { failure: true }); await expect(exact.getByRole('region', { name: 'Review file action' })).toHaveCount(0);
    await refresh.click(); await expect(host).toHaveAttribute('data-reads', '6'); await other.focus(); await reply(5, { status: 'denied' }); await expect(other).toBeFocused();
    await expect(exact.getByRole('region', { name: 'Review file action' }).getByRole('status')).toHaveText('denied');
    await host.getByRole('button', { name: 'Toggle connection', exact: true }).click(); await expect(exact).toContainText('last-confirmed');
    // aria-disabled controls stay focusable; ordinary click waits for enablement.
    // Real keyboard activation must still be rejected by the offline guard.
    await expect(refresh).toBeDisabled(); await refresh.focus(); await page.keyboard.press('Enter');
    await expect(refresh).toBeFocused(); await expect(host).toHaveAttribute('data-reads', '6'); await expect(host).toHaveAttribute('data-writes', '1');
    await host.getByRole('button', { name: 'Toggle connection', exact: true }).click(); await refresh.click(); await expect(host).toHaveAttribute('data-reads', '7');
    await reply(6, { mismatch: true }); await expect(exact.getByRole('alert')).toContainText('unavailable');
    await expect(exact).not.toContainText('changed'); await expect(host).toHaveAttribute('data-writes', '1');
    // The production result view emits the clicked reference's own origin,
    // independently of any selected ordinary chat or detail in its parent.
    await host.getByRole('region', { name: 'Committed task result' }).getByRole('button', { name: 'Review file action', exact: true }).first().click();
    await expect(host).toHaveAttribute('data-reads', '8'); await reply(7); await expect(exact).toContainText('00000000-0000-4000-8000-000000000001<inert>');
    const approve = exact.getByRole('button', { name: 'Approve exact change', exact: true });
    await approve.click(); await expect(host).toHaveAttribute('data-writes', '2');
    await host.getByRole('button', { name: 'Navigate second', exact: true }).click(); await expect(host).toHaveAttribute('data-reads', '9');
    await reply(8, { status: 'denied' }); await other.focus(); await reply(1, { write: true });
    await expect(host).toHaveAttribute('data-reads', '10'); await reply(9, { status: 'denied' });
    await expect(other).toBeFocused(); await expect(exact).not.toContainText('00000000-0000-4000-8000-000000000001<inert>');
    await expect(host).toHaveAttribute('data-writes', '2');
    await heading.dispatchEvent('keydown', { key: 'Escape', keyCode: 229 }); await expect(exact).toBeVisible();
    await heading.focus(); await page.keyboard.press('Escape'); await expect(exact).toHaveCount(0);
    expect(desktop.calls()).toBe(0); await desktop.capture('exact-action-races-focus-reconciliation');
  } finally { await host.evaluate(el => el.dispatchEvent(new Event('action-dispose'))); }
});
