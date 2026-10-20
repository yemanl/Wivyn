import { test, expect } from './fixtures.js';
import type { Page } from '@playwright/test';
import type { InboxItem } from '@wivyn/contracts';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { seedExpiredRoutine } from './routine-expiry-setup.js';
const center = (p: Page) => p.getByRole('region', { name: 'Routines', exact: true });
const editor = (p: Page) => p.getByRole('form', { name: 'Modify routine', exact: true });
async function savedItem(p: Page, proposalId: string) {
  await expect.poll(() => p.evaluate(async proposalId => (await window.wivyn.proactive.inbox({ hidden: false, limit: 32 })).items.some(i => i.target.kind === 'routine_proposal' && i.target.proposalId === proposalId), proposalId)).toBe(true);
  return p.evaluate(async proposalId => (await window.wivyn.proactive.inbox({ hidden: false, limit: 32 })).items.find(i => i.target.kind === 'routine_proposal' && i.target.proposalId === proposalId)!, proposalId);
}
async function openSaved(p: Page, item: InboxItem) {
  await p.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  const inbox = p.getByRole('region', { name: 'Inbox', exact: true });
  await inbox.getByRole('list', { name: 'Saved updates' }).getByRole('button', { name: 'Preview proposed routine', exact: true }).click();
  await expect(inbox.locator('[data-inbox-detail]')).toHaveAttribute('data-inbox-detail', item.itemId);
  await inbox.getByRole('button', { name: 'Open preview proposed routine', exact: true }).focus();
  await p.keyboard.press('Enter'); await expect(center(p)).toBeVisible();
  await expect(center(p).getByRole('button', { name: 'Prepare a fresh review', exact: true })).toBeEnabled();
}

