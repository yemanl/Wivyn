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
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { TaskWorkspace } from './TaskWorkspace';
    const host = document.createElement('section'); host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Configuration focus workspace');
    Object.assign(host.style, { position: 'fixed', inset: '50px 8px 8px', overflow: 'auto', background: 'var(--background)', padding: '8px', zIndex: '100' }); document.body.append(host);
    const origin = '00000000-0000-4000-8000-000000000001';
    const task = { schemaVersion: 1, taskId: '00000000-0000-4000-8000-000000000002', requestId: '00000000-0000-4000-8000-000000000003', conversationId: origin, content: 'Exact completed instructions', status: 'completed', reason: 'none', answer: 'Completed', cancelRequested: false };
    const meta = { archived: false, attentionClosedAt: null, resultId: null, retryOf: null, execution: null, createdAt: null, settledAt: null };
    const choices = [{ id: '00000000-0000-4000-8000-000000000004', label: 'Current capability' }];
    let hold = false, pending, holdTask = false, pendingTask, navigate; Object.assign(host.dataset, { pending: '0', lookup: '0', lookups: '0', admissions: '0', entryFocus: '0', focusChanges: '0' });
    const otherTask = { ...task, taskId: '00000000-0000-4000-8000-000000000005', requestId: '00000000-0000-4000-8000-000000000006', content: 'Other completed instructions' };
    host.addEventListener('focusin', event => { host.dataset.focusChanges = String(Number(host.dataset.focusChanges) + 1); if (event.target.textContent === 'Cancel new attempt') host.dataset.entryFocus = String(Number(host.dataset.entryFocus) + 1); });
    const client = {
      tasks: async input => ({ items: input.conversationId === origin ? [{ ...meta, ...task, preview: task.content }] : [], next: null }),
      task: async binding => {
        host.dataset.lookups = String(Number(host.dataset.lookups) + 1);
        const selected = [task, otherTask].find(value => value.taskId === binding.taskId && value.conversationId === binding.conversationId);
        if (!selected) throw new Error('not_found');
        const value = { ...meta, task: { ...selected } };
        if (!holdTask) return value;
        holdTask = false; return new Promise((resolve, reject) => { pendingTask = { resolve, reject, value }; host.dataset.lookup = '1'; });
      },
      capabilities: () => { if (!hold) return Promise.resolve(choices); hold = false;
        return new Promise((resolve, reject) => { pending = { resolve, reject }; host.dataset.pending = '1'; }); },
      admit: async () => { host.dataset.admissions = String(Number(host.dataset.admissions) + 1); throw new Error('unexpected_admission'); },
    };
    host.addEventListener('configuration-focus-control', event => {
      if (['origin', 'target', 'disconnect', 'reconnect', 'remount', 'reset'].includes(event.detail)) navigate(event.detail);
      else if (event.detail === 'hold-task') holdTask = true;
      else if (['release-task', 'reject-task', 'mismatch-task', 'refuse-task'].includes(event.detail)) {
        const reply = pendingTask; pendingTask = undefined; host.dataset.lookup = '0';
        if (event.detail === 'reject-task') reply.reject(new Error('runtime_unavailable'));
        else if (event.detail === 'mismatch-task') reply.resolve({ ...reply.value, task: { ...reply.value.task, taskId: otherTask.taskId } });
        else if (event.detail === 'refuse-task') reply.resolve({ ...reply.value, task: { ...reply.value.task, status: 'needs_attention', reason: 'uncertain_effect' } });
        else reply.resolve(reply.value);
      }
      else if (event.detail === 'hold') hold = true;
      else { hold = false; const reply = pending; pending = undefined; host.dataset.pending = '0';
        if (event.detail === 'fail') reply.reject(new Error('private discovery failure')); else reply.resolve(choices);
      }
    });
    const root = createRoot(host);
    host.addEventListener('configuration-focus-dispose', () => { flushSync(() => root.unmount()); host.remove(); });
    function Harness() {
      const [conversationId, setOrigin] = useState(origin), [connected, setConnected] = useState(true), [target, setTarget] = useState(), [mount, setMount] = useState(0);
      navigate = action => flushSync(() => {
        if (action === 'origin') setOrigin('00000000-0000-4000-8000-000000000007');
        if (action === 'target') setTarget({ taskId: otherTask.taskId, conversationId: origin });
        if (action === 'disconnect') setConnected(false);
        if (action === 'reconnect') setConnected(true);
        if (action === 'remount' || action === 'reset') setMount(value => value + 1);
        if (action === 'reset') { setOrigin(origin); setConnected(true); setTarget(undefined); }
      });
      return <><button type="button">Keep keyboard focus</button><TaskWorkspace key={mount} client={client} conversationId={conversationId} connected={connected} target={target} /></>;
    }
    flushSync(() => root.render(<Harness />));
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


