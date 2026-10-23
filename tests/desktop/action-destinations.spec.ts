import { captureDesign } from './design-capture.js';
import { test, expect } from './fixtures.js';
import type { Page, ElectronApplication } from '@playwright/test';
import { readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { seedApprovedAction } from '../../apps/engine/src/fixtures/capability-recovery.js';

// Test-local observation only: keep the existing private handlers and all sender,
// payload and authority checks. No production bridge or shared fixture changes.
async function observeActionRequests(app: ElectronApplication) {
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
    const counts = { decide: 0, resume: 0 };
    for (const [channel, key] of [['wivyn:action_decide', 'decide'], ['wivyn:action_resume', 'resume']] as const) {
      const original = handlers.get(channel); if (!original) throw new Error('Action handler unavailable');
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (event, ...args: unknown[]) => { counts[key]++; return original(event, ...args); });
    }
    (globalThis as unknown as { __actionDestinationCounts: typeof counts }).__actionDestinationCounts = counts;
  });
}
async function actionRequestCounts(app: ElectronApplication) {
  return app.evaluate(() => (globalThis as unknown as { __actionDestinationCounts: { decide: number; resume: number } }).__actionDestinationCounts);
}

async function proposals(page: Page) {
  return page.evaluate(async () => {
    await window.wivyn.automaticMemory.setEnabled(false);
    const a = (await window.wivyn.listConversations()).selectedConversationId!;
    const requested = crypto.randomUUID();
    const created = await window.wivyn.createConversation(requested);
    if (created.conversationId !== requested) throw new Error('Created conversation identity mismatch');
    const b = created.conversationId;
    const bindings = [];
    for (const path of ['named-first.txt', 'named-second.txt', 'unrelated-third.txt']) {
      const input = { taskId: crypto.randomUUID(), requestId: crypto.randomUUID(), conversationId: b,
        content: JSON.stringify({ name: 'propose_text_action', arguments: { operation: 'create_text', path, content: `Exact preview ${path}\n<untrusted>中文🙂` } }),
        capabilities: await window.wivyn.proactive.capabilities(), budget: { modelRequests: 4, toolCalls: 1, durationMs: 60000 }, retryOf: null };
      await window.wivyn.proactive.admit(input);
      const custody = window.wivyn.proactive.confirmations!;
      const proof = await custody.reconcile(input); if (proof.disposition !== 'matched') throw new Error('No admission proof');
      await custody.acknowledge(proof);
      bindings.push({ conversationId: b, taskId: input.taskId });
    }
    return { a, b, bindings };
  });
}
async function settled(page: Page, ids: Awaited<ReturnType<typeof proposals>>) {
  for (const binding of ids.bindings) await expect.poll(() => page.evaluate(b => window.wivyn.proactive.task(b).then(d => d.task.status), binding)).toBe('completed');
  await expect.poll(() => page.evaluate(async id => { const items = (await window.wivyn.proactive.inbox({ hidden: false, limit: 32 })).items.filter(i => i.conversationId === id); return [items.filter(i => i.target.kind === 'action_approval').length, items.filter(i => i.target.kind === 'result').length]; }, ids.b)).toEqual([3, 3]);
  return page.evaluate(async id => { const rows = await window.wivyn.capabilities.actions(id); return ['named-first.txt', 'named-second.txt', 'unrelated-third.txt'].map(path => rows.find(r => r.proposal.path === path)!); }, ids.b);
}
async function openInbox(page: Page, proposalId: string) {
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  const items = await page.evaluate(() => window.wivyn.proactive.inbox({ hidden: false, limit: 32 }));
  const actions = items.items.filter(i => i.target.kind === 'action_approval');
  const index = actions.findIndex(i => i.target.kind === 'action_approval' && i.target.proposalId === proposalId);
  expect(index).toBeGreaterThanOrEqual(0);
  await page.getByRole('list', { name: 'Saved updates' }).getByRole('button', { name: 'Review file action', exact: true }).nth(index).click();
  const launch = page.getByRole('button', { name: 'Open review file action', exact: true });
  await launch.focus(); await page.keyboard.press('Enter');
  return page.getByRole('region', { name: 'Exact file action destination', exact: true });
}

