import { build } from 'esbuild';
import { resolve } from 'node:path';
import type { Desktop } from './fixtures.js';
import { test, expect } from './fixtures.js';

// Supplemental mounted production-workspace focus transitions with controlled
// public discovery/detail ports. Native execution/restart evidence stays in the
// existing task-configuration, confirmations and proactive journeys.
async function mountWorkspace(desktop: Desktop) {
  const { app, page } = await desktop.launch({ keyless: true });
  const bundle = await build({ stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'configuration-focus.tsx', loader: 'tsx', contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { TaskWorkspace } from './TaskWorkspace';
    const host = document.createElement('section'); host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Configuration focus workspace');
    Object.assign(host.style, { position: 'fixed', inset: '50px 8px 8px', overflow: 'auto', background: 'var(--background)', padding: '8px', zIndex: '100' }); document.body.append(host);
    const origin = '00000000-0000-4000-8000-000000000001';
    const task = { schemaVersion: 1, taskId: '00000000-0000-4000-8000-000000000002', requestId: '00000000-0000-4000-8000-000000000003', conversationId: origin, content: 'Exact completed instructions', status: 'completed', reason: 'none', answer: 'Completed', cancelRequested: false };
    const meta = { archived: false, attentionClosedAt: null, resultId: null, retryOf: null, execution: null, createdAt: null, settledAt: null };
    const choices = [{ id: '00000000-0000-4000-8000-000000000004', label: 'Current capability' }];
    let hold = false, pending; Object.assign(host.dataset, { pending: '0', admissions: '0' });
    const client = {
      tasks: async () => ({ items: [{ ...meta, ...task, preview: task.content }], next: null }),
      task: async binding => {
        if (binding.taskId !== task.taskId || binding.conversationId !== origin) throw new Error('not_found');
        return { ...meta, task: { ...task } };
      },
      capabilities: () => hold ? new Promise((resolve, reject) => { pending = { resolve, reject }; host.dataset.pending = '1'; }) : Promise.resolve(choices),
      admit: async () => { host.dataset.admissions = String(Number(host.dataset.admissions) + 1); throw new Error('unexpected_admission'); },
    };
    host.addEventListener('configuration-focus-control', event => {
      if (event.detail === 'hold') hold = true;
      else { hold = false; const reply = pending; pending = undefined; host.dataset.pending = '0';
        if (event.detail === 'fail') reply.reject(new Error('private discovery failure')); else reply.resolve(choices);
      }
    });
    const root = createRoot(host);
    host.addEventListener('configuration-focus-dispose', () => { flushSync(() => root.unmount()); host.remove(); });
    flushSync(() => root.render(<TaskWorkspace client={client} conversationId={origin} />));
  ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const region = page.getByRole('region', { name: 'Configuration focus workspace', exact: true });
  const control = (action: string) => region.evaluate((element, action) => element.dispatchEvent(new CustomEvent('configuration-focus-control', { detail: action })), action);
  const dispose = () => region.evaluate(element => element.dispatchEvent(new Event('configuration-focus-dispose')));
  return { page, region, control, dispose };
}

for (const action of ['Edit configuration', 'Cancel review', 'Cancel new attempt']) {
  for (const key of ['Enter', 'Space']) {
    test(`mounted ${action} with ${key} restores focus after held discovery, including failure and deliberate focus movement`, async ({ desktop }) => {
      const { page, region, control, dispose } = await mountWorkspace(desktop);
      const refresh = region.getByRole('button', { name: 'Refresh task capabilities', exact: true });
      const review = region.getByRole('button', { name: 'Review task', exact: true });
      const instructions = region.getByLabel('Task instructions', { exact: true });
      const requests = region.getByLabel('Model requests', { exact: true });
      try {
        await instructions.fill('Retained ordinary draft'); await requests.fill('3');
        await region.getByLabel('Tool executions', { exact: true }).fill('0');
        await region.getByLabel('Duration (milliseconds)', { exact: true }).fill('1001');
        for (const outcome of ['failure', 'moved focus', 'success']) {
          await expect(review).toBeEnabled();
          if (action === 'Cancel new attempt') {
            await region.getByRole('list', { name: 'Task summaries', exact: true }).getByRole('button', { name: 'Review a new task attempt', exact: true }).click();
            await expect(instructions).toHaveValue('Exact completed instructions');
          } else {
            await review.click();
            await expect(region.getByRole('region', { name: 'Confirm task allowance', exact: true })).toBeVisible();
          }
          await control('hold');
          const cancel = region.getByRole('button', { name: action, exact: true });
          await cancel.focus();
          // Synthetic composing events must not activate a review/cancel control.
          const prevented = await cancel.evaluate((element, key) => !element.dispatchEvent(new KeyboardEvent('keydown', { key: key === 'Space' ? ' ' : 'Enter', keyCode: 229, isComposing: true, bubbles: true, cancelable: true })), key);
          expect(prevented).toBe(true);
          await expect(cancel).toBeFocused(); await expect(region).toHaveAttribute('data-pending', '0');
          await page.keyboard.press(key); await expect(region).toHaveAttribute('data-pending', '1');
          await expect(region.getByRole('region', { name: 'Confirm task allowance', exact: true })).toHaveCount(0);
          await expect(instructions).toHaveValue('Retained ordinary draft');
          if (outcome === 'moved focus') await requests.focus();
          await control(outcome === 'success' ? 'succeed' : 'fail');
          if (outcome !== 'success') {
            await expect(region.getByRole('alert')).toContainText('Capability discovery unavailable');
            await expect(review).toBeDisabled();
          } else await expect(review).toBeEnabled();
          if (outcome === 'moved focus') await expect(requests).toBeFocused();
          else if (action === 'Cancel new attempt' || outcome === 'failure') await expect(refresh).toBeFocused();
          else await expect(review).toBeFocused();
          await expect(requests).toHaveValue('3');
          await expect(region.getByLabel('Tool executions', { exact: true })).toHaveValue('0');
          await expect(region.getByLabel('Duration (milliseconds)', { exact: true })).toHaveValue('1001');
          await expect(region.getByRole('form', { name: 'Configure task', exact: true }).getByRole('checkbox')).toBeChecked();
          // Explicitly recover after failure; successful focus return must also
          // remain stable when the owner deliberately chooses Refresh.
          await refresh.click(); await expect(review).toBeEnabled(); await expect(refresh).toBeFocused();
        }
        await expect(region).toHaveAttribute('data-admissions', '0');
        expect(await page.evaluate(() => window.wivyn.proactive.confirmations!.summaries())).toEqual([]);
        expect(await page.evaluate(async () => (await window.wivyn.proactive.tasks({ conversationId: (await window.wivyn.getConversation()).snapshot.conversationId })).items)).toEqual([]);
        expect(desktop.calls()).toBe(0);
        await desktop.capture(`configuration-${action.toLowerCase().replaceAll(' ', '-')}-${key.toLowerCase()}-focus`);
      } finally { await dispose(); }
    });
  }
}