for (const key of ['Enter', 'Space']) {
  for (const failure of [false, true]) {
    test(`new-attempt ${key} entry focuses enabled configuration after held lookup and ${failure ? 'failed' : 'successful'} discovery`, async ({ desktop }) => {
      const { page, region, control, dispose } = await mountWorkspace(desktop);
      const history = region.getByRole('list', { name: 'Task summaries', exact: true });
      const cancel = region.getByRole('button', { name: 'Cancel new attempt', exact: true });
      const keep = region.getByRole('button', { name: 'Keep keyboard focus', exact: true });
      try {
        await region.getByLabel('Task instructions', { exact: true }).fill('Ordinary draft survives entering a continuation');
        // Exercise both entry callbacks: history rows and exact saved detail.
        if (key === 'Space') {
          await history.getByRole('button', { name: 'Task details', exact: true }).click();
          await expect(region.getByRole('region', { name: 'Task details', exact: true })).toBeVisible();
        }
        const entry = (key === 'Space' ? region.getByRole('region', { name: 'Task details', exact: true }) : history).getByRole('button', { name: 'Review a new task attempt', exact: true });
        for (const movement of ['none', 'lookup', 'discovery', 'move then blur']) {
          await expect(entry).toBeEnabled(); await control('hold-task');
          await entry.focus(); await page.keyboard.press(key);
          await expect(region).toHaveAttribute('data-lookup', '1'); await expect(entry).toBeDisabled();
          if (movement === 'lookup') await keep.focus();
          await control('hold'); await control('release-task');
          await expect(region).toHaveAttribute('data-pending', '1'); await expect(cancel).toBeDisabled();
          await expect(region.getByLabel('Task instructions', { exact: true })).toHaveValue('Exact completed instructions');
          if (movement === 'discovery' || movement === 'move then blur') await keep.focus();
          if (movement === 'move then blur') await keep.evaluate(element => element.blur());
          await control(failure ? 'fail' : 'succeed'); await expect(cancel).toBeEnabled();
          if (failure) await expect(region.getByRole('alert')).toContainText('Capability discovery unavailable');
          else await expect(region.getByRole('form', { name: 'Configure task', exact: true }).getByRole('checkbox')).toBeChecked();
          // No focus() call on the destination: entry itself must transfer focus
          // only after busy clears, and preserve a deliberate move even to body.
          if (movement === 'none') await expect(cancel).toBeFocused();
          else if (movement === 'move then blur') expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
          else await expect(keep).toBeFocused();
          await cancel.click();
          await expect(region.getByLabel('Task instructions', { exact: true })).toHaveValue('Ordinary draft survives entering a continuation');
          await expect(region.getByRole('button', { name: 'Review task', exact: true })).toBeEnabled();
        }
        await expect(region).toHaveAttribute('data-admissions', '0');
        expect(await page.evaluate(() => window.wivyn.proactive.confirmations!.summaries())).toEqual([]);
        expect(desktop.calls()).toBe(0);
        await desktop.capture(`new-attempt-${key.toLowerCase()}-${failure ? 'failed' : 'successful'}-entry-focus`);
      } finally { await dispose(); }
    });
  }
}

for (const phase of ['lookup', 'lookup failure', 'discovery']) {
  test(`new-attempt entry discards ${phase} focus requests across disconnect, origin/detail changes and remount`, async ({ desktop }) => {
    const { page, region, control, dispose } = await mountWorkspace(desktop);
    try {
      for (const transition of ['disconnect', 'origin', 'target', 'remount']) {
        await control('reset');
        const entry = region.getByRole('list', { name: 'Task summaries', exact: true }).getByRole('button', { name: 'Review a new task attempt', exact: true });
        await expect(entry).toBeEnabled(); await control('hold-task');
        await entry.focus(); await page.keyboard.press('Enter'); await expect(region).toHaveAttribute('data-lookup', '1');
        if (phase === 'discovery') {
          await control('hold'); await control('release-task'); await expect(region).toHaveAttribute('data-pending', '1');
        }
        const focusCount = await region.getAttribute('data-entry-focus');
        await control(transition);
        if (transition === 'disconnect') { await control('reconnect'); await expect(region.getByText(/Engine connection unavailable/)).toHaveCount(0); }
        if (transition === 'target') await expect(region.getByRole('region', { name: 'Selected task state', exact: true })).toContainText('00000000-0000-4000-8000-000000000005');
        if (transition === 'origin') await expect(region.getByRole('list', { name: 'Task summaries', exact: true }).getByRole('listitem')).toHaveCount(0);
        const changes = await region.getAttribute('data-focus-changes');
        await control(phase === 'lookup failure' ? 'reject-task' : phase === 'lookup' ? 'release-task' : 'succeed');
        // Wait for the actual async operation to settle; no manually focused
        // continuation control can mask a stale transfer.
        await expect(region.getByRole('region', { name: 'Task history', exact: true })).toHaveAttribute('aria-busy', 'false');
        await expect(region).toHaveAttribute('data-entry-focus', focusCount!);
        await expect(region).toHaveAttribute('data-focus-changes', changes!);
        await expect(region).toHaveAttribute('data-admissions', '0');
      }
      expect(await page.evaluate(() => window.wivyn.proactive.confirmations!.summaries())).toEqual([]);
      expect(desktop.calls()).toBe(0);
    } finally { await dispose(); }
  });
}