test('saved expired first proposal survives full quit, explicit fresh review and separate confirmation/run recover exact native result keyless', async ({ desktop }) => {
  let { page } = await desktop.launch();
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const a = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  const b = (await page.evaluate(() => window.wivyn.createConversation(crypto.randomUUID()))).conversationId;
  await desktop.stop(); const { preview: original } = await seedExpiredRoutine(desktop.directory, b);
  ({ page } = await desktop.launch()); const item = await savedItem(page, original.proposalId);
  await desktop.stop(); ({ page } = await desktop.launch());
  expect((await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId).toBe(a);
  const draft = page.getByRole('textbox', { name: 'Message', exact: true }); await draft.fill('Keep A draft');
  const before = desktop.calls(); await openSaved(page, item);
  for (const value of [original.proposalId, original.routineId, b, original.content, original.expiresAt, 'Tools: None', '2 model requests', '0 tool calls', '120 seconds']) await expect(center(page)).toContainText(value);
  const oldConfirm = center(page).getByRole('button', { name: 'Confirm this exact plan', exact: true }); await expect(oldConfirm).toBeDisabled();
  expect(await page.evaluate(proposalId => window.wivyn.proactive.proposal({ proposalId }), original.proposalId)).toEqual({ state: 'expired', proposal: original });
  const prepare = center(page).getByRole('button', { name: 'Prepare a fresh review', exact: true }); await prepare.focus(); await page.keyboard.press('Space');
  const instructions = editor(page).getByLabel('Instructions', { exact: true }); await expect(instructions).toBeFocused(); await expect(instructions).toBeInViewport(); await expect(instructions).toHaveValue(original.content);
  await expect(editor(page).getByLabel('UTC instant (YYYY-MM-DDTHH:mm:ss.sssZ)', { exact: true })).toHaveValue(original.schedule.kind === 'once' ? original.schedule.at : '');
  await instructions.fill('Explicit recovered native work'); await editor(page).getByLabel('UTC instant (YYYY-MM-DDTHH:mm:ss.sssZ)', { exact: true }).fill('2099-01-01T00:00:00.000Z');
  expect((await page.evaluate(() => window.wivyn.proactive.pendingProposals({ limit: 32 }))).items).toEqual([]); expect(desktop.calls()).toBe(before);
  await expect(oldConfirm).toBeDisabled();
  const review = editor(page).getByRole('button', { name: 'Review modified plan', exact: true }); await expect(review).toHaveAttribute('aria-disabled', 'false'); await review.focus(); await page.keyboard.press('Enter');
  const confirm = center(page).getByRole('button', { name: 'Confirm this exact plan', exact: true }); await expect(confirm).toBeEnabled(); await expect(confirm).toBeFocused(); await expect(confirm).toBeInViewport();
  const replacement = await page.evaluate(async routineId => { const p = (await window.wivyn.proactive.pendingProposals({ limit: 32 })).items.find(p => p.routineId === routineId)!; return (await window.wivyn.proactive.proposal({ proposalId: p.proposalId })).proposal; }, original.routineId);
  expect(replacement).toMatchObject({ routineId: original.routineId, conversationId: b, expectedRevision: 0, content: 'Explicit recovered native work', capabilities: [], budget: original.budget });
  expect(replacement.proposalId).not.toBe(original.proposalId); expect(replacement.digest).not.toBe(original.digest); expect(Date.parse(replacement.expiresAt)).toBeGreaterThan(Date.parse(original.expiresAt));
  await expect(page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }), original.routineId)).rejects.toThrow('not_found'); expect(desktop.calls()).toBe(before);
  await page.keyboard.press('Space');
  await expect.poll(() => page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }), original.routineId)).toMatchObject({ revision: 1, status: 'active' });
  const routine = await page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }), original.routineId);
  expect((await page.evaluate(conversationId => window.wivyn.proactive.tasks({ conversationId }), b)).items).toEqual([]);
  const row = center(page).locator(`[data-routine-id="${original.routineId}"]`); await expect(row.getByRole('button', { name: 'Run now', exact: true })).toBeEnabled();
  await row.getByRole('button', { name: 'Run now', exact: true }).click();
  await expect.poll(() => page.evaluate(async routineId => (await window.wivyn.proactive.occurrences({ routineId, limit: 32 })).items.find(o => o.taskId)?.taskId ?? null, routine.routineId)).not.toBeNull();
  const occurrence = await page.evaluate(async routineId => (await window.wivyn.proactive.occurrences({ routineId, limit: 32 })).items.find(o => o.taskId)!, routine.routineId);
  const binding = { taskId: occurrence.taskId!, conversationId: b };
  await expect.poll(() => page.evaluate(binding => window.wivyn.proactive.task(binding).then(t => t.task.status), binding)).toBe('completed');
  const task = await page.evaluate(binding => window.wivyn.proactive.task(binding), binding);
  const result = await page.evaluate(resultId => window.wivyn.proactive.result({ resultId }), task.resultId!);
  expect(result).toMatchObject({ routineId: routine.routineId, occurrenceId: occurrence.occurrenceId, taskId: binding.taskId }); expect(task.execution).toMatchObject({ modelRequests: 1, toolCalls: 0, limit: original.budget });
  expect(await page.evaluate(itemId => window.wivyn.proactive.inboxItem({ itemId }), item.itemId)).toEqual(item);
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click(); await expect(draft).toHaveValue('Keep A draft');
  expect((await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId).toBe(a);
  const calls = desktop.calls(); await desktop.stop(); ({ page } = await desktop.launch({ keyless: true }));
  expect(await page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }), routine.routineId)).toEqual(routine);
  expect(await page.evaluate(binding => window.wivyn.proactive.task(binding), binding)).toEqual(task);
  expect(await page.evaluate(resultId => window.wivyn.proactive.result({ resultId }), result.resultId)).toEqual(result);
  expect((await page.evaluate(proposalId => window.wivyn.proactive.proposal({ proposalId }), original.proposalId)).proposal).toEqual(original);
  await expect(page.evaluate(original => window.wivyn.proactive.confirm({ proposalId: original.proposalId, expectedRevision: 0, digest: original.digest }), original)).rejects.toThrow('proposal_expired');
  expect(await page.evaluate(itemId => window.wivyn.proactive.inboxItem({ itemId }), item.itemId)).toEqual(item); expect(desktop.calls()).toBe(calls);
  await desktop.capture('expired-routine-native-result-keyless');
});

