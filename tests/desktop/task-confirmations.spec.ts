import { captureDesign } from './design-capture.js';
import { withholdTaskAdmissionsInMain } from './task-confirmation-transport.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect } from './fixtures.js';
import { TaskConfirmationJournalSchema } from '@wivyn/contracts';
import type { Desktop } from './fixtures.js';

async function journal(desktop: Desktop) {
  return TaskConfirmationJournalSchema.parse(JSON.parse(await readFile(join(desktop.directory, 'desktop-task-confirmations.json'), 'utf8'))).entries;
}
async function tasks(page: Page, skills = false) {
  await page.getByRole('button', { name: skills ? 'Skills & actions' : 'Routines & inbox', exact: true }).click();
  if (!skills) await page.getByRole('button', { name: 'Tasks', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Review task', exact: true })).toBeVisible();
}
async function review(page: Page, text: string) {
  await page.getByLabel('Task instructions', { exact: true }).fill(text);
  await page.getByLabel('Model requests', { exact: true }).fill('3');
  await page.getByLabel('Tool executions', { exact: true }).fill('0');
  await page.getByLabel('Duration (milliseconds)', { exact: true }).fill('123457');
  await expect(page.getByRole('button', { name: 'Review task', exact: true })).toBeEnabled();
  const choices = page.getByRole('form', { name: 'Configure task', exact: true }).getByRole('checkbox');
  if (await choices.count()) { await expect(choices).toHaveCount(2); await choices.nth(1).uncheck(); }
  await page.getByRole('button', { name: 'Review task', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Confirm task allowance', exact: true })).toContainText(text);
}
// Spec-local Main transport interception. Capture the existing utilityProcess on
// a genuine health reply, then suppress exactly one task admission post. Main's
// real mounted confirmation, private file and all other worker traffic remain live.
async function withholdOneAdmission(app: ElectronApplication, page: Page, maximum = 1) {
  await app.evaluate(withholdTaskAdmissionsInMain, maximum);
  await page.evaluate(() => window.wivyn.getHealth());
  await expect.poll(() => app.evaluate(() => (globalThis as any).__confirmationSeam.installed)).toBe(true);
}

test('mounted lost committed ACK: full Engine/Electron restart restores exact review in another selected chat, no resubmission', async ({ desktop }) => {
  let { app, page } = await desktop.launch({ fault: 'task-lost-ack', execution: true, workspace: true });
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const source = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  await tasks(page); await review(page, 'Saved committed confirmation 中文 <b>inert</b>');
  const allowanceReview = page.getByRole('region', { name: 'Confirm task allowance', exact: true });
  await allowanceReview.locator('.confirmation-source').scrollIntoViewIfNeeded();
  await expect(allowanceReview.locator('.confirmation-source')).toBeInViewport({ ratio: 1 });
  await desktop.capture('t10-task-allowance-review');
  await allowanceReview.getByRole('button', { name: 'Confirm and create task', exact: true }).scrollIntoViewIfNeeded();
  await allowanceReview.getByRole('button', { name: 'Confirm and create task', exact: true }).focus();
  await expect(allowanceReview.getByRole('button', { name: 'Confirm and create task', exact: true })).toBeInViewport({ ratio: 1 });
  await desktop.capture('t10-task-allowance-answers');
  expect(await page.evaluate(() => window.wivyn.proactive.confirmations!.summaries())).toEqual([]);
  await page.getByRole('button', { name: 'Cancel review', exact: true }).click();
  expect(await page.evaluate(() => window.wivyn.proactive.confirmations!.summaries())).toEqual([]);
  await expect(page.getByLabel('Task instructions', { exact: true })).toBeEditable();
  await expect(page.getByLabel('Task instructions', { exact: true })).toHaveValue('Saved committed confirmation 中文 <b>inert</b>');
  await review(page, 'Saved committed confirmation 中文 <b>inert</b>');
  await page.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Reply unavailable');
  const saved = (await journal(desktop))[0]!; expect(saved.conversationId).toBe(source); expect(saved.capabilities).toHaveLength(1); expect(saved.budget).toEqual({ modelRequests: 3, toolCalls: 0, durationMs: 123457 });
  await expect.poll(() => page.evaluate(v => window.wivyn.proactive.task({ conversationId: v.conversationId, taskId: v.taskId }).then(d => d.task.status), saved)).toBe('completed');
  const before = await page.evaluate(v => window.wivyn.proactive.task({ conversationId: v.conversationId, taskId: v.taskId }), saved);
  const other = await page.evaluate(async () => { const id = crypto.randomUUID(); await window.wivyn.createConversation(id); await window.wivyn.selectConversation(id); return id; });
  await desktop.stop(); ({ app, page } = await desktop.launch({ keyless: true, execution: true, workspace: true }));
  expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(other);
  await tasks(page); await page.getByRole('button', { name: `Inspect saved confirmation ${saved.taskId}`, exact: true }).click();
  const region = page.getByRole('region', { name: 'Retained task confirmations', exact: true });
  await expect(region).toContainText('Verified admitted');
  const exact = page.getByRole('region', { name: 'Exact saved task confirmation', exact: true });
  await expect(exact).toContainText(saved.content); await expect(exact).toContainText(saved.requestId); await expect(exact).toContainText(source);
  await expect(exact).toContainText(`${saved.budget.modelRequests} model requests`); await expect(exact).toContainText(`${saved.budget.toolCalls} tool executions`); await expect(exact).toContainText(`${saved.budget.durationMs} milliseconds`);
  expect(await page.evaluate(v => window.wivyn.proactive.confirmations!.read(v), { conversationId: source, taskId: saved.taskId, requestId: saved.requestId })).toEqual(saved);
  expect(await page.evaluate(v => window.wivyn.proactive.task({ conversationId: v.conversationId, taskId: v.taskId }), saved)).toEqual(before);
  expect(desktop.calls()).toBe(1); expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(other);
  await captureDesign(desktop, app, page, 'retained-task-discovery', region.getByRole('button', { name: 'Refresh retained confirmations', exact: true }));
  const savedCard = region.locator('.owner-confirmation');
  await savedCard.locator('.confirmation-source').scrollIntoViewIfNeeded();
  await expect(savedCard.locator('.confirmation-source')).toBeInViewport({ ratio: 1 });
  await desktop.capture('t10-retained-confirmation-review');
  const acknowledge = savedCard.getByRole('button', { name: 'Acknowledge admitted confirmation', exact: true });
  await acknowledge.focus(); await expect(acknowledge).toBeInViewport({ ratio: 1 });
  await desktop.capture('t10-retained-confirmation-answers');
  const owner = Number(await readFile(join(desktop.directory, 'engine.lock/owner'), 'utf8')); process.kill(owner, 'SIGTERM');
  await expect(page.getByRole('region', { name: 'Retained task confirmations', exact: true })).toContainText('Engine disconnected');
  await expect(exact).toContainText(saved.content);
  await expect(page.getByRole('button', { name: 'Acknowledge admitted confirmation', exact: true })).toBeDisabled();
  expect(await journal(desktop)).toEqual([saved]); expect(desktop.calls()).toBe(1);
  await desktop.stop(); ({ page } = await desktop.launch({ keyless: true, execution: true, workspace: true })); await tasks(page);
  await page.getByRole('button', { name: `Inspect saved confirmation ${saved.taskId}`, exact: true }).click();
  await expect(page.getByRole('region', { name: 'Retained task confirmations', exact: true })).toContainText('Verified admitted');
  await page.getByRole('button', { name: 'Acknowledge admitted confirmation', exact: true }).focus(); await page.keyboard.press('Enter');
  await expect.poll(() => journal(desktop)).toEqual([]);
  await desktop.capture('confirmed-task-keyless-matched-recovery');
  await desktop.stop(); ({ page } = await desktop.launch({ keyless: true, execution: true, workspace: true })); await tasks(page);
  await expect(page.getByRole('region', { name: 'Retained task confirmations', exact: true })).toContainText('No retained task confirmations'); expect(desktop.calls()).toBe(1);
});

test('mounted Skills confirmation saved but withheld before worker: full restart verifies absence and only explicit original retry admits once', async ({ desktop }) => {
  let { app, page } = await desktop.launch();
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const origin = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  await tasks(page, true); await review(page, 'Undelivered exact confirmation 中文 <script>inert</script>');
  await withholdOneAdmission(app, page);
  await page.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Reply unavailable');
  const saved = (await journal(desktop))[0]!; expect(saved.capabilities).toEqual([]); expect(saved.budget).toEqual({ modelRequests: 3, toolCalls: 0, durationMs: 123457 });
  expect(await app.evaluate(() => (globalThis as any).__confirmationSeam.dropped)).toBe(1);
  expect((await page.evaluate(id => window.wivyn.proactive.tasks({ conversationId: id }), origin)).items).toEqual([]); expect(desktop.calls()).toBe(0);
  await app.evaluate(() => (globalThis as unknown as { __confirmationSeam: { restore(): void } }).__confirmationSeam.restore());
  await desktop.stop(); ({ app, page } = await desktop.launch({ keyless: true })); await tasks(page, true);
  await page.getByRole('button', { name: `Inspect saved confirmation ${saved.taskId}`, exact: true }).click();
  await expect(page.getByRole('region', { name: 'Retained task confirmations', exact: true })).toContainText('Verified absent');
  expect(desktop.calls()).toBe(0); expect(await journal(desktop)).toEqual([saved]);
  for (const size of [{ width: 760, height: 560 }, { width: 900, height: 700 }]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size.width, size.height), size);
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
      await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
      const exact = page.getByRole('region', { name: 'Exact saved task confirmation', exact: true }); await expect(exact).toContainText(saved.content);
      expect(await exact.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
    }
  }
  const retry = page.getByRole('button', { name: 'Retry original confirmation', exact: true });
  await retry.focus(); await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Acknowledge admitted confirmation', exact: true })).toBeFocused();
  await page.keyboard.press('Shift+Tab'); await expect(retry).toBeFocused();
  await retry.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true });
  expect(desktop.calls()).toBe(0); expect(await journal(desktop)).toEqual([saved]);
  // Reopen configured: keyless inspection above did not admit or restore grants.
  await desktop.stop(); ({ page } = await desktop.launch()); await tasks(page, true);
  await page.getByRole('button', { name: `Inspect saved confirmation ${saved.taskId}`, exact: true }).click();
  await expect(page.getByRole('button', { name: 'Retry original confirmation', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Retry original confirmation', exact: true }).focus(); await page.keyboard.press('Space');
  await expect(page.getByRole('region', { name: 'Retained task confirmations', exact: true })).toContainText('Verified admitted');
  await expect(page.getByRole('button', { name: 'Retry original confirmation', exact: true })).toBeFocused();
  await expect.poll(() => page.evaluate(v => window.wivyn.proactive.task({ conversationId: v.conversationId, taskId: v.taskId }).then(d => d.task.status), saved)).toBe('completed');
  const detail = await page.evaluate(v => window.wivyn.proactive.task({ conversationId: v.conversationId, taskId: v.taskId }), saved);
  expect(detail.task.requestId).toBe(saved.requestId); expect(detail.task.content).toBe(saved.content); expect(detail.execution!.limit).toEqual(saved.budget);
  expect((await page.evaluate(id => window.wivyn.proactive.tasks({ conversationId: id }), origin)).items.map(t => t.taskId)).toEqual([saved.taskId]); expect(desktop.calls()).toBe(1);
  await page.getByRole('button', { name: 'Acknowledge admitted confirmation', exact: true }).click(); await expect.poll(() => journal(desktop)).toEqual([]);
  await expect(page.getByRole('button', { name: 'Refresh retained confirmations', exact: true })).toBeFocused();
  await desktop.capture('original-undelivered-task-explicit-retry');
});

test('independent A/B confirmations and ordinary chat survive A unknown forward; exact absent release never cross-clears', async ({ desktop }) => {
  let { app, page } = await desktop.launch();
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const a = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  await tasks(page); await review(page, 'Independent retained A'); await withholdOneAdmission(app, page, 2);
  await page.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
  await expect.poll(async () => (await journal(desktop)).length).toBe(1);
  // Main is still waiting for A's reply; another ordinary chat must remain usable.
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Routines & inbox', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.wivyn.listConversations().then(v => v.selectedConversationId))).not.toBe(a);
  const b = (await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId!;
  expect(b).not.toBe(a);
  expect((await page.evaluate(id => window.wivyn.getConversation(id), b)).snapshot.conversationId).toBe(b);
  await page.getByLabel('Message', { exact: true }).fill('Ordinary B stays independent'); await page.getByRole('button', { name: 'Send', exact: true }).click();
  // No-argument getConversation is the legacy root read, independent of selection.
  await expect.poll(() => page.evaluate(id => window.wivyn.getConversation(id).then(v => v.snapshot.requests[0]?.outcome.status), b)).toBe('answered');
  const ordinaryB = (await page.evaluate(id => window.wivyn.getConversation(id), b)).snapshot;
  expect(ordinaryB.conversationId).toBe(b); expect(ordinaryB.requests).toHaveLength(1);
  expect(ordinaryB.requests[0]!.message).toBe('Ordinary B stays independent');
  expect((await page.evaluate(id => window.wivyn.getConversation(id), a)).snapshot.requests).toEqual([]);
  await tasks(page); await review(page, 'Independent retained B'); await page.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Reply unavailable');
  const saved = await journal(desktop); expect(saved.map(e => e.conversationId)).toEqual([a, b]); expect(desktop.calls()).toBe(1);
  expect(await app.evaluate(() => (globalThis as unknown as { __confirmationSeam: { dropped: number } }).__confirmationSeam.dropped)).toBe(2);
  await app.evaluate(() => (globalThis as unknown as { __confirmationSeam: { restore(): void } }).__confirmationSeam.restore());
  await desktop.stop(); ({ page } = await desktop.launch({ keyless: true })); await tasks(page);
  for (const original of saved) {
    await page.getByRole('button', { name: `Inspect saved confirmation ${original.taskId}`, exact: true }).click();
    await expect(page.getByRole('region', { name: 'Retained task confirmations', exact: true })).toContainText('Verified absent');
    await expect(page.getByRole('region', { name: 'Exact saved task confirmation', exact: true })).toContainText(original.content);
    expect((await page.evaluate(id => window.wivyn.proactive.tasks({ conversationId: id }), original.conversationId)).items).toEqual([]);
  }
  await page.getByRole('button', { name: `Inspect saved confirmation ${saved[0]!.taskId}`, exact: true }).click();
  await page.getByRole('button', { name: 'Cancel retained confirmation', exact: true }).click();
  await expect.poll(() => journal(desktop)).toEqual([saved[1]!]);
  expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(b);
  const restoredB = (await page.evaluate(id => window.wivyn.getConversation(id), b)).snapshot;
  expect(restoredB.conversationId).toBe(b); expect(restoredB.requests).toEqual(ordinaryB.requests);
  expect(restoredB.requests[0]!.message).toBe('Ordinary B stays independent');
  expect((await page.evaluate(id => window.wivyn.getConversation(id), a)).snapshot.requests).toEqual([]); expect(desktop.calls()).toBe(1);
  await desktop.capture('independent-retained-task-confirmations');
});

test('separate linked confirmation withheld before delivery survives full restart and current-policy refusal without replacing its configured review', async ({ desktop }) => {
  let { app, page } = await desktop.launch({ execution: true, workspace: true });
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const origin = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  await tasks(page); await review(page, 'Original saved instructions for separate configured continuation');
  await page.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
  await expect.poll(() => page.evaluate(id => window.wivyn.proactive.tasks({ conversationId: id }).then(p => p.items[0]?.status), origin)).toBe('completed');
  const original = (await page.evaluate(id => window.wivyn.proactive.tasks({ conversationId: id }), origin)).items[0]!;
  await page.getByRole('button', { name: 'Review a new task attempt', exact: true }).click();
  await page.getByLabel('Model requests', { exact: true }).fill('2');
  await page.getByLabel('Tool executions', { exact: true }).fill('0');
  await page.getByLabel('Duration (milliseconds)', { exact: true }).fill('234567');
  const config = page.getByRole('form', { name: 'Configure task', exact: true });
  await expect(config.getByRole('checkbox')).toHaveCount(2);
  await config.getByRole('checkbox', { name: /Read workspace/ }).uncheck();
  await page.getByRole('button', { name: 'Review task', exact: true }).click();
  await withholdOneAdmission(app, page);
  await page.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Reply unavailable');
  const saved = (await journal(desktop))[0]!;
  expect(saved.retryOf).toBe(original.taskId); expect(saved.requestId).not.toBe(original.requestId); expect(saved.taskId).not.toBe(original.taskId);
  expect(saved.capabilities.map(c => c.label)).toEqual(['Web research']); expect(saved.budget).toEqual({ modelRequests: 2, toolCalls: 0, durationMs: 234567 });
  const baseline = desktop.calls(); expect(baseline).toBe(1);
  await app.evaluate(() => (globalThis as unknown as { __confirmationSeam: { restore(): void } }).__confirmationSeam.restore());
  await page.evaluate(() => window.wivyn.execution.revokeWeb());
  await desktop.stop(); ({ page } = await desktop.launch({ execution: true, workspace: true })); await tasks(page, true);
  await page.getByRole('button', { name: `Inspect saved confirmation ${saved.taskId}`, exact: true }).click();
  const recovery = page.getByRole('region', { name: 'Retained task confirmations', exact: true });
  await expect(recovery).toContainText('Verified absent'); expect(desktop.calls()).toBe(baseline);
  await expect(page.getByRole('region', { name: 'Exact saved task confirmation' })).toContainText('234567 milliseconds');
  expect(await journal(desktop)).toEqual([saved]);
  await page.getByRole('button', { name: 'Retry original confirmation', exact: true }).click();
  await expect(recovery).toContainText('refused');
  expect(await journal(desktop)).toEqual([saved]); expect(desktop.calls()).toBe(baseline);
  expect((await page.evaluate(id => window.wivyn.proactive.tasks({ conversationId: id }), origin)).items.map(t => t.taskId)).toEqual([original.taskId]);
  // Only an explicit owner restoration followed by a fresh read permits this exact retry.
  await page.evaluate(() => window.wivyn.execution.setWeb(true));
  await page.getByRole('button', { name: 'Reconcile saved confirmation', exact: true }).click();
  await expect(recovery).toContainText('Verified absent');
  await page.getByRole('button', { name: 'Retry original confirmation', exact: true }).click();
  await expect(recovery).toContainText('Verified admitted');
  await expect.poll(() => page.evaluate(v => window.wivyn.proactive.task({ taskId: v.taskId, conversationId: v.conversationId }).then(d => d.task.status), saved)).toBe('completed');
  const continued = await page.evaluate(v => window.wivyn.proactive.task({ taskId: v.taskId, conversationId: v.conversationId }), saved);
  expect(continued.retryOf).toBe(original.taskId); expect(continued.task.requestId).toBe(saved.requestId); expect(continued.task.content).toBe(saved.content); expect(continued.execution!.limit).toEqual(saved.budget);
  expect(desktop.calls()).toBe(baseline + 1); expect(await journal(desktop)).toEqual([saved]);
  await page.getByRole('button', { name: 'Acknowledge admitted confirmation', exact: true }).click(); await expect.poll(() => journal(desktop)).toEqual([]);
  await desktop.capture('linked-configured-undelivered-restart-policy');
});
