import { build } from 'esbuild';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Desktop } from './fixtures.js';
import { test, expect } from './fixtures.js';
import { TaskConfirmationJournalSchema } from '@wivyn/contracts';
import { withholdTaskAdmissionsInMain } from './task-confirmation-transport.js';

const journal = async (desktop: Desktop) => TaskConfirmationJournalSchema.parse(JSON.parse(await readFile(join(desktop.directory, 'desktop-task-confirmations.json'), 'utf8'))).entries;

// Production workspace and admission/recovery sessions, actual preload/Main/Engine
// and file. Only cleanup reply timing (and size-test discovery) is controlled.
async function mountWorkspace(desktop: Desktop, size = false, lostAck = false) {
  const { app, page } = await desktop.launch({ keyless: true, ...(lostAck ? { fault: 'task-lost-ack' as const } : {}) });
  const bundle = await build({
    stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'confirmation-lifetime.tsx', loader: 'tsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { TaskWorkspace } from './TaskWorkspace';
      const host = document.createElement('section'); host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Confirmation lifetime workspace');
      Object.assign(host.style, { position: 'fixed', inset: '60px 8px 8px', overflow: 'auto', background: 'var(--background)', padding: '8px', zIndex: '100' }); document.body.append(host);
      const base = window.wivyn.proactive; host.dataset.admissions = '0';
      let visible = true, connected = true, finish;
      async function cleanup(kind, input) {
        host.dataset.cleanup = 'pending'; await new Promise(resolve => { finish = resolve; });
        await base.confirmations[kind](input); host.dataset.cleanup = 'complete';
      }
      ${size ? "const sizeCapabilities = Array.from({ length: 64 }, () => ({ id: crypto.randomUUID(), label: '\\u0001'.repeat(120) }));" : ''}
      const client = { ...base, admit: input => { host.dataset.admissions = String(Number(host.dataset.admissions) + 1); return base.admit(input); }, confirmations: { ...base.confirmations,
        acknowledge: input => cleanup('acknowledge', input), release: input => cleanup('release', input) },
        ${size ? "capabilities: async () => sizeCapabilities," : ''}
      };
      const root = createRoot(host);
      window.wivyn.getConversation().then(({ snapshot }) => {
        const render = () => flushSync(() => root.render(visible ? <TaskWorkspace client={client} conversationId={snapshot.conversationId} connected={connected} /> : <p>Workspace unmounted</p>));
        host.addEventListener('confirmation-lifetime-control', event => {
          if (event.detail === 'hide') { visible = false; render(); }
          if (event.detail === 'show') { visible = true; render(); }
          if (event.detail === 'disconnect') { connected = false; render(); }
          if (event.detail === 'reconnect') { connected = true; render(); }
          if (event.detail === 'complete') finish();
        });
        render();
      });
      host.addEventListener('confirmation-lifetime-dispose', () => { flushSync(() => root.unmount()); host.remove(); }, { once: true });
    ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
  });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const region = page.getByRole('region', { name: 'Confirmation lifetime workspace', exact: true });
  const control = (action: string) => region.evaluate((element, action) => { element.dispatchEvent(new CustomEvent('confirmation-lifetime-control', { detail: action })); }, action);
  const dispose = () => region.evaluate(element => element.dispatchEvent(new Event('confirmation-lifetime-dispose')));
  return { app, page, region, control, dispose };
}

