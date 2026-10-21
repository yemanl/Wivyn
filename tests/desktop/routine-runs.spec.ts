import { test, expect } from './fixtures.js';
import { legacyRunNow } from './run-now-legacy.js';
import type { Page, ElectronApplication } from '@playwright/test';
import type { Routine, Occurrence, TaskBinding } from '@wivyn/contracts';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const center = (p: Page) => p.getByRole('region', { name: 'Routines', exact: true });
const detail = (p: Page) => p.getByRole('region', { name: 'Task details', exact: true });
const reader = (p: Page) => p.getByRole('region', { name: 'Scrollable committed answer', exact: true });
const launch = (p: Page, o: Occurrence) => p.locator(`[data-occurrence-open="${o.occurrenceId}"]`);
const returnRun = (p: Page) => p.getByRole('button', { name: 'Back to routine runs', exact: true });
async function open(p: Page) {
  await p.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await p.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Routines', exact: true }).click();
  await expect(center(p).getByRole('button', { name: 'Refresh routines', exact: true })).toHaveAttribute('aria-disabled', 'false');
}
async function plan(p: Page, conversationId: string, title: string, content = 'Saved original instructions', scheduledAt = '2099-10-19T09:00:00.000Z', capabilities = false) {
  return p.evaluate(async ({ conversationId, title, content, scheduledAt, capabilities }) => {
    const preview = await window.wivyn.proactive.propose({ conversationId, title, content, proposalId: crypto.randomUUID(), routineId: crypto.randomUUID(), expectedRevision: 0,
      capabilities: capabilities ? await window.wivyn.proactive.capabilities() : [], budget: { modelRequests: 3, toolCalls: capabilities ? 1 : 0, durationMs: 60000 }, schedule: { kind: 'once', zone: 'UTC', at: scheduledAt } });
    return window.wivyn.proactive.confirm({ proposalId: preview.proposalId, digest: preview.digest, expectedRevision: 0 });
  }, { conversationId, title, content, scheduledAt, capabilities });
}
async function runNow(p: Page, r: Routine) {
  // The legacy entry no longer self-retires custody: acknowledge the delivered reply.
  return legacyRunNow(p, { routineId: r.routineId, revision: r.revision, conversationId: r.conversationId });
}
async function saved(p: Page, r: Routine, status: string) {
  await expect.poll(() => p.evaluate(async routineId => (await window.wivyn.proactive.occurrences({ routineId, limit: 32 })).items.find(o => o.taskId)?.taskId ?? null, r.routineId)).not.toBeNull();
  const o = await p.evaluate(async routineId => (await window.wivyn.proactive.occurrences({ routineId, limit: 32 })).items.find(o => o.taskId)!, r.routineId);
  const binding = { conversationId: r.conversationId, taskId: o.taskId! };
  await expect.poll(() => p.evaluate(b => window.wivyn.proactive.task(b).then(d => d.task.status), binding)).toBe(status);
  return { o, binding, task: await p.evaluate(b => window.wivyn.proactive.task(b), binding) };
}
async function observe(app: ElectronApplication) {
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
    const counts: Record<string, number> = {};
    for (const channel of ['task_confirmation', 'task_cancel', 'task_close_attention', 'inbox_decide', 'action_decide', 'action_resume', 'result_reference', 'submit', 'routine_run_now', 'routine_confirm']) {
      const key = `wivyn:${channel}`, original = handlers.get(key); if (!original) throw new Error(`Missing ${key}`);
      counts[channel] = 0; ipcMain.removeHandler(key); ipcMain.handle(key, (event, ...args: unknown[]) => { if (channel !== 'task_confirmation' || ['confirm', 'retry', 'acknowledge', 'release'].includes((args[0] as { operation: string }).operation)) counts[channel] = (counts[channel] ?? 0) + 1; return original(event, ...args); });
    }
    (globalThis as unknown as { __routineNavigationCounts: typeof counts }).__routineNavigationCounts = counts;
  });
}
const counts = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { __routineNavigationCounts: Record<string, number> }).__routineNavigationCounts);

