import { test, expect } from './fixtures.js';
import { seedRunHistory } from './routine-run-setup.js';
import type { Page, ElectronApplication } from '@playwright/test';
import type { Occurrence } from '@wivyn/contracts';
const receipt = (page: Page) => page.getByRole('region', { name: 'Requested routine run', exact: true });
const detail = (page: Page) => page.getByRole('region', { name: 'Task details', exact: true });
const reader = (page: Page) => page.getByRole('region', { name: 'Scrollable committed answer', exact: true });
async function open(page: Page) {
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Routines', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Refresh routines', exact: true })).toHaveAttribute('aria-disabled', 'false');
}
async function observe(app: ElectronApplication) {
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers;
    const counts: Record<string, number> = {}; const inputs: unknown[] = [];
    const confirmationOperations: Record<string, number> = {};
    const runNowOperations: Record<string, number> = {};
    for (const op of ['run_now_request', 'occurrence_get', 'routine_run_now', 'routine_confirm', 'task_confirmation', 'task_close_attention', 'action_decide', 'action_resume', 'inbox_decide', 'result_reference', 'submit']) {
      const key = `wivyn:${op}`, original = handlers.get(key); if (!original) throw new Error(key);
      counts[op] = 0; ipcMain.removeHandler(key); ipcMain.handle(key, (event, ...args) => {
        let mutation = true;
        if (op === 'run_now_request') {
          const operation = (args[0] as { operation: string }).operation; runNowOperations[operation] = (runNowOperations[operation] ?? 0) + 1;
          mutation = ['capture', 'retry', 'acknowledge', 'release'].includes(operation);
          if (operation === 'capture') counts.routine_run_now = (counts.routine_run_now ?? 0) + 1;
        }
        if (op === 'task_confirmation') {
          const operation = (args[0] as { operation: string }).operation;
          confirmationOperations[operation] = (confirmationOperations[operation] ?? 0) + 1;
          // This fixed channel also carries read-only discovery/inspection.
          mutation = ['confirm', 'retry', 'acknowledge', 'release'].includes(operation);
        }
        if (mutation) counts[op] = (counts[op] ?? 0) + 1;
        if (op === 'occurrence_get') inputs.push(args[0]);
        return original(event, ...args);
      });
    }
    (globalThis as unknown as { __receiptEvidence: { counts: typeof counts; inputs: unknown[]; confirmationOperations: typeof confirmationOperations; runNowOperations: typeof runNowOperations } }).__receiptEvidence = { counts, inputs, confirmationOperations, runNowOperations };
  });
}
const evidence = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { __receiptEvidence: { counts: Record<string, number>; confirmationOperations: Record<string, number>; runNowOperations: Record<string, number>; inputs: { schemaVersion: number; operation: string; input: object }[] } }).__receiptEvidence);