for (const disposition of ['matched', 'absent'] as const) {
  test(`task cleanup ${disposition}: real removal across unmount retires exact shared attempt and preserves B`, async ({ desktop }) => {
    const { app, page, region, control, dispose } = await mountWorkspace(desktop, false, disposition === 'matched');
    try {
      if (disposition === 'absent') {
        await app.evaluate(withholdTaskAdmissionsInMain, 1); await page.evaluate(() => window.wivyn.getHealth());
        await expect.poll(() => app.evaluate(() => (globalThis as any).__confirmationSeam.installed)).toBe(true);
      }
      await region.getByLabel('Task instructions', { exact: true }).fill('Retained lifetime instructions');
      await region.getByRole('button', { name: 'Review task', exact: true }).click();
      await region.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
      await expect(region.getByRole('alert')).toContainText('Reply unavailable');
      const saved = (await journal(desktop))[0]!;
      const other = await page.evaluate(async () => {
        const origin = await window.wivyn.createConversation(crypto.randomUUID());
        const input = { taskId: crypto.randomUUID(), requestId: crypto.randomUUID(), conversationId: origin.conversationId, content: 'Unrelated retained B', capabilities: [], retryOf: null, budget: { modelRequests: 1, toolCalls: 0, durationMs: 60000 } };
        await window.wivyn.proactive.admit(input); return input;
      });
      await region.getByRole('button', { name: 'Refresh retained confirmations', exact: true }).click();
      await region.getByRole('button', { name: `Inspect saved confirmation ${saved.taskId}`, exact: true }).click();
      await expect(region.getByRole('region', { name: 'Retained task confirmations', exact: true })).toContainText(disposition === 'matched' ? 'Verified admitted' : 'Verified absent');
      await region.getByRole('button', { name: disposition === 'matched' ? 'Acknowledge admitted confirmation' : 'Cancel retained confirmation', exact: true }).click();
      await expect(region).toHaveAttribute('data-cleanup', 'pending'); await control('hide');
      if (disposition === 'matched') {
        await control('show');
        await expect(region.getByRole('button', { name: 'Review task', exact: true })).toBeDisabled();
      }
      await control('complete'); await expect(region).toHaveAttribute('data-cleanup', 'complete');
      await expect.poll(() => journal(desktop)).toEqual([other]);
      if (disposition === 'absent') await control('show');
      await expect(region.getByRole('region', { name: 'Retained task confirmations', exact: true })).toContainText(other.taskId);
      await expect(region.getByLabel('Task instructions', { exact: true })).toBeEditable();
      await expect(region.getByRole('button', { name: 'Review task', exact: true })).toBeEnabled();
      await region.getByRole('button', { name: 'Review task', exact: true }).click();
      await expect(region.getByRole('button', { name: 'Confirm and create task', exact: true })).toBeEnabled();
      await expect(region.getByRole('button', { name: 'Cancel review', exact: true })).toBeEnabled();
      expect(await journal(desktop)).toEqual([other]); expect(desktop.calls()).toBe(0);
      await desktop.capture(`task-cleanup-${disposition}-panel-lifetime`);
    } finally { await dispose(); }
  });
}

test('mounted definite size rejection leaves an editable draft and zero saved admissions or provider calls', async ({ desktop }) => {
  const { page, region, dispose } = await mountWorkspace(desktop, true);
  try {
    const text = '\u0001'.repeat(8000);
    await region.getByLabel('Task instructions', { exact: true }).fill(text);
    await region.getByRole('button', { name: 'Review task', exact: true }).click();
    await region.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
    await expect(region.getByRole('alert')).toHaveCount(1);
    await expect(region.getByRole('checkbox', { name: /Unavailable saved selection/ })).toHaveCount(0);
    await expect(region.getByRole('alert')).toContainText('not sent or saved');
    await expect(region.getByRole('alert')).toContainText('request-size limit');
    await expect(region.getByRole('button', { name: 'Review task', exact: true })).toBeEnabled();
    await expect(region.getByRole('form', { name: 'Configure task', exact: true }).getByRole('checkbox', { checked: true })).toHaveCount(64);
    await expect(region.getByLabel('Task instructions', { exact: true })).toBeEditable();
    await expect(region.getByLabel('Task instructions', { exact: true })).toHaveValue(text);
    expect(await page.evaluate(() => window.wivyn.proactive.confirmations!.summaries())).toEqual([]);
    expect(await page.evaluate(async () => (await window.wivyn.proactive.tasks({ conversationId: (await window.wivyn.getConversation()).snapshot.conversationId })).items)).toEqual([]); expect(desktop.calls()).toBe(0);
  } finally { await dispose(); }
});

