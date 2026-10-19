import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.js';

const REPORT = 'Saved synthetic report\n' + ('Reader filler line\n'.repeat(20) + 'Needle 中文😀\n').repeat(3);
const inbox = (page: Page) => page.getByRole('region', { name: 'Inbox', exact: true });
const unread = (page: Page) => inbox(page).getByRole('checkbox', { name: 'Show only unread updates', exact: true });
const hidden = (page: Page) => inbox(page).getByRole('checkbox', { name: 'Show hidden updates', exact: true });
const rows = (page: Page) => inbox(page).getByRole('list', { name: 'Saved updates', exact: true }).getByRole('listitem');
const details = (page: Page) => inbox(page).getByRole('region', { name: 'Update details', exact: true });
const answer = (page: Page) => page.getByRole('region', { name: 'Scrollable committed answer', exact: true });
const query = (page: Page) => page.getByRole('textbox', { name: 'Find saved result text', exact: true });
const editor = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
async function open(page: Page) {
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await expect(inbox(page).getByRole('button', { name: 'Refresh inbox', exact: true })).toHaveAttribute('aria-disabled', 'false');
}
async function settled(page: Page) {
  await expect(inbox(page).getByRole('button', { name: 'Refresh inbox', exact: true })).toHaveAttribute('aria-disabled', 'false');
  await expect(inbox(page).getByText('Loading Inbox page…', { exact: true })).toHaveCount(0);
}
async function refresh(page: Page) { await inbox(page).getByRole('button', { name: 'Refresh inbox', exact: true }).click(); await settled(page); }
async function completed(page: Page, count = 1) {
  for (let i = 0; i < count; i++) {
    const task = await page.evaluate(async index => (async (input: Parameters<typeof window.wivyn.proactive.admit>[0]) => {
      const result = await window.wivyn.proactive.admit(input);
      const custody = window.wivyn.proactive.confirmations!;
      const proof = await custody.reconcile(input);
      if (proof.disposition !== 'matched') throw new Error('Admission proof unavailable');
      await custody.acknowledge(proof); return result;
    })({
      taskId: crypto.randomUUID(), requestId: crypto.randomUUID(), conversationId: (await window.wivyn.getConversation()).snapshot.conversationId,
      content: `Unread filter synthetic task ${index}`, capabilities: [], retryOf: null, budget: { modelRequests: 2, toolCalls: 0, durationMs: 60000 },
    }), i);
    const binding = { taskId: task.taskId, conversationId: task.conversationId };
    await expect.poll(() => page.evaluate(binding => window.wivyn.proactive.task(binding).then(value => value.task.status), binding)).toBe('completed');
  }
  await expect.poll(() => saved(page).then(items => items.length)).toBe(count);
  return saved(page);
}
async function saved(page: Page, hidden = false) {
  return page.evaluate(async hidden => {
    const items: import('@wivyn/contracts').InboxItem[] = []; let cursor: string | undefined;
    do {
      const page: import('@wivyn/contracts').PublicPage<import('@wivyn/contracts').InboxItem> = await window.wivyn.proactive.inbox({ hidden, limit: 32, ...(cursor ? { cursor } : {}) });
      items.push(...page.items); cursor = page.next ?? undefined;
    } while (cursor);
    return items;
  }, hidden);
}
async function find(page: Page) {
  await details(page).getByRole('button', { name: 'Find in result', exact: true }).click();
  await query(page).fill('needle'); await query(page).press('Shift+Enter');
  await expect(page.getByRole('search', { name: 'Find in result', exact: true }).getByRole('status')).toHaveText('3 of 3');
}

