import { captureDesign } from './design-capture.js';
import { test, expect } from './fixtures.js';
import type { Page } from '@playwright/test';

async function open(page: Page, skills: boolean) {
  await page.getByRole('button', { name: skills ? 'Skills & actions' : 'Routines & inbox', exact: true }).click();
  if (!skills) await page.getByRole('button', { name: 'Tasks', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Review task', exact: true })).toBeVisible();
}
async function limits(page: Page, requests = '3', tools = '1', duration = '123457') {
  await page.getByLabel('Model requests', { exact: true }).fill(requests);
  await page.getByLabel('Tool executions', { exact: true }).fill(tools);
  await page.getByLabel('Duration (milliseconds)', { exact: true }).fill(duration);
}
async function completed(page: Page, origin: string, count: number) {
  await expect.poll(() => page.evaluate(id => window.wivyn.proactive.tasks({ conversationId: id }).then(p => p.items.filter(t => t.status === 'completed').length), origin)).toBe(count);
  return page.evaluate(id => window.wivyn.proactive.tasks({ conversationId: id }), origin);
}

for (const skills of [true, false]) test(`manual configuration from ${skills ? 'Skills & actions' : 'Routines Tasks'} admits only the chosen native ceiling and persists exact allowance`, async ({ desktop }) => {
  desktop.mode('execution');
  let { app, page } = await desktop.launch({ execution: true, workspace: true });
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const origin = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  await open(page, skills);
  const form = page.getByRole('form', { name: 'Configure task', exact: true });
  await expect(form.getByRole('checkbox')).toHaveCount(2);
  const workspace = form.getByRole('checkbox', { name: /Read workspace/ });
  await workspace.focus(); await page.keyboard.press('Space'); await expect(workspace).not.toBeChecked();
  await limits(page); await page.getByLabel('Task instructions', { exact: true }).fill('Search Web');
  const before = desktop.calls();
  await captureDesign(desktop, app, page, skills ? 'task-configuration-skills' : 'task-configuration-proactive', page.getByLabel('Model requests', { exact: true }));
  await page.getByRole('button', { name: 'Review task', exact: true }).focus(); await page.keyboard.press('Enter');
  const review = page.getByRole('region', { name: 'Confirm task allowance', exact: true });
  await expect(review).toContainText(origin); await expect(review).toContainText('3 model requests; 1 tool executions; 123457 milliseconds');
  await expect(review.getByRole('list', { name: 'Ordered reviewed capabilities' })).toContainText('Web research');
  await expect(review.getByRole('list', { name: 'Ordered reviewed capabilities' })).not.toContainText('Read workspace');
  expect(desktop.calls()).toBe(before); expect(await page.evaluate(() => window.wivyn.proactive.confirmations!.summaries())).toEqual([]);
  await expect(page.getByRole('button', { name: 'Confirm and create task', exact: true })).toBeFocused();
  await captureDesign(desktop, app, page, skills ? 'task-frozen-review-skills' : 'task-frozen-review-proactive', review.getByRole('button', { name: 'Confirm and create task', exact: true }));
  await page.keyboard.press('Space');
  const task = (await completed(page, origin, 1)).items[0]!;
  expect(task.execution).toMatchObject({ limit: { modelRequests: 3, toolCalls: 1, durationMs: 123457 }, modelRequests: 2, toolCalls: 1 });
  const result = await page.evaluate(id => window.wivyn.proactive.result({ resultId: id }), task.resultId!);
  const answer = JSON.parse(result.answer); expect(JSON.stringify(answer.results[0])).toContain('SYNTHETIC_WEB_FACT_73');
  expect(answer.offered).toContain('web_search'); expect(answer.offered).not.toContain('read_text_file'); expect(answer.offered).not.toContain('propose_text_action');
  expect(desktop.calls() - before).toBe(2);
  await desktop.stop(); ({ page } = await desktop.launch({ keyless: true, execution: true, workspace: true }));
  const restored = await page.evaluate(binding => window.wivyn.proactive.task(binding), { taskId: task.taskId, conversationId: origin });
  expect(restored.execution).toEqual(task.execution); expect(desktop.calls() - before).toBe(2);
  await open(page, skills); await desktop.capture(`chosen-task-ceiling-${skills ? 'skills' : 'tasks'}`);
});

test('empty selected authority reaches a genuine native task, while selected Web with zero tools refuses the implementation', async ({ desktop }) => {
  desktop.mode('execution');
  let { page } = await desktop.launch({ execution: true, workspace: true });
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const origin = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  await open(page, false);
  const form = page.getByRole('form', { name: 'Configure task', exact: true });
  await expect(form.getByRole('checkbox')).toHaveCount(2);
  for (const choice of await form.getByRole('checkbox').all()) await choice.uncheck();
  await limits(page, '3', '0'); await page.getByLabel('Task instructions', { exact: true }).fill('Inspect offered tools without requesting any');
  await page.getByRole('button', { name: 'Review task', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Confirm task allowance' })).toContainText('Tools: None');
  await page.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
  const first = (await completed(page, origin, 1)).items[0]!;
  const result = await page.evaluate(id => window.wivyn.proactive.result({ resultId: id }), first.resultId!);
  expect(JSON.parse(result.answer).offered).toEqual([]); expect(first.execution!.toolCalls).toBe(0);
  const baseline = desktop.calls();
  await expect(form.getByRole('checkbox', { name: /Web research/ })).toBeVisible();
  for (const choice of await form.getByRole('checkbox').all()) await choice.uncheck();
  await form.getByRole('checkbox', { name: /Web research/ }).check();
  await limits(page, '3', '0'); await page.getByLabel('Task instructions', { exact: true }).fill('Search Web');
  await page.getByRole('button', { name: 'Review task', exact: true }).click(); await page.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
  await expect.poll(() => page.evaluate(id => window.wivyn.proactive.tasks({ conversationId: id }).then(p => p.items.some(t => t.status === 'needs_attention')), origin)).toBe(true);
  const denied = (await page.evaluate(id => window.wivyn.proactive.tasks({ conversationId: id }), origin)).items.find(t => t.status === 'needs_attention')!;
  expect(denied.execution!.toolCalls).toBe(0); expect(denied.execution!.modelRequests).toBe(1); expect(desktop.calls() - baseline).toBe(1);
  await desktop.stop(); ({ page } = await desktop.launch({ keyless: true, execution: true, workspace: true }));
  expect((await page.evaluate(binding => window.wivyn.proactive.task(binding), { taskId: first.taskId, conversationId: origin })).execution).toEqual(first.execution);
  expect((await page.evaluate(binding => window.wivyn.proactive.task(binding), { taskId: denied.taskId, conversationId: origin })).execution).toEqual(denied.execution);
});

test('configuration validation, cancel/edit, keyboard and compact media never admit before explicit confirmation', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ execution: true, workspace: true });
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const origin = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  await open(page, true);
  await page.getByLabel('Task instructions', { exact: true }).fill('Exact <script>inert</script> 中文 configuration');
  const requests = page.getByLabel('Model requests', { exact: true });
  const tools = page.getByLabel('Tool executions', { exact: true });
  const duration = page.getByLabel('Duration (milliseconds)', { exact: true });
  const review = page.getByRole('button', { name: 'Review task', exact: true });
  await requests.focus(); await page.keyboard.press('Tab'); await expect(tools).toBeFocused();
  await page.keyboard.press('Tab'); await expect(duration).toBeFocused();
  for (const [field, min, max, precisionCases] of [
    [requests, 1, 32, ['0.99999999999999999', '1.0000000000000001', '32.000000000000001']],
    [tools, 0, 128, ['-0.00000000000000001', '0.00000000000000001', '128.00000000000001', '1e-9999', '-1e-9999', `0.${'0'.repeat(330)}1`]],
    [duration, 1000, 3600000, ['999.99999999999999', '1000.00000000000001', '3600000.0000000001']],
  ] as const) {
    for (const invalid of ['', 'Infinity', '1.5', String(min - 1), String(max + 1), ...precisionCases]) {
      await field.fill(invalid); await review.click(); await expect(field).toBeFocused(); await expect(field).toHaveValue(invalid);
      await expect(field).toHaveAttribute('aria-invalid', 'true'); await expect(page.getByRole('region', { name: 'Confirm task allowance' })).toHaveCount(0);
      await field.press('Enter'); await expect(page.getByRole('region', { name: 'Confirm task allowance' })).toHaveCount(0);
    }
    await field.fill(String(min)); await expect(field).toHaveAttribute('aria-invalid', 'false');
    await field.fill(String(max)); await expect(field).toHaveAttribute('aria-invalid', 'false');
  }
  await limits(page, '2', '0', '123457');
  const choices = page.getByRole('form', { name: 'Configure task' }).getByRole('checkbox');
  await choices.nth(0).uncheck();
  await duration.focus(); await duration.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true });
  await expect(page.getByRole('region', { name: 'Confirm task allowance' })).toHaveCount(0);
  for (const size of [{ width: 760, height: 560 }, { width: 900, height: 700 }]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size.width, size.height), size);
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
      await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
      await review.focus(); await page.keyboard.press('Enter');
      const frozen = page.getByRole('region', { name: 'Confirm task allowance' });
      await expect(frozen).toContainText('123457 milliseconds'); expect(await frozen.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
      await page.getByRole('button', { name: 'Edit configuration', exact: true }).focus(); await page.keyboard.press('Space');
      await expect(duration).toHaveValue('123457'); await expect(choices.nth(0)).not.toBeChecked();
    }
  }
  await review.click(); await page.getByRole('button', { name: 'Cancel review', exact: true }).focus(); await page.keyboard.press('Enter');
  await expect(review).toBeFocused();
  await expect(page.getByLabel('Task instructions', { exact: true })).toHaveValue('Exact <script>inert</script> 中文 configuration');
  expect((await page.evaluate(id => window.wivyn.proactive.tasks({ conversationId: id }), origin)).items).toEqual([]);
  expect(await page.evaluate(() => window.wivyn.proactive.confirmations!.summaries())).toEqual([]); expect(desktop.calls()).toBe(0);
  await desktop.capture('manual-configuration-validation-keyboard');
  await captureDesign(desktop, app, page, 'task-configuration-forced-reduced', review);
});

