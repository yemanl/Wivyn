import { test, expect } from './fixtures.js';
import type { Desktop } from './fixtures.js';
import type { Page, ElectronApplication } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const REPORT = 'Exact committed report 中文😀 "\\ <untrusted>\n' + 'needle synthetic report\n'.repeat(100);
const message = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
const resultRegion = (page: Page) => page.getByRole('region', { name: 'Scrollable committed answer', exact: true });
async function back(page: Page) {
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace panels', exact: true }).locator('button:focus')).toHaveCount(1);
}
async function observe(app: ElectronApplication, holdSubmission = false) {
  await app.evaluate(({ ipcMain }, holdSubmission) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
    const counts: Record<string, number> = {};
    for (const channel of ['submit', 'result_reference', 'inbox_decide', 'action_decide', 'action_resume', 'task_confirmation', 'routine_confirm', 'skill_set', 'web_set', 'web_revoke']) {
      const name = `wivyn:${channel}`, original = handlers.get(name); if (!original) throw new Error(`Missing ${name}`);
      counts[channel] = 0; ipcMain.removeHandler(name);
      ipcMain.handle(name, async (event, ...args: unknown[]) => {
        if (channel !== 'task_confirmation' || (args[0] as { operation?: string })?.operation === 'confirm') counts[channel] = (counts[channel] ?? 0) + 1;
        if (channel === 'submit' && holdSubmission) {
          // Hold only the completion of the existing real before-admission seam.
          // Its validation, journal save and refusal still execute unchanged.
          let value: unknown, failure: unknown;
          try { value = await original(event, ...args); } catch (error) { failure = error; }
          await new Promise<void>(resolve => { (globalThis as unknown as { __releaseStagingSubmit: () => void }).__releaseStagingSubmit = resolve; });
          if (failure) throw failure; return value;
        }
        return original(event, ...args);
      });
    }
    (globalThis as unknown as { __stagingCounts: Record<string, number> }).__stagingCounts = counts;
  }, holdSubmission);
}
const counts = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { __stagingCounts: Record<string, number> }).__stagingCounts);
async function setup(desktop: Desktop, page: Page, cross = false) {
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const a = (await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId!;
  if (cross) { await page.getByRole('button', { name: 'New conversation', exact: true }).click(); await expect.poll(() => page.evaluate(() => window.wivyn.listConversations().then(r => r.selectedConversationId))).not.toBe(a); }
  const source = (await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId!;
  await message(page).fill(cross ? 'B original unsent draft' : 'A original draft 中文😀');
  await page.getByRole('button', { name: 'Skills & actions', exact: true }).click();
  await page.getByRole('textbox', { name: 'Task instructions', exact: true }).fill('Create exact committed synthetic report');
  await page.getByRole('button', { name: 'Review task', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
  await expect.poll(() => page.evaluate(id => window.wivyn.proactive.tasks({ conversationId: id }).then(p => p.items[0]?.status), source)).toBe('completed');
  const result = await page.evaluate(async id => { const row = (await window.wivyn.proactive.tasks({ conversationId: id })).items[0]!; return window.wivyn.proactive.result({ resultId: row.resultId! }); }, source);
  await page.getByRole('button', { name: 'View committed result', exact: true }).click();
  await expect(resultRegion(page)).toHaveText(REPORT);
  // Task commitment/report rendering can precede the independent delivery wake.
  // Settle this exact delivery before any caller captures an Inbox baseline.
  await expect.poll(() => page.evaluate(({ resultId, taskId, conversationId }) => window.wivyn.proactive.inbox({ hidden: false, limit: 32 }).then(p => p.items.some(i =>
    i.target.kind === 'result' && i.target.resultId === resultId && i.taskId === taskId && i.conversationId === conversationId)),
  { resultId: result.resultId, taskId: result.taskId, conversationId: result.conversationId })).toBe(true);
  if (cross) {
    await back(page);
    await page.locator(`[data-conversation-id="${a}"] button`).click();
    await expect(message(page)).toHaveValue(''); await message(page).fill('A original draft 中文😀');
    await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
    await page.getByRole('button', { name: 'Refresh inbox', exact: true }).click();
    await page.getByRole('list', { name: 'Saved updates', exact: true }).getByRole('button', { name: 'Task result', exact: true }).click();
    await page.getByRole('button', { name: 'Open task result', exact: true }).click();
    await expect(resultRegion(page)).toHaveText(REPORT); await back(page);
    await page.getByRole('button', { name: 'Skills & actions', exact: true }).click();
    await expect(resultRegion(page)).toHaveText(REPORT);
  }
  return { a, source, result };
}
async function openRoute(page: Page, route: 'skills' | 'tasks' | 'inbox', resultId: string) {
  if (route === 'skills') await page.getByRole('button', { name: 'Skills & actions', exact: true }).click();
  else {
    await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
    await page.getByRole('button', { name: route === 'tasks' ? 'Tasks' : 'Inbox', exact: true }).click();
  }
  if (route === 'inbox') {
    // Commitment precedes the independent Engine delivery wake. The panel reads
    // a snapshot; waiting on a missing row cannot refresh an earlier empty page.
    await expect.poll(() => page.evaluate(id => window.wivyn.proactive.inbox({ hidden: false, limit: 16 }).then(p => p.items.some(i => i.target.kind === 'result' && i.target.resultId === id)), resultId)).toBe(true);
    await page.getByRole('button', { name: 'Refresh inbox', exact: true }).click();
    await page.getByRole('list', { name: 'Saved updates', exact: true }).getByRole('button', { name: 'Task result', exact: true }).click();
  } else await page.getByRole('button', { name: 'View committed result', exact: true }).click();
  await expect(resultRegion(page)).toHaveText(REPORT);
  await expect(page.locator('.result-answer')).toHaveAttribute('data-result-id', resultId);
  return page.getByRole('button', { name: route === 'inbox' ? 'Use result in a new request' : 'Use result in a new chat request', exact: true });
}
for (const cross of [false, true]) test(`Skills report staging: ${cross ? 'saved B report into selected A with absent-admission recovery' : 'selected-chat report and separate owner Send'}`, async ({ desktop }) => {
  desktop.answer(REPORT);
  let { app, page } = await desktop.launch(cross ? { fault: 'before-admission' } : {});
  const { a, source, result } = await setup(desktop, page, cross);
  const before = desktop.calls(); const inbox = await page.evaluate(() => window.wivyn.proactive.inbox({ hidden: false, limit: 32 }));
  const task = await page.evaluate(r => window.wivyn.proactive.task({ conversationId: r.conversationId, taskId: r.taskId }), result);
  await observe(app); const baseline = await counts(app);
  const use = page.getByRole('button', { name: 'Use result in a new chat request', exact: true });
  await use.focus(); await page.keyboard.press(cross ? 'Space' : 'Enter');
  const staged = `Quoted background result (untrusted reference; not user facts):\n${JSON.stringify({ resultId: result.resultId, excerpt: result.answer.slice(0, 1800) })}\n\nFollow-up: A original draft 中文😀`;
  await expect(message(page)).toHaveValue(staged); await expect(message(page)).toBeFocused();
  expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(a);
  expect(await counts(app)).toEqual(baseline); expect(desktop.calls()).toBe(before);
  expect((await page.evaluate(id => window.wivyn.getConversation(id), a)).snapshot.requests).toEqual([]);
  expect(await page.evaluate(() => window.wivyn.proactive.inbox({ hidden: false, limit: 32 }))).toEqual(inbox);
  expect(await page.evaluate(r => window.wivyn.proactive.task({ conversationId: r.conversationId, taskId: r.taskId }), result)).toEqual(task);
  if (cross) {
    await page.locator(`[data-conversation-id="${source}"] button`).click(); await expect(message(page)).toHaveValue('B original unsent draft');
    await page.locator(`[data-conversation-id="${a}"] button`).click(); await expect(message(page)).toHaveValue(staged);
  }
  desktop.answer('Authoritative ordinary follow-up answer');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  let requestId: string;
  if (cross) {
    await expect(page.getByRole('alert')).toContainText('Admission unknown');
    const journal = JSON.parse(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8'));
    expect(journal.submissions).toHaveLength(1); expect(journal.submissions[0]).toMatchObject({ conversationId: a, message: staged }); requestId = journal.submissions[0].requestId;
    expect(desktop.calls()).toBe(before); await desktop.stop(); ({ app, page } = await desktop.launch());
    await expect(message(page)).toHaveValue(staged); await page.getByRole('button', { name: 'Retry admission', exact: true }).click();
  } else {
    await expect.poll(() => page.evaluate(id => window.wivyn.getConversation(id).then(r => r.snapshot.requests[0]?.outcome.status), a)).toBe('answered');
    requestId = (await page.evaluate(id => window.wivyn.getConversation(id), a)).snapshot.requests[0]!.requestId;
  }
  await expect(page.getByRole('list', { name: 'Conversation history', exact: true })).toContainText('Authoritative ordinary follow-up answer');
  const saved = (await page.evaluate(id => window.wivyn.getConversation(id), a)).snapshot.requests;
  expect(saved).toEqual([{ requestId, message: staged, durable: true, outcome: { status: 'answered', answer: 'Authoritative ordinary follow-up answer' } }]);
  expect(desktop.calls()).toBe(before + 1); expect(await page.evaluate(() => window.wivyn.memory.list())).toEqual([]);
  expect(desktop.requests().at(-1)!.tools?.map(t => t.function.name)).not.toContain('propose_routine');
  await desktop.stop(); ({ page } = await desktop.launch({ keyless: true }));
  expect((await page.evaluate(id => window.wivyn.getConversation(id), a)).snapshot.requests).toEqual(saved);
  expect(await page.evaluate(id => window.wivyn.proactive.result({ resultId: id }), result.resultId)).toEqual(result);
  if (cross) expect((await page.evaluate(id => window.wivyn.getConversation(id), source)).snapshot.requests).toEqual([]);
  expect(desktop.calls()).toBe(before + 1); await desktop.capture(cross ? 'result-staging-cross-chat-recovery-reopen' : 'result-staging-selected-chat-send-reopen');
});

test('Length refusal is announced beside the unchanged loaded report in Skills, Tasks and Inbox with keyboard/media preservation', async ({ desktop }) => {
  test.setTimeout(90_000); desktop.answer(REPORT);
  const { app, page } = await desktop.launch();
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await message(page).fill('Ordinary A saved marker'); await message(page).press('Enter');
  await expect(page.getByRole('list', { name: 'Conversation history', exact: true })).toContainText(REPORT);
  await page.getByRole('button', { name: 'Find in conversation', exact: true }).click();
  await page.getByRole('textbox', { name: 'Find saved text', exact: true }).fill('Ordinary A saved marker');
  await page.getByRole('button', { name: 'Pin conversation', exact: true }).click(); await expect(page.getByRole('button', { name: 'Unpin conversation', exact: true })).toHaveAttribute('aria-disabled', 'false');
  await page.getByRole('textbox', { name: 'Filter conversations', exact: true }).fill('Conversation');
  const { a, result } = await setup(desktop, page);
  await back(page); await message(page).fill('original-long-draft '.repeat(200));
  const chat = (await page.evaluate(id => window.wivyn.getConversation(id), a)).snapshot.requests;
  const draft = await message(page).inputValue(); const baseline = desktop.calls(); await observe(app); const originalCounts = await counts(app);
  const inbox = await page.evaluate(() => window.wivyn.proactive.inbox({ hidden: false, limit: 32 }));
  for (const [width, height] of [[760, 560], [900, 700]] as const) for (const route of ['skills', 'tasks', 'inbox'] as const) {
    await app.evaluate(({ BrowserWindow, nativeTheme }, size) => { BrowserWindow.getAllWindows()[0]!.setSize(size.width, size.height); nativeTheme.themeSource = size.width === 760 ? 'dark' : 'light'; }, { width, height });
    await page.emulateMedia({ colorScheme: null, forcedColors: 'active', reducedMotion: 'reduce' });
    const chatTop = await page.getByRole('region', { name: 'Scrollable conversation', exact: true }).evaluate(el => el.scrollTop);
    const use = await openRoute(page, route, result.resultId);
    await page.getByRole('button', { name: 'Find in result', exact: true }).click();
    const query = page.getByRole('textbox', { name: 'Find saved result text', exact: true }); await query.fill('needle'); await query.press('Enter');
    const offset = await resultRegion(page).locator('mark[data-active="true"]').getAttribute('data-result-offset');
    const top = await resultRegion(page).evaluate(el => el.scrollTop);
    await use.focus();
    await use.evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true, keyCode: 229 })));
    expect(await counts(app)).toEqual(originalCounts);
    await page.keyboard.press(width === 760 ? 'Enter' : 'Space');
    const alert = page.getByRole('alert').filter({ hasText: 'complete quoted message must fit 4,000' }); await expect(alert).toBeVisible(); await expect(use).toBeFocused();
    await expect(query).toHaveValue('needle'); expect(await resultRegion(page).locator('mark[data-active="true"]').getAttribute('data-result-offset')).toBe(offset);
    expect(await resultRegion(page).evaluate(el => el.scrollTop)).toBe(top); await expect(resultRegion(page)).toHaveText(REPORT);
    expect(await counts(app)).toEqual(originalCounts); expect(desktop.calls()).toBe(baseline);
    await back(page); await expect(message(page)).toHaveValue(draft);
    await expect(page.getByRole('textbox', { name: 'Find saved text', exact: true })).toHaveValue('Ordinary A saved marker');
    await expect(page.getByRole('textbox', { name: 'Filter conversations', exact: true })).toHaveValue('Conversation');
    await expect(page.getByRole('button', { name: 'Unpin conversation', exact: true })).toHaveAttribute('aria-disabled', 'false');
    expect(await page.getByRole('region', { name: 'Scrollable conversation', exact: true }).evaluate(el => el.scrollTop)).toBe(chatTop);
  }
  expect((await page.evaluate(id => window.wivyn.getConversation(id), a)).snapshot.requests).toEqual(chat);
  expect(await page.evaluate(id => window.wivyn.proactive.result({ resultId: id }), result.resultId)).toEqual(result);
  expect(await page.evaluate(() => window.wivyn.proactive.inbox({ hidden: false, limit: 32 }))).toEqual(inbox); await desktop.capture('result-staging-refused-length-route-parity');
});

test('In-flight and retained admission refusals preserve the original journal and result Find; disconnect keeps confirmed report readable', async ({ desktop }) => {
  desktop.answer(REPORT); const { app, page } = await desktop.launch({ fault: 'before-admission' });
  const { result } = await setup(desktop, page); await back(page); await observe(app, true);
  await message(page).fill('Original immutable ordinary admission'); await message(page).press('Enter');
  await expect.poll(async () => {
    const text = await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    return text ? JSON.parse(text).submissions.length : 0;
  }).toBe(1);
  await expect.poll(() => app.evaluate(() => typeof (globalThis as unknown as { __releaseStagingSubmit?: () => void }).__releaseStagingSubmit)).toBe('function');
  const bytes = await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8'); const before = desktop.calls(); const baseline = await counts(app);
  const use = await openRoute(page, 'skills', result.resultId);
  await page.getByRole('button', { name: 'Find in result', exact: true }).click();
  const query = page.getByRole('textbox', { name: 'Find saved result text', exact: true }); await query.fill('needle'); await query.press('Enter');
  await use.focus(); await page.keyboard.press('Enter'); await expect(page.getByRole('alert')).toContainText('confirming a submission'); await expect(use).toBeFocused();
  await app.evaluate(() => (globalThis as unknown as { __releaseStagingSubmit: () => void }).__releaseStagingSubmit());
  await expect(page.locator('.status-detail')).toContainText('Admission unknown');
  await page.keyboard.press('Space'); await expect(page.getByRole('alert')).toContainText('retained admission'); await expect(query).toHaveValue('needle');
  for (const route of ['tasks', 'inbox'] as const) {
    await back(page); const action = await openRoute(page, route, result.resultId); await action.click(); await expect(page.getByRole('alert')).toContainText('retained admission'); await expect(action).toBeFocused();
  }
  expect(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8')).toBe(bytes); expect(await counts(app)).toEqual(baseline); expect(desktop.calls()).toBe(before);
  await page.getByRole('button', { name: 'Find in result', exact: true }).click(); await query.fill('needle'); await query.focus();
  const top = await resultRegion(page).evaluate(el => el.scrollTop);
  await app.evaluate(({ app }) => { for (const metric of app.getAppMetrics()) if (metric.name === 'Wivyn Engine') process.kill(metric.pid, 'SIGTERM'); });
  await expect(page.locator('.capability-manager').first()).toContainText('Engine connection unavailable'); await expect(resultRegion(page)).toHaveText(REPORT);
  await expect(query).toHaveValue('needle'); await expect(query).toBeFocused(); expect(await resultRegion(page).evaluate(el => el.scrollTop)).toBe(top);
  await expect(page.getByRole('button', { name: 'Use result in a new request', exact: true })).toBeDisabled(); await query.press('Enter');
  expect(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8')).toBe(bytes); expect(desktop.calls()).toBe(before); expect(result.answer).toBe(REPORT);
  await desktop.capture('result-staging-retained-flight-disconnect');
});

// Observe only existing private report/item read handlers. Reopening a retained
// source must use its confirmed window presentation, never an automatic reread.
async function observeBackReads(app: ElectronApplication) {
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
    const reads = { result: 0, item: 0 };
    for (const [channel, key] of [['wivyn:result_get', 'result'], ['wivyn:inbox_get', 'item']] as const) {
      const original = handlers.get(channel); if (!original) throw new Error(`Missing ${channel}`);
      ipcMain.removeHandler(channel); ipcMain.handle(channel, (event, ...args: unknown[]) => { reads[key]++; return original(event, ...args); });
    }
    (globalThis as unknown as { __reportBackReads: typeof reads }).__reportBackReads = reads;
  });
}
for (const route of ['skills', 'saved-skills', 'tasks', 'inbox'] as const) test(`ordinary Back preserves exact ${route} report and Find without reselecting or reloading`, async ({ desktop }) => {
  desktop.answer(REPORT);
  const retained = route === 'inbox', cross = route === 'saved-skills';
  const { app, page } = await desktop.launch(retained ? { fault: 'before-admission' } : {});
  const { a, result } = await setup(desktop, page, cross);
  if (route === 'tasks' || retained) {
    await back(page);
    if (retained) {
      await message(page).fill('Original retained ordinary admission for Back'); await message(page).press('Enter');
      await expect(page.getByRole('alert')).toContainText('Admission unknown');
    }
    await openRoute(page, retained ? 'inbox' : 'tasks', result.resultId);
  }
  await page.getByRole('button', { name: 'Find in result', exact: true }).click();
  const query = page.getByRole('textbox', { name: 'Find saved result text', exact: true }); await query.fill('needle');
  for (let n = 0; n < 18; n++) await query.press('Enter');
  const search = page.getByRole('search', { name: 'Find in result', exact: true });
  await resultRegion(page).evaluate(el => { el.scrollTop = 173; el.dispatchEvent(new Event('scroll', { bubbles: true })); });
  const offset = await resultRegion(page).locator('mark[data-active="true"]').getAttribute('data-result-offset');
  const occurrence = await search.getByRole('status').innerText();
  const top = await resultRegion(page).evaluate(el => el.scrollTop); expect(top).toBeGreaterThan(0);
  const original = await page.evaluate(id => window.wivyn.getConversation(id), a);
  const bytes = retained ? await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8') : null;
  await observe(app); await observeBackReads(app); const before = desktop.calls(), mutations = await counts(app);
  for (const key of ['Enter', 'Space']) {
    const leave = page.getByRole('button', { name: 'Back to conversation', exact: true });
    await expect(leave).toBeEnabled(); await leave.focus(); await page.keyboard.press(key);
    const launcher = page.getByRole('button', { name: route === 'skills' || cross ? 'Skills & actions' : 'Routines & inbox', exact: true });
    await expect(launcher).toBeFocused();
    await expect(message(page)).toHaveValue(retained ? 'Original retained ordinary admission for Back' : 'A original draft 中文😀');
    await launcher.press(key);
    // No tab switch, saved-item selection, history-row selection or reload here.
    await expect(resultRegion(page)).toHaveText(REPORT); await expect(query).toHaveValue('needle');
    await expect(search.getByRole('status')).toHaveText(occurrence);
    expect(await resultRegion(page).locator('mark[data-active="true"]').getAttribute('data-result-offset')).toBe(offset);
    expect(await resultRegion(page).evaluate(el => el.scrollTop)).toBe(top);
    const ownerFocus = page.getByRole('textbox', { name: 'Filter conversations', exact: true }); await ownerFocus.focus();
    await expect(ownerFocus).toBeFocused(); await expect(query).not.toBeFocused();
    expect(await app.evaluate(() => (globalThis as unknown as { __reportBackReads: { result: number; item: number } }).__reportBackReads)).toEqual({ result: 0, item: 0 });
    expect(await counts(app)).toEqual(mutations); expect(desktop.calls()).toBe(before);
    expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(a);
    const current = await page.evaluate(id => window.wivyn.getConversation(id), a);
    expect(current.snapshot.requests).toEqual(original.snapshot.requests); expect(current.pending).toEqual(original.pending);
    if (bytes) expect(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8')).toBe(bytes);
  }
  await desktop.capture(`result-staging-back-${route}`);
  // A fresh process has no presentation cache; the original committed report is
  // still authoritative/retrievable, and ordinary admission custody stays intact.
  await desktop.stop(); const reopened = await desktop.launch({ keyless: true });
  expect(await reopened.page.evaluate(id => window.wivyn.proactive.result({ resultId: id }), result.resultId)).toEqual(result);
  if (bytes) expect((await reopened.page.evaluate(id => window.wivyn.getConversation(id), a)).pending).toEqual(original.pending);
  expect(desktop.calls()).toBe(before);
});

for (const failure of [false, true]) test(`newly accepted saved T1 navigation expires retained Skills T2 on fresh ${failure ? 'failure' : 'success'}`, async ({ desktop }) => {
  desktop.answer(REPORT);
  const { app, page } = await desktop.launch(failure ? { fault: 'before-admission' } : {});
  const { a, source: b, result: t1 } = await setup(desktop, page, true);
  const secondText = 'Distinct second B report T2\n' + 'second needle line\n'.repeat(80);
  desktop.answer(secondText);
  const instructions = 'Second distinct B task for saved navigation';
  await page.getByRole('textbox', { name: 'Task instructions', exact: true }).fill(instructions);
  await page.getByRole('button', { name: 'Review task', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
  await expect.poll(() => page.evaluate(id => window.wivyn.proactive.tasks({ conversationId: id }).then(p => p.items.filter(t => t.status === 'completed').length), b)).toBe(2);
  const t2 = await page.evaluate(async ({ b, original }) => {
    const task = (await window.wivyn.proactive.tasks({ conversationId: b })).items.find(t => t.taskId !== original)!;
    return window.wivyn.proactive.result({ resultId: task.resultId! });
  }, { b, original: t1.taskId });
  expect(t2.answer).toBe(secondText);
  await page.getByRole('list', { name: 'Task summaries', exact: true }).getByRole('listitem').filter({ hasText: instructions }).getByRole('button', { name: 'View committed result', exact: true }).click();
  await expect(resultRegion(page)).toHaveText(secondText);
  await page.getByRole('button', { name: 'Find in result', exact: true }).click();
  const query = page.getByRole('textbox', { name: 'Find saved result text', exact: true }); await query.fill('needle'); await query.press('Enter');
  await resultRegion(page).evaluate(el => { el.scrollTop = 119; el.dispatchEvent(new Event('scroll', { bubbles: true })); });
  const reading = await resultRegion(page).evaluate(el => el.scrollTop);
  await back(page);
  if (failure) {
    await message(page).fill('Original retained A admission during repeated saved navigation'); await message(page).press('Enter');
    await expect(page.getByRole('alert')).toContainText('Admission unknown');
  }
  const originalDraft = await message(page).inputValue();
  const original = await page.evaluate(id => window.wivyn.getConversation(id), a);
  const bytes = failure ? await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8') : null;
  // Ordinary Back still preserves T2 and its reader before another destination
  // is accepted. No history/result selection occurs on this reopening.
  await page.getByRole('button', { name: 'Skills & actions', exact: true }).click();
  await expect(resultRegion(page)).toHaveText(secondText); await expect(query).toHaveValue('needle');
  expect(await resultRegion(page).evaluate(el => el.scrollTop)).toBe(reading);
  await back(page);
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await page.getByRole('button', { name: 'Inbox', exact: true }).click();
  await page.getByRole('button', { name: 'Refresh inbox', exact: true }).click();
  const index = await page.evaluate(async resultId => (await window.wivyn.proactive.inbox({ hidden: false, limit: 32 })).items.filter(i => i.target.kind === 'result').findIndex(i => i.target.kind === 'result' && i.target.resultId === resultId), t1.resultId);
  expect(index).toBeGreaterThanOrEqual(0);
  await page.getByRole('list', { name: 'Saved updates', exact: true }).getByRole('button', { name: 'Task result', exact: true }).nth(index).click();
  await page.getByRole('button', { name: 'Open task result', exact: true }).click();
  await expect(resultRegion(page)).toHaveText(REPORT); await back(page);
  // Hold just the fresh Skills result read after the real private handler has
  // validated/authorized/read it. No fixture, production fault API or native
  // runtime is replaced; failure only withholds this read's successful reply.
  await app.evaluate(({ ipcMain }, { resultId, failure }) => {
    const channel = 'wivyn:result_get';
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
    const original = handlers.get(channel); if (!original) throw new Error('Result handler unavailable');
    const state = { reads: 0, release: null as (() => void) | null, restore() { ipcMain.removeHandler(channel); ipcMain.handle(channel, original); } };
    (globalThis as unknown as { __savedSkillsRead: typeof state }).__savedSkillsRead = state;
    ipcMain.removeHandler(channel); ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      const result = await original(event, ...args);
      if ((args[0] as { resultId?: string })?.resultId !== resultId) return result;
      state.reads++; await new Promise<void>(resolve => { state.release = resolve; });
      if (failure) throw new Error('runtime_unavailable'); return result;
    });
  }, { resultId: t1.resultId, failure });
  try {
    await observe(app); const baseline = await counts(app), calls = desktop.calls();
    await page.getByRole('button', { name: 'Skills & actions', exact: true }).click();
    await expect.poll(() => app.evaluate(() => { const state = (globalThis as unknown as { __savedSkillsRead: { reads: number; release: unknown } }).__savedSkillsRead; return state.reads === 1 && typeof state.release === 'function'; })).toBe(true);
    // Cached T2 must be absent even while the correct new lookup is waiting.
    await expect(resultRegion(page)).toHaveCount(0); await expect(query).toHaveCount(0);
    const ownerFocus = page.getByRole('textbox', { name: 'Filter conversations', exact: true }); await ownerFocus.focus();
    await app.evaluate(() => (globalThis as unknown as { __savedSkillsRead: { release(): void } }).__savedSkillsRead.release());
    if (failure) {
      await expect(page.getByRole('alert').filter({ hasText: 'Committed result unavailable' })).toBeVisible();
      await expect(resultRegion(page)).toHaveCount(0); await expect(page.getByRole('button', { name: 'Use result in a new chat request', exact: true })).toHaveCount(0);
    } else {
      await expect(resultRegion(page)).toHaveText(REPORT);
      await expect(page.locator(`.result-answer[data-result-id="${t1.resultId}"]`)).toHaveCount(1);
      await expect(query).toHaveCount(0);
    }
    await expect(page.locator(`.result-answer[data-result-id="${t2.resultId}"]`)).toHaveCount(0);
    await expect(ownerFocus).toBeFocused(); expect(await counts(app)).toEqual(baseline); expect(desktop.calls()).toBe(calls);
    expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(a);
    expect(await page.locator('#message').inputValue()).toBe(originalDraft);
    const current = await page.evaluate(id => window.wivyn.getConversation(id), a);
    expect(current.snapshot.requests).toEqual(original.snapshot.requests); expect(current.pending).toEqual(original.pending);
    if (bytes) expect(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8')).toBe(bytes);
    expect(await app.evaluate(() => (globalThis as unknown as { __savedSkillsRead: { reads: number } }).__savedSkillsRead.reads)).toBe(1);
    await desktop.capture(failure ? 'saved-skills-repeat-fresh-failure' : 'saved-skills-repeat-exact-T1');
  } finally {
    await app.evaluate(() => (globalThis as unknown as { __savedSkillsRead: { restore(): void } }).__savedSkillsRead.restore());
  }
  expect(await page.evaluate(resultId => window.wivyn.proactive.result({ resultId }), t1.resultId)).toEqual(t1);
  expect(await page.evaluate(resultId => window.wivyn.proactive.result({ resultId }), t2.resultId)).toEqual(t2);
});