test('UI Run now retains the genuine 33rd occurrence, exact refresh/open/return and original committed result after complete keyless restart', async ({ desktop }) => {
  desktop.answer('Native acknowledged result needle\n' + 'Committed saved report\n'.repeat(60));
  let { app, page } = await desktop.launch();
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const a = (await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId!;
  const b = (await page.evaluate(() => window.wivyn.createConversation(crypto.randomUUID()))).conversationId;
  await desktop.stop(); const seeded = await seedRunHistory(desktop.directory, b);
  ({ app, page } = await desktop.launch());
  await page.getByLabel('Message', { exact: true }).fill('Retained ordinary A draft');
  await open(page); const row = page.locator(`[data-routine-id="${seeded.routine.routineId}"]`);
  await expect(row.locator('[data-occurrence-id]')).toHaveCount(32);
  await row.getByRole('button', { name: 'Modify plan', exact: true }).click();
  const editor = page.getByRole('form', { name: 'Modify routine', exact: true });
  await editor.getByLabel('Duration in milliseconds', { exact: true }).fill('1e3');
  await observe(app); const calls = desktop.calls();
  await row.getByRole('button', { name: 'Run now', exact: true }).focus();
  await row.getByRole('button', { name: 'Run now', exact: true }).dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true });
  expect((await evidence(app)).counts.routine_run_now).toBe(0); await expect(receipt(page)).toHaveCount(0);
  await page.keyboard.press('Enter');
  const refresh = receipt(page).getByRole('button', { name: 'Refresh run status', exact: true });
  await expect(refresh).toBeFocused(); await expect(refresh).toBeInViewport();
  await expect(receipt(page)).toContainText('Original acknowledgement: reserved'); await expect(receipt(page)).toContainText(b);
  const occurrenceId = (await receipt(page).getAttribute('data-receipt-occurrence'))!;
  const input = { conversationId: b, routineId: seeded.routine.routineId, occurrenceId };
  await expect(row.locator(`[data-occurrence-id="${occurrenceId}"]`)).toHaveCount(0);
  // Native execution settles independently. Only the explicit UI refresh publishes its status.
  await expect.poll(() => page.evaluate(input => window.wivyn.proactive.occurrence!(input).then(v => v.occurrence.taskId), input)).not.toBeNull();
  const occurrence = await page.evaluate(input => window.wivyn.proactive.occurrence!(input).then(v => v.occurrence), input);
  const binding = { conversationId: b, taskId: occurrence.taskId! };
  await expect.poll(() => page.evaluate(binding => window.wivyn.proactive.task(binding).then(v => v.task.status), binding)).toBe('completed');
  const task = await page.evaluate(binding => window.wivyn.proactive.task(binding), binding);
  await page.evaluate(binding => window.wivyn.proactive.archive({ ...binding, archived: true }), binding);
  await page.evaluate(conversationId => window.wivyn.updateConversation({ action: 'archive', conversationId, archived: true }), b);
  const baseline = await evidence(app); await refresh.focus(); await page.keyboard.press('Space');
  const launch = receipt(page).getByRole('button', { name: 'Open requested run task', exact: true }); await expect(launch).toHaveAttribute('aria-disabled', 'false');
  const afterRead = await evidence(app); expect(afterRead.counts.occurrence_get).toBe(baseline.counts.occurrence_get! + 1); expect(afterRead.inputs.at(-1)).toMatchObject({ schemaVersion: 13, operation: 'occurrence_get', input });
  await page.getByRole('button', { name: 'Refresh routines', exact: true }).click(); await expect(receipt(page)).toHaveAttribute('data-receipt-occurrence', occurrenceId);
  await launch.focus(); await page.keyboard.press('Enter');
  const back = page.getByRole('button', { name: 'Back to routine runs', exact: true }); await expect(back).toBeFocused(); await expect(back).toBeInViewport();
  await expect(detail(page)).toContainText(binding.taskId); await expect(detail(page)).toContainText(b); await expect(reader(page)).toContainText('Native acknowledged result needle');
  await expect(page.locator('.result-answer')).toHaveAttribute('data-result-id', task.resultId!);
  expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(a);
  await back.focus(); await page.keyboard.press('Space'); await expect(launch).toBeFocused(); await expect(launch).toBeInViewport(); await expect(editor.getByLabel('Duration in milliseconds', { exact: true })).toHaveValue('1e3');
  const final = await evidence(app); for (const op of ['routine_confirm', 'task_confirmation', 'task_close_attention', 'action_decide', 'action_resume', 'inbox_decide', 'result_reference', 'submit']) expect(final.counts[op], op).toBe(0); expect(final.counts.routine_run_now).toBe(1);
  expect(final.confirmationOperations.summaries).toBeGreaterThan(0);
  expect(desktop.calls()).toBe(calls + 1);
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click(); await expect(page.getByLabel('Message', { exact: true })).toHaveValue('Retained ordinary A draft');
  await desktop.stop(); ({ app, page } = await desktop.launch({ keyless: true })); await observe(app); await open(page); await expect(receipt(page)).toHaveCount(0);
  const reopenedRow = page.locator(`[data-routine-id="${seeded.routine.routineId}"]`); await expect(reopenedRow.locator(`[data-occurrence-id="${occurrenceId}"]`)).toHaveCount(0);
  await page.getByRole('button', { name: `More occurrences: ${seeded.routine.title}`, exact: true }).click();
  await page.locator(`[data-occurrence-open="${occurrenceId}"]`).click(); await expect(detail(page)).toContainText(binding.taskId); await expect(reader(page)).toContainText('Native acknowledged result needle');
  const result = await page.evaluate(resultId => window.wivyn.proactive.result({ resultId }), task.resultId!);
  expect(result).toMatchObject({ occurrenceId, taskId: binding.taskId, routineId: seeded.routine.routineId, conversationId: b }); expect(desktop.calls()).toBe(calls + 1);
  const reopened = await evidence(app);
  for (const op of ['routine_run_now', 'routine_confirm', 'task_confirmation', 'task_close_attention', 'action_decide', 'action_resume', 'inbox_decide', 'result_reference', 'submit']) expect(reopened.counts[op], `keyless reopen: ${op}`).toBe(0);
  expect(reopened.confirmationOperations.summaries).toBeGreaterThan(0); expect(reopened.runNowOperations.summaries).toBeGreaterThan(0);
  await desktop.capture('run-receipt-33rd-native-restart');
});

