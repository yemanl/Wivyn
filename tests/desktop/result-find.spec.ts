import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.js';

const PHRASE = 'Echo ECHO echo\n中文😀echo [a.*] <img src=x onerror="window.UNTRUSTED=true">\n';
const REPORT = 'Start\n' + ('Synthetic report filler line.\n'.repeat(22) + PHRASE).repeat(2) + 'End';
const editor = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
const answer = (page: Page) => page.getByRole('region', { name: 'Scrollable committed answer', exact: true });
const query = (page: Page) => page.getByRole('textbox', { name: 'Find saved result text', exact: true });
const controls = (page: Page) => page.getByRole('search', { name: 'Find in result', exact: true });
const count = (page: Page) => controls(page).getByRole('status');
const active = (page: Page) => answer(page).locator('mark[data-active="true"]');
async function openPanel(page: Page, tab: 'Tasks' | 'Inbox' = 'Tasks') {
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: tab, exact: true }).click();
}
async function createTask(page: Page, content: string) {
  const before = await page.evaluate(async () => (await window.wivyn.proactive.tasks({ conversationId: (await window.wivyn.getConversation()).snapshot.conversationId })).items.map(t => t.taskId));
  await page.getByRole('textbox', { name: 'Task instructions', exact: true }).fill(content);
  await page.getByRole('button', { name: 'Review task', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Confirm task allowance' })).toContainText(content);
  await page.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
  await expect.poll(() => page.evaluate(async old => (await window.wivyn.proactive.tasks({ conversationId: (await window.wivyn.getConversation()).snapshot.conversationId })).items.filter(t => !old.includes(t.taskId)).length, before)).toBe(1);
  return page.evaluate(async old => (await window.wivyn.proactive.tasks({ conversationId: (await window.wivyn.getConversation()).snapshot.conversationId })).items.find(t => !old.includes(t.taskId))!, before);
}
async function committed(page: Page, taskId: string) {
  await expect.poll(() => page.evaluate(async taskId => (await window.wivyn.proactive.tasks({ conversationId: (await window.wivyn.getConversation()).snapshot.conversationId })).items.find(t => t.taskId === taskId)?.status, taskId)).toBe('completed');
  return page.evaluate(async taskId => {
    const task = (await window.wivyn.proactive.tasks({ conversationId: (await window.wivyn.getConversation()).snapshot.conversationId })).items.find(t => t.taskId === taskId)!;
    return window.wivyn.proactive.result({ resultId: task.resultId! });
  }, taskId);
}
async function openTaskResult(page: Page, index = 0) {
  await page.getByRole('list', { name: 'Task summaries' }).getByRole('listitem').nth(index).getByRole('button', { name: 'View committed result', exact: true }).click();
  await expect(answer(page)).toBeVisible();
}
async function find(page: Page, text: string) {
  await page.getByRole('button', { name: 'Find in result', exact: true }).click();
  await expect(query(page)).toBeFocused();
  await query(page).fill(text);
  await answer(page).scrollIntoViewIfNeeded();
  await query(page).focus();
}
async function visibleMatch(page: Page) {
  await expect(active(page)).toHaveCount(1);
  expect(await active(page).evaluate(element => {
    const mark = element.getBoundingClientRect(), region = element.closest('.result-scroll')!.getBoundingClientRect();
    return mark.top >= region.top - 1 && mark.bottom <= region.bottom + 1 && mark.left >= region.left && mark.right <= region.right;
  })).toBe(true);
  await expect(active(page)).toBeInViewport();
  await expect(active(page)).toHaveAttribute('aria-current', 'true');
}
async function savedChat(page: Page) {
  return page.evaluate(async () => { const { snapshot: { progress, ...snapshot }, pending } = await window.wivyn.getConversation(); return { snapshot, pending }; });
}
async function stableReader(page: Page) {
  await query(page).focus();
  const before = await answer(page).evaluate(element => ({ top: element.scrollTop, panel: element.closest('.capability-manager')!.scrollTop }));
  const offset = await active(page).getAttribute('data-result-offset');
  let samples = 0;
  await expect.poll(async () => {
    await expect(query(page)).toBeFocused();
    expect(await active(page).getAttribute('data-result-offset')).toBe(offset);
    expect(await answer(page).evaluate(element => ({ top: element.scrollTop, panel: element.closest('.capability-manager')!.scrollTop }))).toEqual(before);
    return ++samples;
  }, { intervals: [200] }).toBe(7);
}

test('Result Find: native committed answer only, literal offsets, visible wrapped navigation and ordinary chat preservation', async ({ desktop }) => {
  desktop.answer('Ordinary saved answer');
  const { page } = await desktop.launch();
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await editor(page).fill('CHAT_ONLY'); await editor(page).press('Enter');
  await expect(page.getByRole('list', { name: 'Conversation history' })).toContainText('Ordinary saved answer');
  await editor(page).fill('DRAFT_ONLY');
  await page.getByRole('button', { name: 'Pin conversation', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Unpin conversation', exact: true })).toHaveAttribute('aria-disabled', 'false');
  await page.getByRole('textbox', { name: 'Filter conversations', exact: true }).fill('Conversation');
  await page.getByRole('button', { name: 'Find in conversation', exact: true }).click();
  await page.getByRole('textbox', { name: 'Find saved text', exact: true }).fill('CHAT_ONLY');
  const chat = await savedChat(page), metadata = await page.evaluate(() => window.wivyn.listConversations());
  desktop.answer(REPORT);
  await openPanel(page);
  const task = await createTask(page, 'INSTRUCTIONS_ONLY');
  const result = await committed(page, task.taskId);
  expect(result.answer).toBe(REPORT);
  await openTaskResult(page);
  await expect(answer(page)).toHaveText(REPORT);
  const calls = desktop.calls();
  const taskBefore = await page.evaluate(binding => window.wivyn.proactive.task(binding), { taskId: result.taskId, conversationId: result.conversationId });
  await find(page, ''); await expect(count(page)).toHaveText('Enter text to find');
  await expect(controls(page).getByRole('button', { name: 'Previous', exact: true })).toBeDisabled();
  for (const [text, total] of [['eChO', 8], ['中文', 2], ['😀ECHO', 2], ['[a.*]', 2], ['<img src=x', 2], ['echo\n中文', 2], ['\n', 49], ['INSTRUCTIONS_ONLY', 0], ['CHAT_ONLY', 0], ['DRAFT_ONLY', 0], [result.resultId, 0], ['Completion time', 0]] as const) {
    await query(page).fill(text);
    await expect(count(page)).toHaveText(total ? `1 of ${total}` : 'No matches');
    await expect(answer(page)).toHaveText(REPORT);
  }
  await query(page).fill('echo');
  const offsets = await answer(page).locator('mark').evaluateAll(elements => elements.map(element => element.getAttribute('data-result-offset')));
  const outerTop = await answer(page).evaluate(element => element.closest('.capability-manager')!.scrollTop);
  for (let i = 0; i < 8; i++) {
    await expect(count(page)).toHaveText(`${i + 1} of 8`);
    expect(await active(page).getAttribute('data-result-offset')).toBe(offsets[i]);
    await visibleMatch(page);
    await query(page).press('Enter');
  }
  await expect(count(page)).toHaveText('1 of 8');
  await query(page).press('Shift+Enter'); await expect(count(page)).toHaveText('8 of 8'); await visibleMatch(page);
  expect(await answer(page).evaluate(element => element.closest('.capability-manager')!.scrollTop)).toBe(outerTop);
  await stableReader(page);
  await query(page).fill('<img src=x'); await expect(answer(page).locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, 'UNTRUSTED'))).toBeUndefined();
  expect(await active(page).evaluate(element => { const range = document.createRange(); range.selectNodeContents(element); const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); return selection.toString(); })).toBe('<img src=x');
  expect(desktop.calls()).toBe(calls);
  expect(await page.evaluate(id => window.wivyn.proactive.result({ resultId: id }), result.resultId)).toEqual(result);
  expect(await page.evaluate(binding => window.wivyn.proactive.task(binding), { taskId: result.taskId, conversationId: result.conversationId })).toEqual(taskBefore);
  expect(await savedChat(page)).toEqual(chat);
  expect((await page.evaluate(() => window.wivyn.listConversations())).conversations).toEqual(metadata.conversations);
  await desktop.capture('result-find-native-tasks');
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
  await expect(editor(page)).toHaveValue('DRAFT_ONLY');
  await expect(page.getByRole('textbox', { name: 'Find saved text', exact: true })).toHaveValue('CHAT_ONLY');
  await expect(page.getByRole('textbox', { name: 'Filter conversations', exact: true })).toHaveValue('Conversation');
  await expect(page.getByRole('button', { name: 'Unpin conversation', exact: true })).toHaveAttribute('aria-disabled', 'false');
});

test('Result Find: genuine Inbox binding, no read/hide side effects, second report reset and same-report tab remount preserves Find', async ({ desktop }) => {
  desktop.answer(REPORT);
  const { page } = await desktop.launch();
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await openPanel(page);
  const first = await createTask(page, 'First report'); const a = await committed(page, first.taskId);
  desktop.answer('Second unique report 中文😀 only');
  const second = await createTask(page, 'Second report'); const b = await committed(page, second.taskId);
  await openTaskResult(page); await find(page, 'echo'); await expect(count(page)).toHaveText('1 of 8');
  // Observe the first frame of B, proving A's query/marks cannot be committed with it.
  const observation = await page.evaluateHandle(id => {
    const frame = new Promise<{ fields: number; marks: number }>(resolve => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector(`.result-answer[data-result-id="${id}"]`)) return;
        observer.disconnect(); resolve({ fields: document.querySelectorAll('.result-find textarea').length, marks: document.querySelectorAll('.result-scroll mark').length });
      });
      observer.observe(document.querySelector('.capability-manager')!, { childList: true, subtree: true });
    });
    return { frame };
  }, b.resultId);
  await openTaskResult(page, 1);
  expect(await observation.evaluate(async value => value.frame)).toEqual({ fields: 0, marks: 0 }); await observation.dispose();
  await expect(answer(page)).toHaveText(b.answer); await find(page, 'echo'); await expect(count(page)).toHaveText('No matches');
  await query(page).fill('中文😀'); await expect(count(page)).toHaveText('1 of 1');
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Inbox', exact: true }).click();
  await expect.poll(() => page.evaluate(async () => (await window.wivyn.proactive.inbox({ hidden: false, limit: 32 })).items.filter(i => i.target.kind === 'result').length)).toBe(2);
  await page.getByRole('button', { name: 'Refresh inbox', exact: true }).click();
  const items = await page.evaluate(async () => (await window.wivyn.proactive.inbox({ hidden: false, limit: 32 })).items);
  const index = items.findIndex(i => i.target.kind === 'result' && i.target.resultId === a.resultId);
  const item = items[index]!;
  await page.getByRole('list', { name: 'Saved updates' }).getByRole('button', { name: 'Task result', exact: true }).nth(index).click();
  await expect(answer(page)).toHaveText(REPORT); await expect(query(page)).toHaveCount(0);
  const calls = desktop.calls();
  await find(page, 'echo'); await expect(count(page)).toHaveText('1 of 8');
  await query(page).press('Shift+Enter'); await expect(count(page)).toHaveText('8 of 8'); await visibleMatch(page); await stableReader(page);
  for (const text of ['中文', '😀echo', '[a.*]', 'echo\n中文', '<img src=x']) {
    await query(page).fill(text); await expect(count(page)).toHaveText('1 of 2'); await visibleMatch(page);
  }
  expect(await page.evaluate(itemId => window.wivyn.proactive.inboxItem({ itemId }), item.itemId)).toEqual(item);
  expect(await page.evaluate(id => window.wivyn.proactive.result({ resultId: id }), a.resultId)).toEqual(a);
  expect(desktop.calls()).toBe(calls);
  await desktop.capture('result-find-native-inbox');
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Inbox', exact: true }).click();
  await expect(answer(page)).toHaveText(REPORT); await expect(query(page)).toHaveValue('<img src=x');
  await query(page).fill('echo'); await expect(count(page)).toHaveText('1 of 8');
  await page.getByRole('button', { name: 'Use result in a new request', exact: true }).click();
  await expect(editor(page)).toHaveValue(/Quoted background result/);
  expect(desktop.calls()).toBe(calls); // Explicit reference stages only; Find never stages.
});

