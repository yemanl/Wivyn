import { test, expect } from './fixtures.js';
import type { ElectronApplication, Page } from '@playwright/test';
const labels = ['Model requests', 'Tool calls', 'Duration in milliseconds'] as const;
const editor = (page: Page) => page.getByRole('form', { name: 'Modify routine', exact: true });
const center = (page: Page) => page.getByRole('region', { name: 'Routines', exact: true });
const review = (page: Page) => editor(page).getByRole('button', { name: 'Review modified plan', exact: true });
async function open(page: Page) {
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Routines', exact: true }).click();
}
async function observe(app: ElectronApplication) {
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
    const counts = { proposals: 0, confirmations: 0 };
    for (const [channel, key] of [['routine_propose', 'proposals'], ['routine_confirm', 'confirmations']] as const) {
      const name = `wivyn:${channel}`, original = handlers.get(name); if (!original) throw new Error(`Missing ${name}`);
      ipcMain.removeHandler(name); ipcMain.handle(name, (event, ...args: unknown[]) => { counts[key]++; return original(event, ...args); });
    }
    (globalThis as unknown as { allowanceCounts: typeof counts }).allowanceCounts = counts;
  });
}
const counts = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { allowanceCounts: { proposals: number; confirmations: number } }).allowanceCounts);