test('mounted 65th-origin rejection preserves the full journal and restores draft editing', async ({ desktop }) => {
  await desktop.launch({ keyless: true }); await desktop.stop();
  const entries = Array.from({ length: 64 }, () => ({ conversationId: randomUUID(), taskId: randomUUID(), requestId: randomUUID(), content: 'Synthetic existing retained confirmation', capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 60000 }, retryOf: null }));
  const path = join(desktop.directory, 'desktop-task-confirmations.json');
  await writeFile(path, JSON.stringify(TaskConfirmationJournalSchema.parse({ schemaVersion: 1, entries })), { mode: 0o600 });
  const before = await readFile(path);
  const { page, region, dispose } = await mountWorkspace(desktop);
  try {
    await region.getByLabel('Task instructions', { exact: true }).fill('Unsaved 65th-origin draft');
    await region.getByRole('button', { name: 'Review task', exact: true }).click();
    await region.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
    await expect(region.getByRole('alert')).toContainText('not sent or saved');
    await expect(region.getByRole('alert')).toContainText('capacity');
    await expect(region.getByLabel('Task instructions', { exact: true })).toBeEditable();
    await expect(region.getByLabel('Task instructions', { exact: true })).toHaveValue('Unsaved 65th-origin draft');
    await expect(region.getByRole('button', { name: 'Review task', exact: true })).toBeEnabled();
    expect(await readFile(path)).toEqual(before);
    expect(await page.evaluate(async () => (await window.wivyn.proactive.tasks({ conversationId: (await window.wivyn.getConversation()).snapshot.conversationId })).items)).toEqual([]); expect(desktop.calls()).toBe(0);
  } finally { await dispose(); }
});

test('normal successful confirmation announces verified admission when automatic cleanup persistence fails, including panel remount', async ({ desktop }) => {
  const { page, region, control, dispose } = await mountWorkspace(desktop);
  try {
    await region.getByLabel('Task instructions', { exact: true }).fill('Admitted task with unresolved local cleanup');
    await region.getByRole('button', { name: 'Review task', exact: true }).click();
    await region.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
    // This is the initial admission's automatic acknowledgement, with its real
    // admission ACK and exact matched proof already accepted by the controller.
    await expect(region).toHaveAttribute('data-cleanup', 'pending');
    const saved = (await journal(desktop))[0]!;
    const path = join(desktop.directory, 'desktop-task-confirmations.json'); const before = await readFile(path);
    await mkdir(path + '.tmp'); // Real Main cleanup write failure; no production fault API.
    await control('complete');
    const recovery = region.getByRole('region', { name: 'Retained task confirmations', exact: true });
    await expect(recovery.getByRole('alert')).toContainText('The exact task was admitted.');
    await expect(recovery.getByRole('alert')).toContainText(saved.taskId);
    await expect(recovery.getByRole('alert')).toContainText('Local cleanup is unresolved');
    await expect(region.getByText(/Reply unavailable/)).toHaveCount(0);
    await expect(region.getByRole('button', { name: 'Retry original confirmation', exact: true })).toBeDisabled();
    await expect(region.getByRole('button', { name: 'Confirm and create task', exact: true })).toBeDisabled();
    await expect(region.getByRole('button', { name: 'Cancel review', exact: true })).toBeDisabled();
    await expect(region.getByRole('button', { name: 'Review task', exact: true })).toBeDisabled();
    expect(await page.evaluate(() => window.wivyn.proactive.confirmations!.summaries().then(() => 'unexpected success', error => error.message))).toContain('confirmation_uncertain');
    expect(await page.evaluate(binding => window.wivyn.proactive.confirmations!.read(binding).then(() => 'unexpected success', error => error.message), { conversationId: saved.conversationId, taskId: saved.taskId, requestId: saved.requestId })).toContain('confirmation_uncertain');
    await control('hide'); await control('show');
    await expect(recovery.getByRole('alert')).toContainText('The exact task was admitted.');
    await expect(recovery.getByRole('alert')).toContainText(saved.taskId);
    await expect(recovery.getByRole('alert')).toContainText('Local cleanup is unresolved');
    await expect(region.getByText(/Reply unavailable/)).toHaveCount(0);
    expect(await readFile(path)).toEqual(before); expect(await journal(desktop)).toEqual([saved]);
    expect((await page.evaluate(id => window.wivyn.proactive.tasks({ conversationId: id }), saved.conversationId)).items.map(task => task.taskId)).toEqual([saved.taskId]);
    expect(desktop.calls()).toBe(0);
    await desktop.capture('normal-task-confirmation-admitted-cleanup-uncertain');
  } finally { await dispose(); }
});