test('Result Find: complete keyless native restart and graceful Engine disconnect retain exact saved result', async ({ desktop }) => {
  desktop.answer(REPORT);
  let { page } = await desktop.launch();
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await openPanel(page); const task = await createTask(page, 'Saved report for restart'); const result = await committed(page, task.taskId);
  await openTaskResult(page); await find(page, 'echo'); await expect(count(page)).toHaveText('1 of 8');
  await desktop.stop(); ({ page } = await desktop.launch({ keyless: true }));
  await expect(page.locator('.connection[role=status]')).toContainText('Model not configured');
  await openPanel(page); await openTaskResult(page); await expect(query(page)).toHaveCount(0);
  await expect(answer(page)).toHaveText(REPORT);
  expect(await page.evaluate(id => window.wivyn.proactive.result({ resultId: id }), result.resultId)).toEqual(result);
  await find(page, 'echo'); await expect(count(page)).toHaveText('1 of 8'); await query(page).press('Shift+Enter'); await visibleMatch(page);
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Inbox', exact: true }).click();
  await expect.poll(() => page.evaluate(async () => (await window.wivyn.proactive.inbox({ hidden: false, limit: 32 })).items.some(i => i.target.kind === 'result'))).toBe(true);
  await page.getByRole('button', { name: 'Refresh inbox', exact: true }).click();
  await page.getByRole('list', { name: 'Saved updates' }).getByRole('button', { name: 'Task result', exact: true }).click();
  await expect(answer(page)).toHaveText(REPORT); await expect(query(page)).toHaveCount(0);
  await find(page, 'echo'); await expect(count(page)).toHaveText('1 of 8');
  await query(page).evaluate(el => { el.dataset.disconnectProbe = 'original-query'; });
  await answer(page).evaluate(el => { el.scrollTop = 120; el.dispatchEvent(new Event('scroll')); });
  const reading = await answer(page).evaluate(el => el.scrollTop); expect(reading).toBeGreaterThan(0); await query(page).focus();
  const owner = Number(await readFile(join(desktop.directory, 'engine.lock/owner'), 'utf8'));
  process.kill(owner, 'SIGTERM');
  await expect(page.getByText('Engine connection unavailable. Loaded results remain readable and searchable. Reopen Wivyn to reconnect.', { exact: true })).toBeVisible();
  await expect(query(page)).toBeFocused(); await expect(query(page)).toHaveValue('echo'); await expect(query(page)).toHaveAttribute('data-disconnect-probe', 'original-query');
  await expect(count(page)).toHaveText('1 of 8'); expect(await answer(page).evaluate(el => el.scrollTop)).toBe(reading);
  await query(page).fill('中文'); await expect(count(page)).toHaveText('1 of 2'); await query(page).press('Enter'); await expect(count(page)).toHaveText('2 of 2'); await visibleMatch(page);
  await expect(answer(page)).toHaveText(REPORT); expect(desktop.calls()).toBe(1);
  await desktop.capture('result-find-keyless-disconnected');
});