test('expired review edit/cancel is read-only in compact keyboard/media; concurrent confirmed routine refuses preparation', async ({ desktop }) => {
  let { page, app } = await desktop.launch(); await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const conversationId = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  await desktop.stop(); const { preview: original } = await seedExpiredRoutine(desktop.directory, conversationId);
  ({ page, app } = await desktop.launch({ fault: 'before-admission' }));
  const ordinary = page.getByRole('textbox', { name: 'Message', exact: true });
  await ordinary.fill('Retained ordinary input during expired review'); await page.getByRole('button', { name: 'Send', exact: true }).click();
  const journalPath = join(desktop.directory, 'desktop-pending.json');
  await expect.poll(() => readFile(journalPath, 'utf8')).toContain('Retained ordinary input during expired review');
  const journal = await readFile(journalPath, 'utf8');
  const retained = await page.evaluate(() => window.wivyn.getConversation()); expect(retained.pending).not.toBeNull(); expect(retained.snapshot.requests).toEqual([]);
  const item = await savedItem(page, original.proposalId); await openSaved(page, item); const before = desktop.calls();
  for (const size of [[760, 560], [900, 700]] as const) for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ BrowserWindow, nativeTheme }, { size, theme }) => { BrowserWindow.getAllWindows()[0]!.setSize(size[0], size[1]); nativeTheme.themeSource = theme; }, { size: [...size] as [number, number], theme });
    await page.emulateMedia({ colorScheme: null, forcedColors: 'active', reducedMotion: 'reduce' });
    const prepare = center(page).getByRole('button', { name: 'Prepare a fresh review', exact: true }); await prepare.focus();
    await prepare.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true }); await expect(editor(page)).toHaveCount(0);
    await page.keyboard.press('Enter'); await expect(editor(page).getByLabel('Instructions', { exact: true })).toBeFocused(); await expect(editor(page).getByLabel('Instructions', { exact: true })).toBeInViewport();
    await editor(page).getByLabel('Instructions', { exact: true }).fill('Unsubmitted corrections');
    const cancel = page.getByRole('button', { name: 'Cancel modifications', exact: true }); await cancel.focus(); await page.keyboard.press('Space'); await expect(editor(page)).toHaveCount(0);
    const refresh = center(page).getByRole('button', { name: 'Refresh routines', exact: true }); await expect(refresh).toBeFocused(); await expect(refresh).toBeInViewport();
    expect(await refresh.evaluate(el => getComputedStyle(el).outlineWidth)).toBe('2px'); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect((await page.evaluate(proposalId => window.wivyn.proactive.proposal({ proposalId }), original.proposalId)).proposal).toEqual(original);
    expect((await page.evaluate(() => window.wivyn.proactive.pendingProposals({ limit: 32 }))).items).toEqual([]);
    expect(await readFile(journalPath, 'utf8')).toBe(journal); expect((await page.evaluate(() => window.wivyn.getConversation())).pending).toEqual(retained.pending);
  }
  await page.evaluate(async original => { const { digest: _digest, expiresAt: _expiry, ...input } = original; const p = await window.wivyn.proactive.propose({ ...input, proposalId: crypto.randomUUID(), schedule: { kind: 'once', zone: 'UTC', at: '2099-01-01T00:00:00.000Z' } }); await window.wivyn.proactive.confirm({ proposalId: p.proposalId, expectedRevision: 0, digest: p.digest }); }, original);
  await center(page).getByRole('button', { name: 'Prepare a fresh review', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not prepare this expired first-time plan' })).toBeVisible(); await expect(editor(page)).toHaveCount(0); await expect(center(page)).toContainText(original.content);
  expect(await page.evaluate(itemId => window.wivyn.proactive.inboxItem({ itemId }), item.itemId)).toEqual(item); expect(desktop.calls()).toBe(before);
  expect(await readFile(journalPath, 'utf8')).toBe(journal);
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click(); await expect(ordinary).toHaveValue('Retained ordinary input during expired review');
  expect((await page.evaluate(() => window.wivyn.getConversation())).pending).toEqual(retained.pending);
  await desktop.capture('expired-routine-cancel-concurrent-refusal');
});