test('saved scheduled and historical archived later-page B run opens exact outcomes with A selected; return and complete keyless restart', async ({ desktop }) => {
  desktop.answer('Native report needle\n' + 'Saved result line\n'.repeat(80));
  let { app, page } = await desktop.launch();
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const a = (await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId!;
  const b = (await page.evaluate(() => window.wivyn.createConversation(crypto.randomUUID()))).conversationId;
  await page.getByLabel('Message', { exact: true }).fill('A ordinary draft');
  for (let n = 0; n < 17; n++) {
    const binding = await page.evaluate(async ({ conversationId, n }) => {
      const input = { conversationId, taskId: crypto.randomUUID(), requestId: crypto.randomUUID(), content: `Earlier work ${n}`, capabilities: [], retryOf: null, budget: { modelRequests: 2, toolCalls: 0, durationMs: 60000 } };
      await window.wivyn.proactive.admit(input); const proof = await window.wivyn.proactive.confirmations!.reconcile(input);
      if (proof.disposition !== 'matched') throw new Error('Missing exact admission proof'); await window.wivyn.proactive.confirmations!.acknowledge(proof);
      return { conversationId, taskId: input.taskId };
    }, { conversationId: b, n });
    await expect.poll(() => page.evaluate(binding => window.wivyn.proactive.task(binding).then(d => d.task.status), binding)).toBe('completed');
  }
  const r = await plan(page, b, 'Historical plan'); await runNow(page, r); const historical = await saved(page, r, 'completed');
  const revised = await page.evaluate(async r => {
    const { conversationId, title, capabilities, budget, schedule } = r;
    const p = await window.wivyn.proactive.propose({ conversationId, title, capabilities, budget, schedule, content: 'Revised instructions', routineId: r.routineId, expectedRevision: r.revision, proposalId: crypto.randomUUID() });
    return window.wivyn.proactive.confirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: r.revision });
  }, r);
  expect(revised.revision).toBeGreaterThan(historical.o.revision);
  expect((await page.evaluate(conversationId => window.wivyn.proactive.tasks({ conversationId, limit: 16 }), b)).items.some(t => t.taskId === historical.binding.taskId)).toBe(false);
  await page.evaluate(binding => window.wivyn.proactive.archive({ ...binding, archived: true }), historical.binding);
  const due = await plan(page, b, 'Due scheduled plan', 'Scheduled original instructions', new Date(Date.now() - 1000).toISOString());
  const scheduled = await saved(page, due, 'completed'); expect(scheduled.o.kind).toBe('scheduled');
  // Pending preview and modification draft are separate from inspected run identity.
  await page.evaluate(async conversationId => window.wivyn.proactive.propose({ conversationId, title: 'Still pending', content: 'Not confirmed', proposalId: crypto.randomUUID(), routineId: crypto.randomUUID(), expectedRevision: 0, capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 1000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-19T10:00:00.000Z' } }), b);
  await open(page);
  const row = center(page).locator(`[data-routine-id="${r.routineId}"]`);
  await row.getByRole('button', { name: 'Modify plan', exact: true }).click();
  const title = page.getByRole('form', { name: 'Modify routine' }).getByLabel('Title', { exact: true }); await title.fill('Unsubmitted editor draft');
  const calls = desktop.calls(); await observe(app); const baseline = await counts(app);
  const outcomes = [historical, scheduled];
  for (const target of outcomes) {
    await launch(page, target.o).focus(); await page.keyboard.press('Enter');
    await expect(returnRun(page)).toBeFocused(); await expect(detail(page)).toContainText(target.binding.taskId); await expect(detail(page)).toContainText(b);
    await expect(detail(page)).toContainText('Status: completed'); await expect(reader(page)).toContainText('Native report needle');
    await expect(page.locator('.result-answer')).toHaveAttribute('data-result-id', target.task.resultId!);
    expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(a);
    await expect(page.locator('[data-routine-source]')).toHaveAttribute('inert', '');
    await page.getByRole('region', { name: 'Committed task result', exact: true }).getByRole('button', { name: 'Find in result', exact: true }).click();
    const query = page.getByLabel('Find saved result text', { exact: true }); await query.fill('needle'); await query.focus();
    const before = await reader(page).evaluate(el => { el.scrollTop = 110; return el.scrollTop; });
    await expect.poll(() => counts(app)).toEqual(baseline); await expect(query).toBeFocused(); expect(await reader(page).evaluate(el => el.scrollTop)).toBe(before);
    await returnRun(page).focus(); await page.keyboard.press('Space'); await expect(launch(page, target.o)).toBeFocused();
    await expect(title).toHaveValue('Unsubmitted editor draft'); await expect(center(page).getByRole('list', { name: 'Plans awaiting confirmation' })).toContainText('Still pending');
  }
  expect(await counts(app)).toEqual(baseline); expect(desktop.calls()).toBe(calls);
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click(); await expect(page.getByLabel('Message', { exact: true })).toHaveValue('A ordinary draft');
  await desktop.stop(); ({ app, page } = await desktop.launch({ keyless: true })); await open(page); await observe(app); const reopened = await counts(app);
  for (const target of outcomes) {
    await launch(page, target.o).click(); await expect(reader(page)).toContainText('Native report needle');
    await expect(detail(page)).toContainText(target.binding.taskId); await expect(page.locator('.result-answer')).toHaveAttribute('data-result-id', target.task.resultId!);
    const result = await page.evaluate(resultId => window.wivyn.proactive.result({ resultId }), target.task.resultId!);
    expect(result).toMatchObject({ taskId: target.binding.taskId, conversationId: b, occurrenceId: target.o.occurrenceId, routineId: target.o.routineId });
    await returnRun(page).click();
  }
  expect(await counts(app)).toEqual(reopened); expect(desktop.calls()).toBe(calls); expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(a);
  await desktop.capture('routine-runs-native-keyless-reopen');
});

test('routine outcomes remain failed/cancelled or no-task, with keyboard/media, retained ordinary admission and disconnect', async ({ desktop }) => {
  let { app, page } = await desktop.launch({ fault: 'before-admission' });
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const a = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  await page.getByLabel('Message', { exact: true }).fill('Original retained ordinary input'); await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8')).toContain('Original retained ordinary input');
  const journal = await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8');
  desktop.mode('fail'); const failedPlan = await plan(page, a, 'Failed plan'); await runNow(page, failedPlan); const failed = await saved(page, failedPlan, 'failed');
  desktop.mode('partial'); const cancelledPlan = await plan(page, a, 'Cancelled plan'); await runNow(page, cancelledPlan); const running = await saved(page, cancelledPlan, 'running');
  await page.evaluate(binding => window.wivyn.execution.tasks.cancel(binding), running.binding); const cancelled = await saved(page, cancelledPlan, 'cancelled'); desktop.releaseGeneration();
  const missing = await plan(page, a, 'Expired plan', 'Never admitted', new Date(Date.now() - 7200000).toISOString());
  await expect.poll(() => page.evaluate(routineId => window.wivyn.proactive.occurrences({ routineId, limit: 32 }).then(p => p.items[0]?.status), missing.routineId)).toBe('missed');
  await open(page); const noTask = center(page).locator(`[data-routine-id="${missing.routineId}"]`); await expect(noTask).toContainText('No task is available for this run'); await expect(noTask.locator('[data-occurrence-open]')).toHaveCount(0);
  const before = desktop.calls(); await observe(app); const baseline = await counts(app);
  for (const target of [failed, cancelled]) {
    await launch(page, target.o).click(); await expect(detail(page)).toContainText(`Status: ${target.task.task.status}`); await expect(reader(page)).toHaveCount(0);
    await returnRun(page).click(); await expect(launch(page, target.o)).toBeFocused();
  }
  for (const [width, height] of [[760, 560], [900, 700]] as const) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size[0], size[1]), [width, height] as [number, number]);
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme); await page.emulateMedia({ colorScheme: null });
      await launch(page, failed.o).focus(); await launch(page, failed.o).dispatchEvent('keydown', { key: 'Enter', keyCode: 229 }); await expect(returnRun(page)).toHaveCount(0);
      // The routine launcher is below the panel header. Its retained scroll offset
      // must not leave the newly focused return control outside the viewport.
      const scroller = page.getByRole('region', { name: 'Routines and inbox', exact: true });
      expect(await scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
      const outerScroll = await page.evaluate(() => [window.scrollX, window.scrollY]);
      await page.keyboard.press('Space'); await expect(returnRun(page)).toBeFocused(); await expect(returnRun(page)).toBeInViewport();
      expect(await page.evaluate(() => [window.scrollX, window.scrollY])).toEqual(outerScroll);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await returnRun(page).dispatchEvent('keydown', { key: 'Enter', keyCode: 229 }); await expect(returnRun(page)).toBeVisible();
      await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
      expect(await returnRun(page).evaluate(el => getComputedStyle(el).outlineWidth)).toBe('2px'); await page.keyboard.press('Enter'); await expect(launch(page, failed.o)).toBeFocused(); await expect(launch(page, failed.o)).toBeInViewport();
      await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' });
    }
  }
  await launch(page, failed.o).click();
  process.kill(Number(await readFile(join(desktop.directory, 'engine.lock/owner'), 'utf8')), 'SIGTERM');
  await expect(page.getByText('Engine connection unavailable. Loaded results remain readable and searchable. Reopen Wivyn to reconnect.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refresh selected task detail', exact: true })).toBeDisabled(); await returnRun(page).click(); await expect(launch(page, failed.o)).toBeDisabled(); await expect(page.locator('[data-routine-tab]')).toBeFocused();
  expect(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8')).toBe(journal); expect(await counts(app)).toEqual(baseline); expect(desktop.calls()).toBe(before);
  await desktop.capture('routine-runs-terminal-guarded-disconnected');
});