for (const pending of [false, true]) test(`${pending ? 'pending revision' : 'confirmed modification'} preserves exact allowance text, rejects invalid review and recovers native chosen limits after full restart`, async ({ desktop }) => {
  desktop.mode('execution'); let { app, page } = await desktop.launch({ execution: true });
  const source = await page.evaluate(async pending => {
    await window.wivyn.automaticMemory.setEnabled(false);
    const conversationId = (await window.wivyn.getConversation()).snapshot.conversationId;
    const p = await window.wivyn.proactive.propose({ conversationId, routineId: crypto.randomUUID(), proposalId: crypto.randomUUID(), expectedRevision: 0, title: 'Exact routine allowance', content: 'Search Web', capabilities: await window.wivyn.proactive.capabilities(), budget: { modelRequests: 8, toolCalls: 16, durationMs: 600000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-01-01T00:00:00.000Z' } });
    if (pending) return { proposal: p, routine: null };
    const active = await window.wivyn.proactive.confirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: 0 });
    return { proposal: p, routine: await window.wivyn.proactive.pause({ routineId: active.routineId, expectedRevision: active.revision, requestId: crypto.randomUUID() }) };
  }, pending);
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Ordinary draft remains mine');
  const calls = desktop.calls(); const proposalsBefore = await page.evaluate(() => window.wivyn.proactive.pendingProposals({ limit: 32 }));
  await observe(app); await open(page);
  const edit = () => pending ? page.getByRole('button', { name: 'Revise proposed plan: Exact routine allowance', exact: true }) : center(page).getByRole('button', { name: 'Modify plan', exact: true });
  await edit().click(); await expect(review(page)).toHaveAttribute('aria-disabled', 'false');
  const invalid = [
    ['0', '33', '', ' ', '1.5', '1.0000000000000001', '32.000000000000001', 'NaN', '0x10'],
    ['-1', '129', '', ' ', '0.5', '-1e-999', '128.00000000000001', 'Infinity', '0b10'],
    ['999', '3600001', '', ' ', '1000.5', '1000.00000000000001', '3600000.0000000001', '1e3', '0o2000'],
  ];
  for (const [index, label] of labels.entries()) {
    const input = editor(page).getByLabel(label, { exact: true }); const id = await input.getAttribute('id'); expect(id).toBeTruthy();
    await expect(input).toHaveAttribute('type', 'text');
    for (const text of invalid[index]!) {
      await input.fill(text); await expect(input).toHaveValue(text); await expect(input).toHaveAttribute('aria-invalid', 'true');
      const help = await input.getAttribute('aria-describedby'); expect(help).toBeTruthy();
      await expect(editor(page).locator(`[id="${help}"]`)).toHaveAttribute('role', 'alert');
      await expect(editor(page).locator(`[id="${help}"]`)).toContainText('Use decimal digits only.');
      await review(page).click({ force: true }); await review(page).focus(); await page.keyboard.press('Enter');
      await editor(page).evaluate(form => (form as HTMLFormElement).requestSubmit());
      await expect(input).toHaveValue(text); await expect(editor(page)).toBeVisible();
    }
    for (const text of (index === 0 ? ['1', '32', '8'] : index === 1 ? ['0', '128', '16'] : ['1000', '3600000', '1001', '600000'])) {
      await input.fill(text); await expect(input).toHaveAttribute('aria-invalid', 'false'); await expect(input).toHaveAttribute('id', id!);
    }
  }
  expect(await counts(app)).toEqual({ proposals: 0, confirmations: 0 });
  expect(await page.evaluate(() => window.wivyn.proactive.pendingProposals({ limit: 32 }))).toEqual(proposalsBefore);
  const chosen = { modelRequests: pending ? 3 : 2, toolCalls: pending ? 0 : 1, durationMs: 123457 };
  for (const [index, label] of labels.entries()) await editor(page).getByLabel(label, { exact: true }).fill(String(chosen[(['modelRequests', 'toolCalls', 'durationMs'] as const)[index]!]));
  // Same editor refresh and supported panel remount retain raw invalid strings.
  await editor(page).getByLabel(labels[1], { exact: true }).fill('');
  await page.getByRole('button', { name: 'Refresh routine capabilities', exact: true }).click(); await expect(editor(page).getByLabel(labels[1], { exact: true })).toHaveValue('');
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click(); await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('Ordinary draft remains mine');
  await open(page); await expect(editor(page).getByLabel(labels[1], { exact: true })).toHaveValue('');
  await editor(page).getByLabel(labels[1], { exact: true }).fill(String(chosen.toolCalls));
  for (const size of [[760, 560], [900, 700]] as const) for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ BrowserWindow, nativeTheme }, { size, theme }) => { BrowserWindow.getAllWindows()[0]!.setSize(size[0], size[1]); nativeTheme.themeSource = theme; }, { size: [...size] as [number, number], theme });
    await page.emulateMedia({ colorScheme: null, forcedColors: 'active', reducedMotion: 'reduce' });
    const input = editor(page).getByLabel(labels[2], { exact: true }); await input.fill('1000.00000000000001');
    await input.scrollIntoViewIfNeeded(); await input.focus(); await expect(input).toBeFocused(); await expect(input).toBeInViewport();
    expect(await input.evaluate(el => getComputedStyle(el).outlineWidth)).toBe('2px');
    await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.type(String(chosen.durationMs)); await expect(input).toHaveAttribute('aria-invalid', 'false');
    await review(page).dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true });
    expect(await counts(app)).toEqual({ proposals: 0, confirmations: 0 }); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  // Cancel creates nothing and replacement initializes from the captured source.
  const cancel = page.getByRole('button', { name: 'Cancel modifications', exact: true }); await cancel.focus(); await page.keyboard.press('Space'); await expect(editor(page)).toHaveCount(0);
  await edit().click(); await expect(editor(page).getByLabel(labels[2], { exact: true })).toHaveValue('600000');
  for (const [index, label] of labels.entries()) await editor(page).getByLabel(label, { exact: true }).fill(String(chosen[(['modelRequests', 'toolCalls', 'durationMs'] as const)[index]!]));
  await expect(review(page)).toHaveAttribute('aria-disabled', 'false'); await review(page).focus(); await page.keyboard.press('Enter');
  const confirm = center(page).getByRole('button', { name: 'Confirm this exact plan', exact: true }); await expect(confirm).toBeEnabled(); await expect(confirm).toBeFocused(); await expect(confirm).toBeInViewport();
  const preview = await page.evaluate(async routineId => { const p = (await window.wivyn.proactive.pendingProposals({ limit: 32 })).items.find(p => p.routineId === routineId)!; return (await window.wivyn.proactive.proposal({ proposalId: p.proposalId })).proposal; }, source.proposal.routineId);
  expect(preview).toMatchObject({ routineId: source.proposal.routineId, conversationId: source.proposal.conversationId, expectedRevision: source.routine?.revision ?? 0, budget: chosen });
  expect(preview.proposalId).not.toBe(source.proposal.proposalId); expect(await counts(app)).toEqual({ proposals: 1, confirmations: 0 });
  if (source.routine) expect(await page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }), source.proposal.routineId)).toEqual(source.routine);
  else await expect(page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }), source.proposal.routineId)).rejects.toThrow('not_found');
  expect((await page.evaluate(conversationId => window.wivyn.proactive.tasks({ conversationId }), source.proposal.conversationId)).items).toEqual([]); expect(desktop.calls()).toBe(calls);
  await page.keyboard.press('Space');
  await expect.poll(() => page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }), source.proposal.routineId)).toMatchObject({ budget: chosen, status: 'active' });
  const routine = await page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }), source.proposal.routineId);
  await center(page).locator(`[data-routine-id="${routine.routineId}"]`).getByRole('button', { name: 'Run now', exact: true }).click();
  await expect.poll(() => page.evaluate(async routineId => (await window.wivyn.proactive.occurrences({ routineId, limit: 32 })).items.find(o => o.taskId)?.taskId ?? null, routine.routineId)).not.toBeNull();
  const occurrence = await page.evaluate(async routineId => (await window.wivyn.proactive.occurrences({ routineId, limit: 32 })).items.find(o => o.taskId)!, routine.routineId);
  const binding = { conversationId: routine.conversationId, taskId: occurrence.taskId! };
  await expect.poll(() => page.evaluate(b => window.wivyn.proactive.task(b).then(t => t.task.status), binding)).toBe(pending ? 'needs_attention' : 'completed');
  const task = await page.evaluate(b => window.wivyn.proactive.task(b), binding);
  expect(task.execution).toMatchObject({ limit: chosen, modelRequests: pending ? 1 : 2, toolCalls: chosen.toolCalls }); expect(desktop.calls() - calls).toBe(pending ? 1 : 2);
  const result = task.resultId ? await page.evaluate(resultId => window.wivyn.proactive.result({ resultId }), task.resultId) : null;
  if (result) { expect(result).toMatchObject({ taskId: binding.taskId, routineId: routine.routineId, occurrenceId: occurrence.occurrenceId }); expect(result.answer).toContain('SYNTHETIC_WEB_FACT_73'); }
  const sends = desktop.calls(); await desktop.stop(); ({ app, page } = await desktop.launch({ keyless: true, execution: true }));
  expect(await page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }), routine.routineId)).toEqual(routine);
  expect(await page.evaluate(b => window.wivyn.proactive.task(b), binding)).toEqual(task);
  if (result) expect(await page.evaluate(resultId => window.wivyn.proactive.result({ resultId }), result.resultId)).toEqual(result);
  expect(desktop.calls()).toBe(sends); await desktop.capture(`routine-exact-allowance-${pending ? 'pending-zero-tools' : 'confirmed-result'}-restart`);
});