test('paused UI Run now receipt uses strict private arguments; compact keyboard/media and disconnected last-confirmed content', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  const conversationId = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  const routine = await page.evaluate(async conversationId => {
    const p = await window.wivyn.proactive.propose({ conversationId, title: 'Paused receipt', content: 'Native taskless status', proposalId: crypto.randomUUID(), routineId: crypto.randomUUID(), expectedRevision: 0, capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 60000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T10:00:00.000Z' } });
    const r = await window.wivyn.proactive.confirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: 0 }); return window.wivyn.proactive.pause({ routineId: r.routineId, expectedRevision: r.revision, requestId: crypto.randomUUID() });
  }, conversationId);
  await open(page); const row = page.locator(`[data-routine-id="${routine.routineId}"]`); await row.getByRole('button', { name: 'Run now', exact: true }).click();
  const refresh = receipt(page).getByRole('button', { name: 'Refresh run status', exact: true }); await expect(refresh).toBeFocused();
  const occurrenceId = (await receipt(page).getAttribute('data-receipt-occurrence'))!;
  const input = { conversationId, routineId: routine.routineId, occurrenceId };
  await expect.poll(() => page.evaluate(input => window.wivyn.proactive.occurrence!(input).then(v => v.occurrence.status), input)).toBe('blocked');
  await refresh.click(); await expect(receipt(page)).toContainText('blocked (provider_unavailable)'); await expect(receipt(page).getByRole('button', { name: 'Open requested run task', exact: true })).toHaveCount(0);
  const request = { schemaVersion: 13, id: '00000000-0000-4000-8000-000000000001', operation: 'occurrence_get', input };
  const boundary = await app.evaluate(async ({ ipcMain, BrowserWindow }, request) => {
    const handler = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers.get('wivyn:occurrence_get')!;
    const sender = BrowserWindow.getAllWindows()[0]!.webContents; const event = { sender, senderFrame: sender.mainFrame };
    const outcomes = [];
    for (const args of [[request, {}], [{ ...request, input: { ...request.input, extra: true } }], [{ ...request, padding: '界'.repeat(4096) }], [{ ...request, schemaVersion: 12 }]]) { try { await handler(event, ...args); outcomes.push(false); } catch { outcomes.push(true); } }
    try { await handler({ ...event, senderFrame: {} }, request); outcomes.push(false); } catch { outcomes.push(true); }
    return outcomes;
  }, request); expect(boundary).toEqual([true, true, true, true, true]);
  const methodArgs = await page.evaluate(async input => {
    const call = window.wivyn.proactive.occurrence as (...args: unknown[]) => Promise<unknown>; const result = [];
    for (const args of [[], [input, {}], [{ ...input, occurrenceId: 123 }]]) { try { await call(...args); result.push(false); } catch { result.push(true); } } return result;
  }, input); expect(methodArgs).toEqual([true, true, true]);
  for (const size of [[760, 560], [900, 700]] as const) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size[0], size[1]), [...size] as [number, number]);
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme); await page.emulateMedia({ colorScheme: null, forcedColors: 'active', reducedMotion: 'reduce' });
      await refresh.focus(); await refresh.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 }); await expect(refresh).toBeFocused();
      await page.keyboard.press('Enter'); await expect(refresh).toHaveAttribute('aria-disabled', 'false'); expect(await refresh.evaluate(el => getComputedStyle(el).outlineWidth)).toBe('2px');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  }
  const { readFile } = await import('node:fs/promises'); const { join } = await import('node:path');
  process.kill(Number(await readFile(join(desktop.directory, 'engine.lock/owner'), 'utf8')), 'SIGTERM');
  await expect(refresh).toBeDisabled(); await expect(receipt(page)).toContainText('Last confirmed'); await expect(receipt(page)).toContainText(occurrenceId); await expect(page.getByRole('region', { name: 'Retained Run now requests', exact: true })).toContainText('Local request discovery unavailable or pending. Do not assume there are no retained requests'); expect(desktop.calls()).toBe(0);
  await desktop.capture('run-receipt-taskless-disconnected');
});