test('routine attention keeps uncertainty open across navigation/restart and only explicit stopped-proof closure changes it', async ({ desktop }) => {
  desktop.mode('execution'); let { page } = await desktop.launch({ execution: true }); await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const origin = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  const r = await plan(page, origin, 'Uncertain run', 'Fetch http://127.0.0.1/secret', undefined, true); await runNow(page, r); const attention = await saved(page, r, 'needs_attention');
  await open(page); await launch(page, attention.o).click(); await expect(detail(page)).toContainText('Attention check: open'); await expect(reader(page)).toHaveCount(0);
  const calls = desktop.calls(); await returnRun(page).click(); await launch(page, attention.o).click(); expect((await page.evaluate(b => window.wivyn.proactive.task(b), attention.binding)).attentionClosedAt).toBeNull();
  await desktop.stop(); ({ page } = await desktop.launch({ execution: true })); await open(page); await launch(page, attention.o).click(); await expect(detail(page)).toContainText('Attention check: open');
  await detail(page).getByRole('button', { name: 'I checked the effects — end attention check', exact: true }).click(); await expect(detail(page)).toContainText('Owner check ended at');
  const closed = await page.evaluate(b => window.wivyn.proactive.task(b), attention.binding); expect(closed.task).toEqual(attention.task.task); expect(closed.attentionClosedAt).not.toBeNull();
  await returnRun(page).click(); await launch(page, attention.o).click(); await expect(detail(page)).toContainText('uncertain outcome is retained'); await expect(reader(page)).toHaveCount(0); expect(desktop.calls()).toBe(calls);
  await desktop.stop(); ({ page } = await desktop.launch({ keyless: true, execution: true })); await open(page); await launch(page, attention.o).click(); await expect(detail(page)).toContainText(closed.attentionClosedAt!); expect(desktop.calls()).toBe(calls);
  await desktop.capture('routine-runs-closed-attention-keyless');
});