test('Unread Inbox scans past 32 real read deliveries only on explicit Next, preserving catalog order and exact saved IDs', async ({ desktop }) => {
  test.setTimeout(150_000); desktop.answer(REPORT);
  const { page } = await desktop.launch(); await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const items = await completed(page, 34);
  await page.evaluate(async items => { for (const item of items.slice(0, 32)) await window.wivyn.proactive.decideInbox({ itemId: item.itemId, read: true, hidden: false }); }, items);
  const calls = desktop.calls(); await open(page); await expect(unread(page)).not.toBeChecked(); await expect(rows(page)).toHaveCount(16);
  await unread(page).focus(); await page.keyboard.press('Space'); await settled(page); await expect(unread(page)).toBeFocused(); await expect(unread(page)).toBeChecked();
  await expect(rows(page)).toHaveCount(0); await expect(inbox(page)).toContainText('No matching updates on this page. Continue to the next page.');
  const next = inbox(page).getByRole('button', { name: 'Next page', exact: true }); await expect(next).toBeEnabled(); await next.click(); await settled(page);
  await expect(rows(page)).toHaveCount(2);
  const projected = await page.evaluate(() => window.wivyn.proactive.inboxFiltered({ unreadOnly: true, limit: 32 }));
  expect(projected.items).toEqual([]); expect(projected.next).not.toBeNull();
  const later = await page.evaluate(cursor => window.wivyn.proactive.inboxFiltered({ unreadOnly: true, limit: 32, cursor }), projected.next!);
  expect(later.items.map(item => item.itemId)).toEqual(items.slice(32).map(item => item.itemId)); expect(later.next).toBeNull();
  await rows(page).nth(0).getByRole('button', { name: 'Task result', exact: true }).click(); await expect(answer(page)).toHaveText(REPORT);
  expect(await page.evaluate(itemId => window.wivyn.proactive.inboxItem({ itemId }), items[32]!.itemId)).toEqual(items[32]);
  const result = await page.evaluate(item => { if (item.target.kind !== 'result') throw new Error(); return window.wivyn.proactive.result({ resultId: item.target.resultId }); }, items[32]!);
  expect(result.taskId).toBe(items[32]!.taskId); expect(result.answer).toBe(REPORT); expect(desktop.calls()).toBe(calls);
  // Additive boundary rejects malformed arguments without changing saved state.
  expect(await page.evaluate(async () => {
    const call = window.wivyn.proactive.inboxFiltered;
    const inputs: unknown[][] = [[], [{ unreadOnly: 'true' }], [{ extra: true }], [{ limit: 33 }], [{}, {}]];
    return Promise.all(inputs.map(async args => { try { await Reflect.apply(call, undefined, args); return false; } catch { return true; } }));
  })).toEqual([true, true, true, true, true]);
  expect(desktop.calls()).toBe(calls); await desktop.capture('inbox-unread-empty-prefix-next');
});

test('Unread Inbox explicit decisions remove rows while exact detail, result Find, focus and reading survive all filter combinations', async ({ desktop }) => {
  desktop.answer(REPORT); const { page } = await desktop.launch(); await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const items = await completed(page, 2); await open(page); await unread(page).check(); await settled(page);
  await rows(page).first().getByRole('button', { name: 'Task result', exact: true }).click(); await expect(answer(page)).toHaveText(REPORT); await find(page);
  const before = await answer(page).evaluate(element => element.scrollTop), calls = desktop.calls();
  const mark = details(page).getByRole('button', { name: 'Mark read', exact: true }); await mark.focus(); await page.keyboard.press('Enter'); await settled(page);
  await expect(rows(page)).toHaveCount(1); await expect(details(page)).toContainText('outside the current filter');
  await expect(details(page).getByRole('button', { name: 'Mark unread', exact: true })).toBeFocused(); await expect(query(page)).toHaveValue('needle');
  expect(await answer(page).evaluate(element => element.scrollTop)).toBe(before); await expect(answer(page)).toHaveText(REPORT);
  const selected = await page.evaluate(itemId => window.wivyn.proactive.inboxItem({ itemId }), items[0]!.itemId); expect(selected.read).toBe(true);
  await refresh(page); await unread(page).uncheck(); await settled(page); await expect(rows(page)).toHaveCount(2);
  await hidden(page).check(); await settled(page); await expect(rows(page)).toHaveCount(0);
  await unread(page).check(); await settled(page); await expect(rows(page)).toHaveCount(0); await expect(query(page)).toHaveValue('needle');
  await details(page).getByRole('button', { name: 'Hide update', exact: true }).click(); await settled(page); await expect(rows(page)).toHaveCount(0);
  await details(page).getByRole('button', { name: 'Mark unread', exact: true }).click(); await settled(page); await expect(rows(page)).toHaveCount(1);
  await expect(details(page).getByText('The selected update is outside the current filter. Its saved details remain open.', { exact: true })).toHaveCount(0);
  await details(page).getByRole('button', { name: 'Restore update', exact: true }).click(); await settled(page); await expect(rows(page)).toHaveCount(0);
  await hidden(page).uncheck(); await settled(page); await expect(rows(page)).toHaveCount(2); await expect(query(page)).toHaveValue('needle');
  await refresh(page);
  expect(await page.evaluate(itemId => window.wivyn.proactive.inboxItem({ itemId }), items[0]!.itemId)).toMatchObject({ itemId: items[0]!.itemId, read: false, hidden: false });
  expect(desktop.calls()).toBe(calls); await desktop.capture('inbox-unread-retained-result-find');
});