test('saved Inbox exact B destination preserves A; explicit deny/publication, lost ACK, full keyless restart and media', async ({ desktop }) => {
  desktop.mode('answer'); desktop.answer('A saved needle\n' + 'Synthetic ordinary reading line.\n'.repeat(100));
  let { app, page } = await desktop.launch({ workspace: true, fault: 'action-lost-ack' });
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await page.getByLabel('Message', { exact: true }).fill('Ordinary A saved question'); await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Conversation history' })).toContainText('A saved needle');
  await page.getByRole('button', { name: 'Pin conversation', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Unpin conversation', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Find in conversation', exact: true }).click();
  await page.getByRole('textbox', { name: 'Find saved text', exact: true }).fill('needle');
  await page.getByRole('region', { name: 'Scrollable conversation', exact: true }).evaluate(el => { el.scrollTop = 120; el.dispatchEvent(new Event('scroll')); });
  const top = await page.getByRole('region', { name: 'Scrollable conversation', exact: true }).evaluate(el => el.scrollTop); expect(top).toBeGreaterThan(0);
  await page.getByLabel('Filter conversations', { exact: true }).fill('Conversation');
  desktop.mode('capabilities');
  const ids = await proposals(page); const rows = await settled(page, ids);
  await page.getByLabel('Message', { exact: true }).fill('Ordinary A retained draft');
  const flags = await page.evaluate(() => window.wivyn.proactive.inbox({ hidden: false, limit: 32 }));
  const calls = desktop.calls();
  let destination = await openInbox(page, rows[0]!.proposal.proposalId);
  await captureDesign(desktop, app, page, 'exact-action-destination', destination.getByRole('button', { name: 'Refresh exact file action', exact: true }));
  await expect(destination.getByRole('heading', { name: 'Exact file action', exact: true })).toBeFocused();
  const review = destination.getByRole('region', { name: 'Review file action', exact: true });
  await expect(review).toContainText(ids.b); await expect(review).toContainText(rows[0]!.proposal.proposalId);
  await expect(review).toContainText('Exact preview named-first.txt');
  await expect(review.getByText('Exact preview named-first.txt\n<untrusted>中文🙂', { exact: true })).toBeInViewport();
  for (const [width, height] of [[760, 560], [900, 700]] as const) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size.width, size.height), { width, height });
    await review.locator('.confirmation-source').scrollIntoViewIfNeeded();
    await expect(review.locator('.confirmation-source')).toBeInViewport({ ratio: 1 });
    await expect(review.locator('.confirmation-effects')).toBeInViewport({ ratio: 1 });
    await desktop.capture(`t10-file-review-${width}x${height}`);
    await review.getByRole('button', { name: 'Deny', exact: true }).focus(); await page.keyboard.press('Tab');
    await expect(review.getByRole('button', { name: 'Approve exact change', exact: true })).toBeFocused();
    await expect(review.getByRole('button', { name: 'Approve exact change', exact: true })).toBeInViewport({ ratio: 1 });
    await desktop.capture(`t10-file-answers-${width}x${height}`);
  }
  expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(ids.a);
  expect(await page.evaluate(() => window.wivyn.proactive.inbox({ hidden: false, limit: 32 }))).toEqual(flags);
  expect(desktop.calls()).toBe(calls);
  await review.getByRole('button', { name: 'Deny', exact: true }).click();
  await expect(review.getByRole('status')).toHaveText('denied: user_denied');
  await page.emulateMedia({ forcedColors: 'active' });
  const grayText = await page.evaluate(() => {
    const probe = document.createElement('span'); probe.style.color = 'GrayText'; document.body.append(probe);
    const color = getComputedStyle(probe).color; probe.remove(); return color;
  });
  const guardedApprove = review.getByRole('button', { name: 'Approve exact change', exact: true });
  await expect(guardedApprove).toHaveAttribute('aria-disabled', 'true');
  expect(await guardedApprove.evaluate(el => getComputedStyle(el).color)).toBe(grayText);
  await page.emulateMedia({ forcedColors: 'none' });
  await destination.getByRole('button', { name: 'Back to source', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open review file action', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
  await expect(page.getByLabel('Message', { exact: true })).toHaveValue('Ordinary A retained draft');
  await expect(page.getByRole('textbox', { name: 'Find saved text', exact: true })).toHaveValue('needle');
  await expect(page.getByLabel('Filter conversations', { exact: true })).toHaveValue('Conversation');
  await expect(page.getByRole('button', { name: 'Unpin conversation', exact: true })).toBeEnabled();
  expect(await page.getByRole('region', { name: 'Scrollable conversation', exact: true }).evaluate(el => el.scrollTop)).toBe(top);
  await expect(page.getByRole('list', { name: 'Conversation history' })).toContainText('Ordinary A saved question');
  destination = await openInbox(page, rows[1]!.proposal.proposalId);
  for (const [width, height] of [[760, 560], [900, 700]] as const) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size.width, size.height), { width, height });
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce', forcedColors: 'active' });
      await expect(destination.getByRole('button', { name: 'Back to source', exact: true })).toBeInViewport();
      const overflow = await destination.evaluate(el => el.scrollWidth > el.clientWidth + 1); expect(overflow).toBe(false);
    }
  }
  await page.emulateMedia({ forcedColors: 'none' });
  await destination.getByRole('button', { name: 'Approve exact change', exact: true }).focus(); await page.keyboard.press('Space');
  await expect(destination.getByRole('region', { name: 'Review file action' }).getByRole('status')).toHaveText('applied');
  const target = join(dirname(desktop.directory), 'workspace/named-second.txt');
  expect(await readFile(target, 'utf8')).toBe(rows[1]!.proposal.content); const inode = (await stat(target)).ino;
  for (const path of ['named-first.txt', 'unrelated-third.txt']) await expect(readFile(join(dirname(target), path))).rejects.toThrow();
  expect((await page.evaluate(id => window.wivyn.capabilities.actions(id), ids.b)).find(r => r.proposal.proposalId === rows[2]!.proposal.proposalId)!.status).toBe('proposed');
  expect(desktop.calls()).toBe(calls); await desktop.capture('exact-inbox-b-publication-a-selected');
  await desktop.stop(); ({ page } = await desktop.launch({ workspace: true, keyless: true }));
  destination = await openInbox(page, rows[1]!.proposal.proposalId);
  await expect(destination.getByRole('region', { name: 'Review file action' }).getByRole('status')).toHaveText('applied');
  const fresh = await page.evaluate(id => window.wivyn.capabilities.actions(id), ids.b);
  expect(fresh.find(r => r.proposal.proposalId === rows[1]!.proposal.proposalId)!.proposal).toEqual(rows[1]!.proposal); expect((await stat(target)).ino).toBe(inode);
  expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(ids.a);
  expect(await page.evaluate(() => window.wivyn.proactive.inbox({ hidden: false, limit: 32 }))).toEqual(flags);
  expect(desktop.calls()).toBe(calls);
});