test('Result Find: controls, composition, bounds, close focus, themes and compact accessible viewport', async ({ desktop }) => {
  desktop.answer(REPORT);
  const { app, page } = await desktop.launch();
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  // Skills & actions uses the same TaskWorkspace and shared answer component.
  await page.getByRole('button', { name: 'Skills & actions', exact: true }).click();
  const task = await createTask(page, 'Accessible report'); await committed(page, task.taskId); await openTaskResult(page);
  for (const width of [900, 760]) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setSize(width, width === 900 ? 700 : 560), width);
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
      await page.emulateMedia({ colorScheme: null, forcedColors: 'none', reducedMotion: 'no-preference' });
      await find(page, 'echo'); await expect(count(page)).toHaveText('1 of 8'); await visibleMatch(page);
      await desktop.capture(`result-find-${theme}-${width}`);
      await query(page).press('Escape'); await expect(query(page)).toHaveCount(0);
    }
    await find(page, 'echo'); await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    await query(page).focus();
    for (const name of ['Previous', 'Next', 'Close Find']) await expect(controls(page).getByRole('button', { name, exact: true })).toBeInViewport();
    expect(await query(page).evaluate(element => ({ outline: getComputedStyle(element).outlineStyle, width: getComputedStyle(element).outlineWidth }))).toEqual({ outline: 'solid', width: '2px' });
    expect(await active(page).evaluate(element => ({ outline: getComputedStyle(element).outlineStyle, width: getComputedStyle(element).outlineWidth, scroll: getComputedStyle(element.closest('.result-scroll')!).scrollBehavior }))).toEqual({ outline: 'solid', width: '2px', scroll: 'auto' });
    await query(page).dispatchEvent('compositionstart');
    for (const key of ['Enter', 'Escape']) await query(page).dispatchEvent('keydown', { key });
    await expect(count(page)).toHaveText('1 of 8');
    await controls(page).getByRole('button', { name: 'Next', exact: true }).focus(); await page.keyboard.press('Enter');
    await expect(count(page)).toHaveText('1 of 8');
    await controls(page).getByRole('button', { name: 'Close Find', exact: true }).focus(); await page.keyboard.press('Space');
    await expect(query(page)).toHaveValue('echo');
    await query(page).dispatchEvent('compositionend');
    for (const key of ['Enter', 'Escape']) {
      await query(page).dispatchEvent('keydown', { key, isComposing: true });
      await query(page).dispatchEvent('keydown', { key, keyCode: 229 });
    }
    await expect(count(page)).toHaveText('1 of 8');
    await controls(page).getByRole('button', { name: 'Next', exact: true }).focus(); await page.keyboard.press('Enter'); await expect(count(page)).toHaveText('2 of 8');
    await controls(page).getByRole('button', { name: 'Previous', exact: true }).focus(); await page.keyboard.press('Space'); await expect(count(page)).toHaveText('1 of 8');
    await query(page).fill('x'.repeat(200)); await query(page).press('End'); await query(page).press('x');
    await expect(query(page)).toHaveValue('x'.repeat(200)); await expect(count(page)).toHaveText('No matches');
    for (const name of ['Previous', 'Next']) await expect(controls(page).getByRole('button', { name, exact: true })).toBeDisabled();
    await query(page).fill(''); await expect(count(page)).toHaveText('Enter text to find');
    await query(page).fill('echo'); await query(page).press('Shift+Enter'); await visibleMatch(page);
    const top = await answer(page).evaluate(element => element.scrollTop);
    await query(page).press('Escape'); await expect(query(page)).toHaveCount(0); await expect(answer(page).locator('mark')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Find in result', exact: true })).toBeFocused();
    expect(await answer(page).evaluate(element => element.scrollTop)).toBe(top);
    await find(page, 'echo'); await controls(page).getByRole('button', { name: 'Close Find', exact: true }).focus(); await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Find in result', exact: true })).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await desktop.capture(`result-find-forced-colors-${width}`);
  }
  // A result can be open without selecting exact task detail. Its workspace must still announce disconnect.
  await expect(page.getByRole('region', { name: 'Selected task state', exact: true })).toHaveCount(0);
  const summaries = page.getByRole('list', { name: 'Task summaries', exact: true });
  const savedSummaries = await summaries.innerText();
  const owner = Number(await readFile(join(desktop.directory, 'engine.lock/owner'), 'utf8'));
  process.kill(owner, 'SIGTERM');
  await expect(page.getByText('Could not read task history.', { exact: true })).toBeVisible();
  await expect(page.getByText('Engine connection unavailable. Loaded task history and results may be stale. Loaded results remain readable and searchable. Reopen Wivyn to reconnect.', { exact: true })).toBeVisible();
  await expect(summaries).toHaveText(savedSummaries, { useInnerText: true });
  await expect(answer(page)).toHaveText(REPORT);
  await expect(page.getByRole('region', { name: 'Task history', exact: true }).getByRole('button', { name: 'Refresh first page', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'View committed result', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Use result in a new chat request', exact: true })).toBeDisabled();
  await find(page, 'echo'); await expect(count(page)).toHaveText('1 of 8');
  await query(page).press('Shift+Enter'); await expect(count(page)).toHaveText('8 of 8'); await visibleMatch(page);
  expect(desktop.calls()).toBe(1);
});

test('Result Find: unresolved ordinary admission keeps exact journal identity and recovers one committed turn', async ({ desktop }) => {
  desktop.answer(REPORT);
  let { page } = await desktop.launch({ fault: 'before-admission' });
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await openPanel(page); const task = await createTask(page, 'Report before ordinary admission'); const result = await committed(page, task.taskId);
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
  // Back schedules launcher focus in the shell's next animation frame. Observe
  // that return before typing so it cannot interrupt the ordinary Enter below.
  await expect(page.getByRole('button', { name: 'Routines & inbox', exact: true })).toBeFocused();
  await expect(page.getByRole('region', { name: 'Routines and inbox', exact: true })).toHaveCount(0);
  await editor(page).fill('Retained original ordinary request'); await editor(page).press('Enter');
  await expect(page.getByRole('alert')).toContainText('Admission unknown');
  const bytes = await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8');
  const journal = JSON.parse(bytes) as { submissions: { conversationId: string; requestId: string; message: string }[] };
  const original: { conversationId: string; requestId: string; message: string } = journal.submissions[0]!;
  expect(journal.submissions).toHaveLength(1); expect(original.message).toBe('Retained original ordinary request');
  expect(original.conversationId).toBe(result.conversationId);
  const absent = await savedChat(page); expect(absent.snapshot.requests).toEqual([]); expect(absent.pending).toMatchObject(original);
  expect(desktop.calls()).toBe(1);
  await openPanel(page); await openTaskResult(page); await find(page, 'echo'); await expect(count(page)).toHaveText('1 of 8');
  await query(page).press('Enter'); await query(page).press('Escape');
  expect(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8')).toBe(bytes);
  expect((await savedChat(page)).pending).toMatchObject(original);
  expect(desktop.calls()).toBe(1);
  await desktop.stop(); desktop.answer('Recovered ordinary answer'); ({ page } = await desktop.launch());
  await expect(editor(page)).toHaveValue(original.message);
  await page.getByRole('button', { name: 'Retry admission', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Conversation history' })).toContainText('Recovered ordinary answer');
  const saved = await savedChat(page);
  expect(saved.snapshot.conversationId).toBe(original.conversationId);
  expect(saved.snapshot.requests).toHaveLength(1);
  expect(saved.snapshot.requests[0]).toMatchObject({ requestId: original.requestId, message: original.message, outcome: { status: 'answered', answer: 'Recovered ordinary answer' } });
  expect(await page.evaluate(id => window.wivyn.proactive.result({ resultId: id }), result.resultId)).toEqual(result);
  expect(desktop.calls()).toBe(2);
  await desktop.capture('result-find-retained-admission-recovery');
});

test('Result Find: actual held native Activity and failed tasks never invent committed searchable reports', async ({ desktop }) => {
  desktop.mode('partial');
  const { page } = await desktop.launch();
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await openPanel(page); const task = await createTask(page, 'Held native report');
  await expect(page.getByLabel('Provisional assistant output')).toContainText('Provisional fixture text');
  await expect(page.getByRole('button', { name: 'Find in result', exact: true })).toHaveCount(0);
  await expect(answer(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'View committed result', exact: true })).toHaveCount(0);
  desktop.releaseGeneration(); const result = await committed(page, task.taskId);
  expect(result.answer).toBe('Provisional fixture text — committed.');
  await openTaskResult(page); await find(page, 'committed.'); await expect(count(page)).toHaveText('1 of 1');
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Inbox', exact: true }).click();
  desktop.mode('fail');
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Tasks', exact: true }).click();
  // The tab remount retains the selected completed report. A distinct task's
  // later failure must neither fabricate its own answer nor erase that reader.
  await expect(answer(page)).toHaveText(result.answer); await expect(query(page)).toHaveValue('committed.');
  await query(page).evaluate(el => { el.dataset.failedTaskProbe = 'original-completed-query'; });
  const failed = await createTask(page, 'Fail a distinct native report');
  await expect.poll(() => page.evaluate(binding => window.wivyn.proactive.task(binding).then(value => value.task.status), { taskId: failed.taskId, conversationId: failed.conversationId })).toBe('failed');
  const failedRow = page.getByRole('list', { name: 'Task summaries' }).getByRole('listitem').filter({ hasText: 'Fail a distinct native report' });
  await expect(failedRow).toContainText('Status: failed');
  await expect(failedRow.getByRole('button', { name: 'View committed result', exact: true })).toHaveCount(0);
  const failedDetail = await page.evaluate(binding => window.wivyn.proactive.task(binding), { taskId: failed.taskId, conversationId: failed.conversationId });
  expect(failedDetail).toMatchObject({ resultId: null, task: { taskId: failed.taskId, conversationId: failed.conversationId, status: 'failed', answer: null } });
  expect(failed.taskId).not.toBe(result.taskId);
  const retained = page.getByRole('region', { name: 'Committed task result', exact: true });
  await expect(retained.locator('.result-answer')).toHaveAttribute('data-result-id', result.resultId);
  await expect(retained).toContainText(result.taskId); await expect(retained).not.toContainText(failed.taskId);
  await expect(answer(page)).toHaveText(result.answer);
  await expect(query(page)).toHaveValue('committed.'); await expect(query(page)).toHaveAttribute('data-failed-task-probe', 'original-completed-query');
  await expect(count(page)).toHaveText('1 of 1'); await expect(active(page)).toHaveText('committed.');
  expect(await page.evaluate(resultId => window.wivyn.proactive.result({ resultId }), result.resultId)).toEqual(result);
  await desktop.capture('result-find-committed-only');
});
