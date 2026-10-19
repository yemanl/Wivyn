import { build } from 'esbuild';
import { resolve } from 'node:path';
import { test, expect } from './fixtures.js';

// Supplemental mounted ordering/focus evidence with controlled public discovery.
// Native dispatch and complete process restarts live in task-configuration / confirmations.
test('mounted configuration fences obsolete discovery failures, origin changes, disconnect and remount; review stays immutable', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  const bundle = await build({ stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'configuration-races.tsx', loader: 'tsx', contents: `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { TaskWorkspace } from './TaskWorkspace';
    const host = document.createElement('section'); host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Configuration race workspace');
    Object.assign(host.style, { position: 'fixed', inset: '50px 8px 8px', overflow: 'auto', background: 'var(--background)', padding: '8px', zIndex: '100' }); document.body.append(host);
    const a = { id: '00000000-0000-4000-8000-000000000001', label: 'Duplicate label' };
    const b = { id: '00000000-0000-4000-8000-000000000002', label: 'Duplicate label' };
    const pending = []; host.dataset.requests = '0'; host.dataset.admissions = '0';
    const client = { tasks: async () => ({ items: [], next: null }), capabilities: () => new Promise((resolve, reject) => { pending.push({ resolve, reject }); host.dataset.requests = String(pending.length); }), admit: async () => { host.dataset.admissions = String(Number(host.dataset.admissions) + 1); throw new Error('unexpected_admission'); } };
    function Harness() {
      const [origin, setOrigin] = useState('00000000-0000-4000-8000-000000000003');
      const [connected, setConnected] = useState(true); const [mount, setMount] = useState(0);
      return <><button onClick={() => setOrigin('00000000-0000-4000-8000-000000000004')}>Change origin</button>
        <button onClick={() => setConnected(false)}>Disconnect configuration</button><button onClick={() => setConnected(true)}>Reconnect configuration</button>
        <button onClick={() => setMount(n => n + 1)}>Remount configuration</button>
        <TaskWorkspace key={mount} client={client} conversationId={origin} connected={connected} /></>;
    }
    host.addEventListener('configuration-reply', e => {
      const { index, failure, choices } = e.detail; const reply = pending[index];
      if (failure) reply.reject(new Error('private raw error')); else reply.resolve(choices === 'changed' ? [{ ...a, label: 'Changed label' }, b] : choices === 'one' ? [a] : [b, a]);
    });
    const root = createRoot(host); host.addEventListener('configuration-dispose', () => { flushSync(() => root.unmount()); host.remove(); }); flushSync(() => root.render(<Harness />));
  ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const region = page.getByRole('region', { name: 'Configuration race workspace', exact: true });
  const reply = (index: number, choices = 'both', failure = false) => region.evaluate((element, detail) => element.dispatchEvent(new CustomEvent('configuration-reply', { detail })), { index, choices, failure });
  const refresh = region.getByRole('button', { name: 'Refresh task capabilities', exact: true });
  const review = region.getByRole('button', { name: 'Review task', exact: true });
  const checkboxes = region.getByRole('form', { name: 'Configure task', exact: true }).getByRole('checkbox');
  try {
    await expect(region).toHaveAttribute('data-requests', '1');
    await refresh.click(); await expect(region).toHaveAttribute('data-requests', '2'); await reply(1, 'one');
    await expect(checkboxes).toHaveCount(1); await checkboxes.uncheck(); await reply(0, 'both', true);
    await expect(region.getByText(/Capability discovery unavailable/)).toHaveCount(0);
    await refresh.click(); await expect(region).toHaveAttribute('data-requests', '3'); await reply(2);
    await expect(checkboxes).toHaveCount(2); await expect(checkboxes.nth(0)).not.toBeChecked(); await expect(checkboxes.nth(1)).not.toBeChecked();
    await checkboxes.nth(0).focus(); await page.keyboard.press('Space');
    await region.getByLabel('Task instructions', { exact: true }).fill('Exact review while discovery is reordered');
    await region.getByLabel('Duration (milliseconds)', { exact: true }).fill('1001');
    await review.click();
    const frozen = region.getByRole('region', { name: 'Confirm task allowance' });
    await expect(frozen.getByRole('list', { name: 'Ordered reviewed capabilities' })).toContainText('00000000-0000-4000-8000-000000000001');
    const original = await frozen.innerText();
    await region.getByRole('button', { name: 'Disconnect configuration', exact: true }).click(); await expect.poll(() => frozen.innerText()).toBe(original);
    await region.getByRole('button', { name: 'Reconnect configuration', exact: true }).click(); await expect.poll(() => frozen.innerText()).toBe(original);
    await region.getByRole('button', { name: 'Edit configuration', exact: true }).click();
    await expect(region).toHaveAttribute('data-requests', '4'); await reply(3, 'changed');
    await expect(region.getByRole('checkbox', { name: /Unavailable saved selection/ })).toBeChecked();
    await review.click(); await expect(frozen).toHaveCount(0);
    const obsolete = region.getByRole('checkbox', { name: /Unavailable saved selection/ });
    await obsolete.focus(); await page.keyboard.press('Space');
    await expect(obsolete).toHaveCount(0); await expect(refresh).toBeFocused();
    await expect(checkboxes.nth(0)).toBeEnabled(); await expect(checkboxes.nth(0)).not.toBeChecked();
    await refresh.click(); await expect(region).toHaveAttribute('data-requests', '5');
    await region.getByRole('button', { name: 'Change origin', exact: true }).click(); await expect(region).toHaveAttribute('data-requests', '6');
    await reply(5, 'one'); await reply(4, 'both'); await expect(checkboxes).toHaveCount(1); await expect(checkboxes).toBeChecked();
    await refresh.click(); await expect(region).toHaveAttribute('data-requests', '7');
    await region.getByRole('button', { name: 'Remount configuration', exact: true }).click(); await expect(region).toHaveAttribute('data-requests', '8');
    await reply(7, 'one'); await reply(6, 'both', true); await expect(checkboxes).toHaveCount(1);
    await refresh.click(); await expect(region).toHaveAttribute('data-requests', '9');
    await region.getByRole('button', { name: 'Disconnect configuration', exact: true }).click(); await reply(8, 'both');
    await region.getByRole('button', { name: 'Reconnect configuration', exact: true }).click(); await expect(review).toBeDisabled();
    await expect(region).toHaveAttribute('data-admissions', '0'); expect(desktop.calls()).toBe(0);
    await desktop.capture('manual-configuration-discovery-fences');
  } finally { await region.evaluate(element => element.dispatchEvent(new Event('configuration-dispose'))); }
});
