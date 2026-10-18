import { build } from 'esbuild';
import { resolve } from 'node:path';
import { test, expect } from './fixtures.js';

// Supplemental focus evidence: mount the production view/controller with held
// public custody ports. The actual bridge, native stores and fixture stay live.
test('retained confirmation cleanup transfers focus on removal and respects focus moved during delayed replies', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  const calls = desktop.calls();
  const before = await page.evaluate(() => window.wivyn.proactive.confirmations!.summaries());
  const bundle = await build({
    stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'confirmation-focus.tsx', loader: 'tsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { TaskConfirmationRecovery } from './features/tasks/TaskConfirmationRecovery';
      import { createConfirmationRecovery } from './features/tasks/confirmation-recovery';
      const host = document.createElement('section'); host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Confirmation focus regression');
      Object.assign(host.style, { position: 'fixed', inset: '60px 8px 8px', overflow: 'auto', background: 'var(--background)', padding: '8px', zIndex: '100' }); document.body.append(host);
      const input = { conversationId: 'source', taskId: 'task', requestId: 'request', content: 'Synthetic retained review', capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 60000 }, retryOf: null };
      const binding = { conversationId: input.conversationId, taskId: input.taskId, requestId: input.requestId };
      let saved = true, disposition = 'matched', holdDiscovery = false, cleanup, discovery;
      let attempts = 0;
      async function remove() {
        host.dataset.attempts = String(++attempts);
        await new Promise((resolve, reject) => { cleanup = { resolve, reject }; });
        saved = false; holdDiscovery = true;
      }
      const controller = createConfirmationRecovery({
        async summaries() {
          if (holdDiscovery) { host.dataset.discovery = 'held'; return new Promise(resolve => { discovery = () => resolve([]); }); }
          return saved ? [binding] : [];
        },
        async read() { return input; }, async reconcile() { return { input, disposition }; },
        async retry() { throw new Error('Unexpected admission'); }, acknowledge: remove, release: remove,
      });
      controller.subscribe(() => { host.dataset.phase = controller.state().phase; });
      const root = createRoot(host);
      flushSync(() => root.render(<TaskConfirmationRecovery controller={controller} connected={true} />));
      host.addEventListener('confirmation-focus-control', async event => {
        if (event.detail === 'prepare-matched' || event.detail === 'prepare-absent') {
          saved = true; disposition = event.detail === 'prepare-matched' ? 'matched' : 'absent'; holdDiscovery = false;
          await controller.refresh(); await controller.inspect(binding);
        } else if (event.detail === 'fail') cleanup.reject(new Error('confirmation_unavailable'));
        else if (event.detail === 'complete') cleanup.resolve();
        else if (event.detail === 'finish-discovery') { holdDiscovery = false; discovery(); }
      });
      host.addEventListener('confirmation-focus-dispose', () => { flushSync(() => root.unmount()); host.remove(); }, { once: true });
      host.dataset.attempts = '0';
    ` },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
  });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const region = page.getByRole('region', { name: 'Confirmation focus regression', exact: true });
  const refresh = region.getByRole('button', { name: 'Refresh retained confirmations', exact: true });
  const filter = page.getByRole('textbox', { name: 'Filter conversations', exact: true });
  const control = (action: string) => region.evaluate((element, action) => { element.dispatchEvent(new CustomEvent('confirmation-focus-control', { detail: action })); }, action);
  let attempts = 0;
  try {
    for (const kind of ['matched', 'absent'] as const) {
      const button = region.getByRole('button', { name: kind === 'matched' ? 'Acknowledge admitted confirmation' : 'Cancel retained confirmation', exact: true });
      await control(`prepare-${kind}`); await expect(region).toHaveAttribute('data-phase', kind);
      await button.focus(); await page.keyboard.press('Enter');
      await expect(region).toHaveAttribute('data-attempts', String(++attempts)); await expect(button).toBeFocused();
      await page.keyboard.press('Space'); await expect(region).toHaveAttribute('data-attempts', String(attempts));
      await control('fail'); await expect(region).toHaveAttribute('data-phase', 'unavailable'); await expect(button).toBeFocused();
      await region.getByRole('button', { name: 'Reconcile saved confirmation', exact: true }).click();
      await expect(region).toHaveAttribute('data-phase', kind);
      await button.focus(); await page.keyboard.press('Space'); await expect(region).toHaveAttribute('data-attempts', String(++attempts));
      await control('complete'); await expect(button).toHaveCount(0); await expect(region).toHaveAttribute('data-discovery', 'held');
      // The action promise is still pending on discovery when React removes the controls.
      await expect(refresh).toBeFocused();
      await filter.focus(); await control('finish-discovery'); await expect(filter).toBeFocused();

      await control(`prepare-${kind}`); await expect(region).toHaveAttribute('data-phase', kind);
      await button.focus(); await page.keyboard.press('Enter'); await expect(region).toHaveAttribute('data-attempts', String(++attempts));
      await filter.focus(); await control('complete'); await expect(button).toHaveCount(0); await expect(filter).toBeFocused();
      await control('finish-discovery'); await expect(filter).toBeFocused();
    }
    expect(await page.evaluate(() => window.wivyn.proactive.confirmations!.summaries())).toEqual(before);
    expect(desktop.calls()).toBe(calls);
    await desktop.capture('retained-confirmation-cleanup-focus');
  } finally { await region.evaluate(element => element.dispatchEvent(new Event('confirmation-focus-dispose'))); }
});