test('Unread Inbox complete Electron and Engine restart preserves decisions and IDs with an unchecked ephemeral filter', async ({ desktop }) => {
  desktop.answer(REPORT); let { page } = await desktop.launch(); await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const items = await completed(page, 3);
  await page.evaluate(async items => {
    await window.wivyn.proactive.decideInbox({ itemId: items[0]!.itemId, read: true, hidden: false });
    await window.wivyn.proactive.decideInbox({ itemId: items[1]!.itemId, read: false, hidden: true });
  }, items);
  await open(page); await unread(page).check(); await settled(page); await expect(rows(page)).toHaveCount(1); const calls = desktop.calls();
  await desktop.stop(); ({ page } = await desktop.launch({ keyless: true })); await open(page); await expect(unread(page)).not.toBeChecked(); await expect(rows(page)).toHaveCount(2);
  await unread(page).check(); await settled(page); await expect(rows(page)).toHaveCount(1);
  expect((await page.evaluate(() => window.wivyn.proactive.inboxFiltered({ unreadOnly: true }))).items.map(item => item.itemId)).toEqual([items[2]!.itemId]);
  await hidden(page).check(); await settled(page); await expect(rows(page)).toHaveCount(1);
  expect((await page.evaluate(() => window.wivyn.proactive.inboxFiltered({ hidden: true, unreadOnly: true }))).items.map(item => item.itemId)).toEqual([items[1]!.itemId]);
  expect((await saved(page)).map(item => [item.itemId, item.read, item.hidden])).toEqual([[items[0]!.itemId, true, false], [items[2]!.itemId, false, false]]);
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Inbox', exact: true }).click(); await expect(unread(page)).toBeChecked();
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click(); await open(page); await expect(unread(page)).not.toBeChecked(); await expect(hidden(page)).not.toBeChecked();
  expect(desktop.calls()).toBe(calls); await desktop.capture('inbox-unread-keyless-full-restart');
});

