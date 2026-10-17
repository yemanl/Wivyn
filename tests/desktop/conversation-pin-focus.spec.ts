import { build } from 'esbuild';
import { resolve } from 'node:path';
import { test, expect } from './fixtures.js';

// A mounted controlled-view regression in the actual Electron window. Synthetic
// presentation transitions exercise focus only; no bridge or Engine state is replaced.
test('pins: explicit retry retains focus through saving/failure and completes without stealing moved focus', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  const calls = desktop.calls();
  const before = await page.evaluate(() => window.wivyn.pins.read());
  const bundle = await build({
    stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'pin-focus-mounted.ts', loader: 'ts', contents: `
      import { createElement } from 'react';
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { ConversationPinControls } from './ConversationPinControls';
      const host = document.createElement('section');
      host.setAttribute('aria-label', 'Pin retry focus regression');
      host.setAttribute('role', 'region');
      Object.assign(host.style, { position: 'fixed', top: '80px', right: '20px', width: '320px', padding: '12px', background: 'var(--surface)', zIndex: '100' });
      document.body.append(host);
      const root = createRoot(host);
      const id = '00000000-0000-4000-8000-000000000001';
      let attempts = 0;
      let pins = { confirmed: { revision: 0, conversationIds: [] }, available: true, saving: false, retryEligible: true,
        uncertain: { conversationId: id, pinned: true }, message: 'Pin change not confirmed.' };
      function render() {
        flushSync(() => root.render(createElement(ConversationPinControls, {
          pins, pinned: pins.confirmed.conversationIds.includes(id), disabled: false,
          onSet() { throw new Error('Primary must stay guarded during uncertainty'); },
          onRetry() { attempts++; host.dataset.attempts = String(attempts); pins = { ...pins, saving: true, retryEligible: false }; render(); },
        })));
      }
      host.addEventListener('pin-focus-settle', event => {
        if (event.detail === 'checking') pins = { ...pins, saving: false, retryEligible: false };
        else if (event.detail === 'failure') pins = { ...pins, saving: false, retryEligible: true };
        else if (event.detail === 'prepare') pins = { ...pins, retryEligible: true, uncertain: { conversationId: id, pinned: false } };
        else pins = { ...pins, saving: false, retryEligible: false, uncertain: undefined,
          confirmed: { revision: pins.confirmed.revision + 1, conversationIds: pins.uncertain.pinned ? [id] : [] } };
        render();
      });
      host.addEventListener('pin-focus-dispose', () => { flushSync(() => root.unmount()); host.remove(); }, { once: true });
      render();
    ` },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const code = bundle.outputFiles[0]!.text;
  // Main executes only this test-owned bundle, with no preload/test-host changes.
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), code);
  const region = page.getByRole('region', { name: 'Pin retry focus regression', exact: true });
  const retry = region.getByRole('button', { name: 'Retry original pin change', exact: true });
  const filter = page.getByRole('textbox', { name: 'Filter conversations', exact: true });
  const settle = (outcome: 'failure' | 'success' | 'prepare' | 'checking') => region.evaluate((element, outcome) => {
    element.dispatchEvent(new CustomEvent('pin-focus-settle', { detail: outcome }));
  }, outcome);
  try {
    const primary = region.getByRole('button', { name: 'Pin conversation', exact: true });
    await primary.focus(); await page.keyboard.press('Tab');
    await expect(retry).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(region).toHaveAttribute('data-attempts', '1');
    await expect(retry).toBeFocused(); await expect(retry).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Space'); // Guard a second activation while awaiting the reply.
    await expect(region).toHaveAttribute('data-attempts', '1');
    await settle('checking'); // The mutation ended, but its authoritative read is pending.
    await expect(retry).toBeFocused(); await expect(retry).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Enter'); await page.keyboard.press('Space');
    await expect(region).toHaveAttribute('data-attempts', '1');
    await settle('failure');
    await expect(retry).toHaveAttribute('aria-disabled', 'false'); await expect(retry).toBeFocused();
    await page.keyboard.press('Space');
    await expect(region).toHaveAttribute('data-attempts', '2'); await expect(retry).toBeFocused();
    await settle('success');
    await expect(retry).toHaveCount(0);
    await expect(region.getByRole('button', { name: 'Unpin conversation', exact: true })).toBeFocused();

    // Both a failed reply and authoritative completion leave deliberate new focus alone.
    await settle('prepare'); await retry.focus(); await page.keyboard.press('Enter');
    await expect(region).toHaveAttribute('data-attempts', '3'); await expect(retry).toBeFocused();
    await filter.focus(); await settle('failure'); await expect(filter).toBeFocused();
    await retry.focus(); await page.keyboard.press('Space');
    await expect(region).toHaveAttribute('data-attempts', '4'); await expect(retry).toBeFocused();
    await filter.focus(); await settle('success');
    await expect(retry).toHaveCount(0); await expect(filter).toBeFocused();
    expect(await page.evaluate(() => window.wivyn.pins.read())).toEqual(before);
    expect(desktop.calls()).toBe(calls);
    await desktop.capture('pin-retry-mounted-focus');
  } finally {
    await region.evaluate(element => element.dispatchEvent(new Event('pin-focus-dispose')));
  }
});