for (const recoveryCleanup of [false, true]) {
  test(`mounted ${recoveryCleanup ? 'recovery' : 'automatic'} cleanup during disconnect permits the next configuration without remount or resend`, async ({ desktop }) => {
    const { page, region, control, dispose } = await mountWorkspace(desktop, false, recoveryCleanup);
    try {
      await region.getByLabel('Task instructions', { exact: true }).fill('Original disconnected cleanup task');
      await region.getByLabel('Model requests', { exact: true }).fill('2');
      await region.getByLabel('Tool executions', { exact: true }).fill('0');
      await region.getByLabel('Duration (milliseconds)', { exact: true }).fill('120000');
      await region.getByRole('button', { name: 'Review task', exact: true }).click();
      await region.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
      if (recoveryCleanup) await expect(region.getByRole('alert')).toContainText('Reply unavailable');
      else await expect(region).toHaveAttribute('data-cleanup', 'pending');
      const saved = (await journal(desktop))[0]!;
      if (recoveryCleanup) {
        await region.getByRole('button', { name: 'Refresh retained confirmations', exact: true }).click();
        await region.getByRole('button', { name: `Inspect saved confirmation ${saved.taskId}`, exact: true }).click();
        await region.getByRole('button', { name: 'Acknowledge admitted confirmation', exact: true }).click();
      }
      await expect(region).toHaveAttribute('data-cleanup', 'pending');
      await expect(region).toHaveAttribute('data-admissions', '1');
      await control('disconnect');
      await expect(region.getByRole('button', { name: 'Confirm and create task', exact: true })).toBeDisabled();
      await control('complete'); await expect(region).toHaveAttribute('data-cleanup', 'complete');
      await expect.poll(() => journal(desktop)).toEqual([]);
      await expect(region.getByRole('region', { name: 'Confirm task allowance', exact: true })).toHaveCount(0);
      await control('reconnect');
      await region.getByRole('button', { name: 'Refresh task capabilities', exact: true }).click();
      await region.getByLabel('Task instructions', { exact: true }).fill('Next independent task after cleanup');
      await region.getByLabel('Model requests', { exact: true }).fill('3');
      await region.getByLabel('Tool executions', { exact: true }).fill('0');
      await region.getByLabel('Duration (milliseconds)', { exact: true }).fill('120001');
      await region.getByRole('button', { name: 'Review task', exact: true }).click();
      const next = region.getByRole('region', { name: 'Confirm task allowance', exact: true });
      await expect(next).toContainText('Next independent task after cleanup');
      await expect(next).toContainText('3 model requests; 0 tool executions; 120001 milliseconds');
      await expect(next).not.toContainText(saved.taskId); await expect(next).not.toContainText(saved.requestId);
      await expect(next.getByRole('button', { name: 'Confirm and create task', exact: true })).toBeEnabled();
      // Configuring the next review cannot resend the accepted original or save
      // the unconfirmed replacement. Same mounted workspace, real Main file/Engine.
      expect(await journal(desktop)).toEqual([]);
      await expect(region).toHaveAttribute('data-admissions', '1');
      expect((await page.evaluate(id => window.wivyn.proactive.tasks({ conversationId: id }), saved.conversationId)).items.map(task => task.taskId)).toEqual([saved.taskId]);
      expect(desktop.calls()).toBe(0);
      await desktop.capture(`task-${recoveryCleanup ? 'recovery' : 'automatic'}-cleanup-disconnected-next-review`);
    } finally { await dispose(); }
  });
}