for (const context of ['history', 'detail']) {
  for (const key of ['Enter', 'Space']) {
    test(`new-attempt ${context} ${key} restores focus after rejected or refused exact-task lookup without automatic retry`, async ({ desktop }) => {
      const { page, region, control, dispose } = await mountWorkspace(desktop);
      const history = region.getByRole('list', { name: 'Task summaries', exact: true });
      const keep = region.getByRole('button', { name: 'Keep keyboard focus', exact: true });
      const retry = region.getByRole('button', { name: 'Retry original task operation', exact: true });
      try {
        await region.getByLabel('Task instructions', { exact: true }).fill('Retained draft after task lookup failure');
        if (context === 'detail') {
          await history.getByRole('button', { name: 'Task details', exact: true }).click();
          await expect(region.getByRole('region', { name: 'Task details', exact: true })).toBeVisible();
        }
        const entry = (context === 'detail' ? region.getByRole('region', { name: 'Task details', exact: true }) : history).getByRole('button', { name: 'Review a new task attempt', exact: true });
        for (const outcome of ['reject-task', 'mismatch-task', 'refuse-task']) {
          for (const movement of ['none', 'move', 'move then blur']) {
            const reads = Number(await region.getAttribute('data-lookups'));
            await expect(entry).toBeEnabled(); await control('hold-task');
            await entry.focus(); await page.keyboard.press(key);
            await expect(region).toHaveAttribute('data-lookup', '1'); await expect(entry).toBeDisabled();
            if (movement !== 'none') await keep.focus();
            if (movement === 'move then blur') await keep.evaluate(element => element.blur());
            await control(outcome);
            await expect(region.getByRole('alert')).toContainText('Reply unavailable');
            await expect(entry).toBeEnabled(); await expect(retry).toBeEnabled();
            // The original entry control receives focus only after unlocking;
            // no focus() call after failure can hide a missing transfer.
            if (movement === 'none') await expect(entry).toBeFocused();
            else if (movement === 'move') await expect(keep).toBeFocused();
            else expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
            await expect(region).toHaveAttribute('data-lookups', String(reads + 1));
            await expect(region.getByRole('button', { name: 'Cancel new attempt', exact: true })).toHaveCount(0);
            await expect(region.getByRole('region', { name: 'Confirm task allowance', exact: true })).toHaveCount(0);
            await expect(region.getByLabel('Task instructions', { exact: true })).toHaveValue('Retained draft after task lookup failure');
            await expect(region).toHaveAttribute('data-admissions', '0');
          }
          // A retry hides its initiating error control during the wait. If
          // lookup fails again, the replacement enabled retry receives focus.
          const reads = Number(await region.getAttribute('data-lookups'));
          await control('hold-task'); await retry.press(key);
          await expect(region).toHaveAttribute('data-lookup', '1'); await expect(retry).toHaveCount(0);
          await control('reject-task');
          await expect(retry).toBeEnabled(); await expect(retry).toBeFocused();
          await expect(region).toHaveAttribute('data-lookups', String(reads + 1));
          // Only another explicit retry enters a fresh unconfirmed
          // configuration; neither failed nor successful lookup admits a task.
          await retry.press(key);
          const cancel = region.getByRole('button', { name: 'Cancel new attempt', exact: true });
          await expect(cancel).toBeEnabled(); await expect(cancel).toBeFocused();
          await expect(region).toHaveAttribute('data-lookups', String(reads + 2));
          await cancel.click();
          await expect(region.getByRole('button', { name: 'Review task', exact: true })).toBeEnabled();
        }
        expect(await page.evaluate(() => window.wivyn.proactive.confirmations!.summaries())).toEqual([]);
        expect(await page.evaluate(async () => (await window.wivyn.proactive.tasks({ conversationId: (await window.wivyn.getConversation()).snapshot.conversationId })).items)).toEqual([]);
        await expect(region).toHaveAttribute('data-admissions', '0'); expect(desktop.calls()).toBe(0);
        await desktop.capture(`new-attempt-${context}-${key.toLowerCase()}-lookup-failure-focus`);
      } finally { await dispose(); }
    });
  }
}