test('Unread Inbox keyboard, compact themes/media and graceful disconnect retain confirmed content and local result Find', async ({ desktop }) => {
  desktop.answer(REPORT); const { app, page } = await desktop.launch(); await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await completed(page, 1); await open(page); await rows(page).first().getByRole('button', { name: 'Task result', exact: true }).click(); await expect(answer(page)).toHaveText(REPORT);
  for (const width of [900, 760]) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setSize(width, width === 900 ? 700 : 560), width);
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme); await page.emulateMedia({ colorScheme: null });
      await unread(page).focus(); await page.keyboard.press('Space'); await settled(page); await expect(unread(page)).toBeFocused();
      await expect(unread(page)).toBeInViewport(); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await desktop.capture(`inbox-unread-${theme}-${width}`);
    }
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' }); await unread(page).focus();
    expect(await unread(page).evaluate(element => ({ width: getComputedStyle(element).outlineWidth, style: getComputedStyle(element).outlineStyle }))).toEqual({ width: '2px', style: 'solid' });
    await page.keyboard.press('Tab'); await expect(rows(page).first().getByRole('button')).toBeFocused(); await page.keyboard.press('Enter'); await expect(answer(page)).toHaveText(REPORT);
    await find(page); await query(page).dispatchEvent('keydown', { key: 'Escape', keyCode: 229 }); await expect(query(page)).toHaveValue('needle');
    await query(page).press('Escape'); await expect(details(page).getByRole('button', { name: 'Find in result', exact: true })).toBeFocused();
    await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' });
  }
  await unread(page).check(); await settled(page); await find(page); const calls = desktop.calls();
  await query(page).evaluate(el => { el.dataset.disconnectProbe = 'original-query'; });
  await answer(page).evaluate(el => { el.scrollTop = 120; el.dispatchEvent(new Event('scroll')); });
  const reading = await answer(page).evaluate(el => el.scrollTop); expect(reading).toBeGreaterThan(0); await query(page).focus();
  const owner = Number(await readFile(join(desktop.directory, 'engine.lock/owner'), 'utf8')); process.kill(owner, 'SIGTERM');
  await expect(page.getByText('Engine connection unavailable. Loaded results remain readable and searchable. Reopen Wivyn to reconnect.', { exact: true })).toBeVisible();
  await expect(query(page)).toBeFocused(); await expect(query(page)).toHaveValue('needle'); await expect(query(page)).toHaveAttribute('data-disconnect-probe', 'original-query');
  expect(await answer(page).evaluate(el => el.scrollTop)).toBe(reading);
  await expect(rows(page)).toHaveCount(1); await expect(answer(page)).toHaveText(REPORT); await expect(unread(page)).toBeDisabled(); await expect(hidden(page)).toBeDisabled();
  await expect(inbox(page).getByRole('button', { name: 'Refresh inbox', exact: true })).toBeDisabled(); await expect(details(page).getByRole('button', { name: 'Mark read', exact: true })).toBeDisabled();
  await query(page).fill('中文'); await expect(page.getByRole('search', { name: 'Find in result', exact: true }).getByRole('status')).toHaveText('1 of 3'); expect(desktop.calls()).toBe(calls);
  await desktop.capture('inbox-unread-disconnected');
});

