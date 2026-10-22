import { test, expect } from './fixtures.js';
import type { Page } from '@playwright/test';
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
async function open(page: Page, tab: 'Inbox' | 'Tasks' | 'Routines') {
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: tab, exact: true }).click();
}

test('work rows: native Inbox li styling preserves pale unread state and visible compact keyboard focus', async ({ desktop }) => {
  const { page, app } = await desktop.launch();
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const result = await page.evaluate(async () => {
    const input = { conversationId: (await window.wivyn.getConversation()).snapshot.conversationId, taskId: crypto.randomUUID(), requestId: crypto.randomUUID(), content: 'Synthetic compact row', capabilities: [], retryOf: null, budget: { modelRequests: 2, toolCalls: 0, durationMs: 60000 } };
    const task = await window.wivyn.proactive.admit(input), proof = await window.wivyn.proactive.confirmations!.reconcile(input);
    if (proof.disposition !== 'matched') throw new Error('Exact task proof unavailable');
    await window.wivyn.proactive.confirmations!.acknowledge(proof); return task;
  });
  await expect.poll(() => page.evaluate(async () => (await window.wivyn.proactive.inbox({ hidden: false, limit: 32 })).items.length)).toBe(1);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(760, 560));
  await open(page, 'Inbox');
  const rows = region(page, 'Inbox').getByRole('list', { name: 'Saved updates', exact: true }).locator(':scope > li');
  await expect(rows).toHaveCount(1); await expect(rows).toHaveAttribute('data-slot', 'item');
  const dot = rows.locator('.work-row-unread'); await expect(dot).toHaveCount(1); await expect(dot).toHaveAttribute('aria-hidden', 'true');
  expect(await dot.evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgb(207, 195, 238)');
  expect(await rows.evaluate(el => ({ background: getComputedStyle(el).backgroundColor, shadow: getComputedStyle(el).boxShadow, clamped: getComputedStyle(el.querySelector('[data-slot="item-description"]')!).webkitLineClamp }))).toEqual({ background: 'rgb(22, 17, 29)', shadow: 'none', clamped: 'none' });
  const select = rows.getByRole('button', { name: 'Task result', exact: true }); await select.focus(); await page.keyboard.press('Enter');
  const completed = await page.evaluate(binding => window.wivyn.proactive.task(binding), { conversationId: result.conversationId, taskId: result.taskId });
  await expect(page.locator('.result-answer')).toHaveAttribute('data-result-id', completed.resultId!);
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await select.focus(); await expect(select).toBeInViewport();
  expect(await select.evaluate(el => getComputedStyle(el).outlineWidth)).toBe('2px');
  expect(await dot.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  await desktop.capture('work-rows-native-compact-focus');
});