for (const entry of ['Routines & inbox', 'Skills & actions']) test(`committed native result references in ${entry} open only the clicked proposal and return to the same result`, async ({ desktop }) => {
  desktop.mode('capabilities'); let { app, page } = await desktop.launch({ workspace: true });
  const ids = await proposals(page); const rows = await settled(page, ids);
  await page.getByLabel('Message', { exact: true }).fill('A draft during B result inspection');
  const openResult = async () => {
    // Reauthorize the saved result item, then carry its task binding between the
    // two existing workspaces while ordinary A remains selected.
    await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
    const items = (await page.evaluate(() => window.wivyn.proactive.inbox({ hidden: false, limit: 32 }))).items.filter(i => i.target.kind === 'result');
    const index = items.findIndex(i => i.taskId === ids.bindings[1]!.taskId); expect(index).toBeGreaterThanOrEqual(0);
    await page.getByRole('list', { name: 'Saved updates' }).getByRole('button', { name: 'Task result', exact: true }).nth(index).click();
    await page.getByRole('button', { name: 'Open task result', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Committed task result', exact: true })).toBeVisible();
    if (entry === 'Skills & actions') {
      await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
      await expect(page.getByLabel('Message', { exact: true })).toHaveValue(/A draft|^$/);
      await page.getByRole('button', { name: 'Skills & actions', exact: true }).click();
    }
    return page.getByRole('region', { name: 'Committed task result', exact: true });
  };
  let result = await openResult(); const savedText = await result.innerText(); const calls = desktop.calls();
  const launch = result.getByRole('button', { name: 'Review file action', exact: true });
  await launch.focus(); await page.keyboard.press('Enter');
  let exact = page.getByRole('region', { name: 'Exact file action destination', exact: true });
  await expect(exact.getByRole('region', { name: 'Review file action' })).toContainText(rows[1]!.proposal.proposalId);
  await expect(exact).not.toContainText(rows[0]!.proposal.proposalId);
  await expect(exact.getByRole('region', { name: 'Review file action' })).toContainText(rows[1]!.proposal.preview.after);
  await observeActionRequests(app);
  await exact.getByRole('button', { name: 'Approve exact change', exact: true }).click();
  await expect(exact.getByRole('region', { name: 'Review file action' }).getByRole('status')).toHaveText('applied');
  expect(await actionRequestCounts(app)).toEqual({ decide: 1, resume: 0 });
  const file = join(dirname(desktop.directory), 'workspace/named-second.txt');
  expect(await readFile(file, 'utf8')).toBe(rows[1]!.proposal.content); const published = await stat(file);
  const originalStates = await page.evaluate(id => window.wivyn.capabilities.actions(id), ids.b);
  expect(originalStates.find(r => r.proposal.proposalId === rows[0]!.proposal.proposalId)!.status).toBe('proposed');
  expect(originalStates.find(r => r.proposal.proposalId === rows[2]!.proposal.proposalId)!.status).toBe('proposed');
  for (const name of ['named-first.txt', 'unrelated-third.txt']) await expect(readFile(join(dirname(file), name))).rejects.toThrow();
  await page.keyboard.press('Escape'); await expect(launch).toBeFocused(); await expect(result).toHaveText(savedText, { useInnerText: true });
  expect(desktop.calls()).toBe(calls);
  expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(ids.a);
  await desktop.stop(); ({ app, page } = await desktop.launch({ workspace: true, keyless: true }));
  await observeActionRequests(app);
  result = await openResult(); await result.getByRole('button', { name: 'Review file action', exact: true }).click();
  exact = page.getByRole('region', { name: 'Exact file action destination', exact: true });
  await expect(exact.getByRole('region', { name: 'Review file action' })).toContainText(rows[1]!.proposal.preview.after);
  expect((await page.evaluate(id => window.wivyn.capabilities.actions(id), ids.b)).find(r => r.proposal.proposalId === rows[1]!.proposal.proposalId)!.proposal).toEqual(rows[1]!.proposal);
  await expect(exact.getByRole('region', { name: 'Review file action' })).toContainText(ids.b);
  await expect(exact.getByRole('region', { name: 'Review file action' })).toContainText(rows[1]!.proposal.proposalId);
  await expect(exact.getByRole('region', { name: 'Review file action' }).getByRole('status')).toHaveText('applied');
  expect(await actionRequestCounts(app)).toEqual({ decide: 0, resume: 0 });
  expect(await readFile(file, 'utf8')).toBe(rows[1]!.proposal.content);
  const reopened = await stat(file); expect(reopened.ino).toBe(published.ino); expect(reopened.mtimeMs).toBe(published.mtimeMs);
  expect(await page.evaluate(id => window.wivyn.capabilities.actions(id), ids.b)).toEqual(originalStates);
  for (const name of ['named-first.txt', 'unrelated-third.txt']) await expect(readFile(join(dirname(file), name))).rejects.toThrow();
  expect(desktop.calls()).toBe(calls);
  const owner = Number(await readFile(join(desktop.directory, 'engine.lock/owner'), 'utf8')); process.kill(owner, 'SIGTERM');
  await expect(exact.getByText('Engine disconnected. Retained preview and status are last-confirmed; decisions and resume are unavailable.', { exact: true })).toBeVisible();
  await expect(exact.getByRole('button', { name: 'Approve exact change', exact: true })).toHaveAttribute('aria-disabled', 'true');
  await expect(exact.getByRole('region', { name: 'Review file action' })).toContainText(rows[1]!.proposal.preview.after);
  await exact.getByRole('button', { name: 'Deny', exact: true }).focus(); await page.keyboard.press('Enter');
  expect(desktop.calls()).toBe(calls);
});

test('approved but unstarted exact saved Inbox destination requires separate resume after complete restart', async ({ desktop }) => {
  desktop.mode('capabilities'); let { page } = await desktop.launch({ workspace: true });
  const ids = await proposals(page); const rows = await settled(page, ids); const calls = desktop.calls();
  await desktop.stop(); await seedApprovedAction(desktop.directory);
  ({ page } = await desktop.launch({ workspace: true, keyless: true }));
  const exact = await openInbox(page, rows[1]!.proposal.proposalId);
  const review = exact.getByRole('region', { name: 'Review file action' });
  await expect(review.getByRole('status')).toHaveText('approved');
  const file = join(dirname(desktop.directory), 'workspace/named-second.txt'); await expect(readFile(file)).rejects.toThrow();
  expect(desktop.calls()).toBe(calls);
  await review.getByRole('button', { name: 'Resume approved change', exact: true }).focus(); await page.keyboard.press('Enter');
  await expect(review.getByRole('status')).toHaveText('applied');
  await expect(exact.getByRole('button', { name: 'Refresh exact file action', exact: true })).toBeFocused();
  expect(await readFile(file, 'utf8')).toBe(rows[1]!.proposal.content); const inode = (await stat(file)).ino;
  await desktop.stop(); ({ page } = await desktop.launch({ workspace: true, keyless: true }));
  const reopened = await openInbox(page, rows[1]!.proposal.proposalId);
  await expect(reopened.getByRole('region', { name: 'Review file action' }).getByRole('status')).toHaveText('applied');
  expect((await stat(file)).ino).toBe(inode); expect(desktop.calls()).toBe(calls);
});