test('Unread Inbox filtering preserves ordinary draft, transcript Find/reader, title filter, pins and selected chat', async ({ desktop }) => {
  desktop.answer(REPORT); const { page } = await desktop.launch(); await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await editor(page).fill('Ordinary saved input'); await editor(page).press('Enter'); await expect(page.getByRole('list', { name: 'Conversation history' })).toContainText(REPORT);
  await editor(page).fill('Unsent ordinary draft'); await page.getByRole('button', { name: 'Pin conversation', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Unpin conversation', exact: true })).toHaveAttribute('aria-disabled', 'false');
  await page.getByRole('textbox', { name: 'Filter conversations', exact: true }).fill('Conversation');
  await page.getByRole('button', { name: 'Find in conversation', exact: true }).click(); await page.getByRole('textbox', { name: 'Find saved text', exact: true }).fill('Needle');
  const reader = await page.getByRole('region', { name: 'Scrollable conversation', exact: true }).evaluate(element => element.scrollTop);
  const before = await page.evaluate(async () => { const { progress, ...saved } = (await window.wivyn.getConversation()).snapshot; return saved; });
  await completed(page);
  const baselineCalls = desktop.calls(); desktop.mode('partial');
  const held = await page.evaluate(async () => (async (input: Parameters<typeof window.wivyn.proactive.admit>[0]) => {
      const result = await window.wivyn.proactive.admit(input);
      const custody = window.wivyn.proactive.confirmations!;
      const proof = await custody.reconcile(input);
      if (proof.disposition !== 'matched') throw new Error('Admission proof unavailable');
      await custody.acknowledge(proof); return result;
    })({
    taskId: crypto.randomUUID(), requestId: crypto.randomUUID(), conversationId: (await window.wivyn.getConversation()).snapshot.conversationId,
    content: 'Independent work held while Inbox filters change', capabilities: [], retryOf: null, budget: { modelRequests: 2, toolCalls: 0, durationMs: 60000 },
  }));
  const binding = { taskId: held.taskId, conversationId: held.conversationId };
  await expect.poll(() => desktop.calls()).toBe(baselineCalls + 1);
  await expect.poll(() => page.evaluate(binding => window.wivyn.proactive.task(binding).then(value => value.task.status), binding)).toBe('running');
  const calls = desktop.calls(); await open(page); await unread(page).check(); await settled(page);
  await rows(page).first().getByRole('button', { name: 'Task result', exact: true }).click(); await expect(answer(page)).toHaveText(REPORT); await find(page); await refresh(page);
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
  await expect(editor(page)).toHaveValue('Unsent ordinary draft'); await expect(page.getByRole('textbox', { name: 'Find saved text', exact: true })).toHaveValue('Needle');
  await expect(page.getByRole('textbox', { name: 'Filter conversations', exact: true })).toHaveValue('Conversation');
  await expect(page.getByRole('button', { name: 'Unpin conversation', exact: true })).toHaveAttribute('aria-disabled', 'false');
  expect(await page.getByRole('region', { name: 'Scrollable conversation', exact: true }).evaluate(element => element.scrollTop)).toBe(reader);
  expect(await page.evaluate(async () => { const { progress, ...saved } = (await window.wivyn.getConversation()).snapshot; return saved; })).toEqual(before);
  expect(desktop.calls()).toBe(calls);
  expect((await page.evaluate(binding => window.wivyn.proactive.task(binding), binding)).task.status).toBe('running');
  desktop.releaseGeneration();
  await expect.poll(() => page.evaluate(binding => window.wivyn.proactive.task(binding).then(value => value.task.status), binding)).toBe('completed');
  expect(desktop.calls()).toBe(calls); await desktop.capture('inbox-unread-chat-preservation');
});

test('Unread Inbox reads preserve absent-admission journal identity and explicit same-ID recovery', async ({ desktop }) => {
  desktop.answer(REPORT); let { page } = await desktop.launch({ fault: 'before-admission' }); await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await completed(page); await editor(page).fill('Retained unread-inspection submission'); await editor(page).press('Enter');
  await expect(page.getByRole('alert')).toContainText('Admission unknown');
  const path = join(desktop.directory, 'desktop-pending.json'), bytes = await readFile(path, 'utf8');
  const original = (JSON.parse(bytes) as { submissions: { requestId: string; conversationId: string; message: string }[] }).submissions[0]!;
  await open(page); await unread(page).check(); await settled(page); await rows(page).first().getByRole('button', { name: 'Task result', exact: true }).click(); await expect(answer(page)).toHaveText(REPORT); await find(page); await refresh(page);
  expect(await readFile(path, 'utf8')).toBe(bytes); expect((await page.evaluate(() => window.wivyn.getConversation())).pending).toMatchObject(original); expect(desktop.calls()).toBe(1);
  await desktop.stop(); desktop.answer('Recovered once'); ({ page } = await desktop.launch()); await expect(editor(page)).toHaveValue(original.message);
  await page.getByRole('button', { name: 'Retry admission', exact: true }).click(); await expect(page.getByRole('list', { name: 'Conversation history' })).toContainText('Recovered once');
  const saved = await page.evaluate(() => window.wivyn.getConversation()); expect(saved.snapshot.requests).toHaveLength(1); expect(saved.snapshot.requests[0]).toMatchObject({ requestId: original.requestId, message: original.message, outcome: { status: 'answered', answer: 'Recovered once' } });
  expect(saved.snapshot.conversationId).toBe(original.conversationId); expect(desktop.calls()).toBe(2); await desktop.capture('inbox-unread-retained-admission');
});