test('current capability refresh keeps explicit none and leaves a later grant unchecked', async ({ desktop }) => {
  const { page } = await desktop.launch({ execution: true, workspace: true });
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await page.evaluate(() => window.wivyn.execution.revokeWeb());
  await open(page, false);
  const form = page.getByRole('form', { name: 'Configure task', exact: true });
  await expect(form.getByRole('checkbox')).toHaveCount(1); await form.getByRole('checkbox').uncheck();
  await page.evaluate(() => window.wivyn.execution.setWeb(true));
  await page.getByRole('button', { name: 'Refresh task capabilities', exact: true }).click();
  await expect(form.getByRole('checkbox')).toHaveCount(2);
  await expect(form.getByRole('checkbox', { name: /Web research/ })).not.toBeChecked();
  await expect(form.getByRole('checkbox', { name: /Read workspace/ })).not.toBeChecked();
  await page.getByLabel('Task instructions', { exact: true }).fill('Empty remains empty after later grant');
  await page.getByRole('button', { name: 'Review task', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Confirm task allowance' })).toContainText('Tools: None');
  await page.getByRole('button', { name: 'Cancel review', exact: true }).click();
  expect(await page.evaluate(() => window.wivyn.proactive.confirmations!.summaries())).toEqual([]); expect(desktop.calls()).toBe(0);
});
