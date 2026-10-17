import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.js';

const queryField = (page: Page) => page.getByRole('textbox', { name: 'Find saved text', exact: true });
const editor = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
const transcript = (page: Page) => page.getByRole('list', { name: 'Conversation history' });
const viewport = (page: Page) => page.getByRole('region', { name: 'Scrollable conversation', exact: true });
const count = (page: Page) => page.getByRole('search', { name: 'Find in conversation' }).getByRole('status');
const active = (page: Page) => transcript(page).locator('mark[data-active="true"]');
const PHRASE = 'Echo ECHO echo\n中文😀echo [a.*] <img src=x onerror="window.UNTRUSTED=true">\n';
const ANSWER = 'Start\n' + ('Public filler line for real viewport navigation.\n'.repeat(20) + PHRASE).repeat(2) + 'end';

async function openFind(page: Page) {
  await page.getByRole('button', { name: 'Find in conversation', exact: true }).click();
  await expect(queryField(page)).toBeFocused();
}
async function visibleMatch(page: Page) {
  await expect(active(page)).toHaveCount(1);
  await expect(active(page)).toBeInViewport({ ratio: 1 });
  // Intersection with the *inner history scroller*, not just the browser window.
  expect(await active(page).evaluate(element => {
    const mark = element.getBoundingClientRect();
    const view = element.closest('.history-scroll')!.getBoundingClientRect();
    return mark.top >= view.top - 1 && mark.bottom <= view.bottom + 1 && mark.left >= view.left && mark.right <= view.right;
  })).toBe(true);
}
async function stableReading(page: Page, expectedId: string | null, expectedTop: number) {
  let samples = 0;
  await expect.poll(async () => {
    expect(await active(page).getAttribute('data-find-id')).toBe(expectedId);
    expect(await viewport(page).evaluate(element => element.scrollTop)).toBe(expectedTop);
    return ++samples;
  }, { intervals: [150], timeout: 5000 }).toBe(6);
}

test('Find: saved literal text, all occurrences visible, wrapping and no provider or data changes', async ({ desktop }) => {
  desktop.answer(ANSWER);
  const { page } = await desktop.launch();
  for (const name of ['one', 'two']) {
    await editor(page).fill(`Echo echo user-${name}`);
    await editor(page).press('Enter');
    await expect(transcript(page).getByRole('listitem').last()).toContainText(ANSWER);
  }
  const id = (await page.getByLabel('Conversation ID').textContent())!;
  const before = await page.evaluate(id => window.wivyn.getConversation(id), id);
  const source = await transcript(page).locator('.message > p').allTextContents();
  const calls = desktop.calls();
  await openFind(page);
  await expect(count(page)).toHaveText('Enter text to find');
  await expect(page.getByRole('button', { name: 'Previous', exact: true })).toBeDisabled();
  for (const [query, total] of [['eChO', 20], ['中文', 4], ['😀ECHO', 4], ['[a.*]', 4], ['<img src=x', 4], ['echo\n中文', 4], ['user-oneStart', 0]] as const) {
    await queryField(page).fill(query);
    await expect(count(page)).toHaveText(total ? `1 of ${total}` : 'No matches');
    await expect(transcript(page).locator('mark')).toHaveCount(total);
    expect(await transcript(page).locator('.message > p').allTextContents()).toEqual(source);
  }
  await queryField(page).fill('echo');
  const identities = await transcript(page).locator('mark').evaluateAll(elements => elements.map(element => element.getAttribute('data-find-id')));
  for (let index = 0; index < identities.length; index++) {
    await expect(count(page)).toHaveText(`${index + 1} of 20`);
    expect(await active(page).getAttribute('data-find-id')).toBe(identities[index]);
    await visibleMatch(page);
    if (index % 2) await queryField(page).press('Enter');
    else await page.getByRole('button', { name: 'Next', exact: true }).click();
  }
  await expect(count(page)).toHaveText('1 of 20');
  await queryField(page).press('Shift+Enter');
  await expect(count(page)).toHaveText('20 of 20');
  await visibleMatch(page);
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(count(page)).toHaveText('19 of 20');
  const top = await viewport(page).evaluate(element => element.scrollTop);
  await stableReading(page, identities[18]!, top);
  await queryField(page).fill('<img src=x');
  await expect(transcript(page).locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, 'UNTRUSTED'))).toBeUndefined();
  expect(await active(page).evaluate(element => { const range = document.createRange(); range.selectNodeContents(element); const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); return selection.toString(); })).toBe('<img src=x');
  expect(desktop.calls()).toBe(calls);
  expect(await page.evaluate(id => window.wivyn.getConversation(id), id)).toEqual(before);
  await desktop.capture('find-literal-selected');
});

test('Find: independent A/B drafts, immediate reset, provisional exclusion and committed update without scroll/focus theft', async ({ desktop }) => {
  desktop.answer(ANSWER + '\nProvisional fixture text saved earlier');
  const { page } = await desktop.launch();
  await editor(page).fill('Echo A saved'); await editor(page).press('Enter');
  await expect(transcript(page)).toContainText(ANSWER);
  await editor(page).fill('A unsent draft needle');
  await openFind(page); await queryField(page).fill('unsent draft needle');
  await expect(count(page)).toHaveText('No matches');
  await queryField(page).fill('echo');
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  // Assert on the committed selection frame, without waiting for B's snapshot.
  expect(await queryField(page).count()).toBe(0);
  expect(await transcript(page).locator('mark').count()).toBe(0);
  desktop.answer('B independent only');
  await editor(page).fill('B saved');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await editor(page).press('Enter'); await expect(transcript(page)).toContainText('B independent only');
  await editor(page).fill('B unsent draft');
  await openFind(page); await queryField(page).fill('echo'); await expect(count(page)).toHaveText('No matches');
  await queryField(page).fill('independent'); await expect(count(page)).toHaveText('1 of 1');
  const chats = page.getByRole('navigation', { name: 'Saved conversations' }).getByRole('button');
  await chats.first().click();
  await expect(queryField(page)).toHaveCount(0);
  await expect(editor(page)).toHaveValue('A unsent draft needle');
  await openFind(page); await queryField(page).fill('echo'); await expect(count(page)).toHaveText('1 of 9');
  await visibleMatch(page);
  desktop.mode('partial');
  await editor(page).fill('Later saved input'); await editor(page).press('Enter');
  await expect(page.getByLabel('Provisional assistant output')).toContainText('Provisional fixture text');
  await queryField(page).fill('Provisional fixture text');
  await expect(count(page)).toHaveText('1 of 1'); // Saved earlier answer only, never the live Activity text.
  await queryField(page).fill('— committed.'); await expect(count(page)).toHaveText('No matches');
  await queryField(page).fill('Admitted'); await expect(count(page)).toHaveText('No matches');
  await queryField(page).fill('Provisional fixture text');
  await visibleMatch(page);
  const identity = await active(page).getAttribute('data-find-id');
  const top = await viewport(page).evaluate(element => element.scrollTop);
  await queryField(page).focus();
  await desktop.capture('find-before-answer-commit');
  desktop.releaseGeneration();
  await expect(transcript(page)).toContainText('Provisional fixture text — committed.');
  await expect(count(page)).toHaveText('1 of 2');
  await expect(queryField(page)).toBeFocused();
  await stableReading(page, identity, top);
  await queryField(page).press('Enter'); await expect(count(page)).toHaveText('2 of 2');
  await visibleMatch(page);
  await editor(page).fill('A second unsent draft');
  await chats.nth(1).click(); await expect(editor(page)).toHaveValue('B unsent draft');
  await chats.first().click(); await expect(editor(page)).toHaveValue('A second unsent draft');
  await expect(queryField(page)).toHaveCount(0);
  expect(desktop.calls()).toBe(3);
});

test('Find: complete keyless restart and graceful Engine disconnection retain searchable durable text', async ({ desktop }) => {
  desktop.answer(ANSWER);
  let { page } = await desktop.launch();
  await editor(page).fill('Echo durable restart'); await editor(page).press('Enter');
  await expect(transcript(page)).toContainText(ANSWER);
  const id = await page.getByLabel('Conversation ID').textContent();
  const before = await page.evaluate(id => window.wivyn.getConversation(id), id!);
  await openFind(page); await queryField(page).fill('echo'); await expect(count(page)).toHaveText('1 of 9');
  const matches = await transcript(page).locator('mark').evaluateAll(elements => elements.map(element => element.getAttribute('data-find-id')));
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  await expect(page.getByLabel('Conversation ID')).toHaveText(id!);
  await expect(queryField(page)).toHaveCount(0);
  await editor(page).press('ControlOrMeta+f'); await expect(queryField(page)).toBeFocused();
  await queryField(page).fill('echo'); await expect(count(page)).toHaveText('1 of 9');
  expect(await transcript(page).locator('mark').evaluateAll(elements => elements.map(element => element.getAttribute('data-find-id')))).toEqual(matches);
  const owner = Number(await readFile(join(desktop.directory, 'engine.lock/owner'), 'utf8'));
  process.kill(owner, 'SIGTERM');
  await expect(page.locator('.connection[role=status]')).toContainText('Engine disconnected');
  await queryField(page).press('Shift+Enter'); await expect(count(page)).toHaveText('9 of 9'); await visibleMatch(page);
  await queryField(page).fill('中文'); await expect(count(page)).toHaveText('1 of 2'); await visibleMatch(page);
  await queryField(page).press('Enter'); await expect(count(page)).toHaveText('2 of 2'); await visibleMatch(page);
  expect(desktop.calls()).toBe(1);
  await desktop.capture('find-disconnected-keyless');
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  expect(await page.evaluate(id => window.wivyn.getConversation(id), id!)).toEqual(before);
});

test('Find: bounds, composition, focus, overlay shortcut ownership, compact geometry and accessibility media', async ({ desktop }) => {
  desktop.answer(ANSWER);
  const { app, page } = await desktop.launch();
  await editor(page).fill('Echo saved'); await editor(page).press('Enter'); await expect(transcript(page)).toContainText(ANSWER);
  await editor(page).fill('Keep this draft');
  for (const width of [900, 760]) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setSize(width, width === 900 ? 700 : 560), width);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    await editor(page).press('ControlOrMeta+f'); await expect(queryField(page)).toBeFocused();
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    expect(await queryField(page).evaluate(element => ({ outline: getComputedStyle(element).outlineStyle, width: getComputedStyle(element).outlineWidth }))).toEqual({ outline: 'solid', width: '2px' });
    await queryField(page).fill('echo'); await expect(count(page)).toHaveText('1 of 9'); await visibleMatch(page);
    expect(await active(page).evaluate(element => { const style = getComputedStyle(element); return { outline: style.outlineStyle, width: style.outlineWidth, scroll: getComputedStyle(element.closest('.history-scroll')!).scrollBehavior }; })).toEqual({ outline: 'solid', width: '2px', scroll: 'auto' });
    await queryField(page).dispatchEvent('compositionstart', { data: '中' });
    await queryField(page).dispatchEvent('keydown', { key: 'Enter', code: 'Enter' });
    await queryField(page).dispatchEvent('keydown', { key: 'Escape', code: 'Escape' });
    await expect(count(page)).toHaveText('1 of 9');
    await queryField(page).dispatchEvent('compositionend', { data: '中' });
    await queryField(page).dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    await queryField(page).dispatchEvent('keydown', { key: 'Enter', keyCode: 229 });
    await expect(count(page)).toHaveText('1 of 9');
    await expect(editor(page)).toHaveValue('Keep this draft');
    const top = await viewport(page).evaluate(element => element.scrollTop);
    await queryField(page).fill(''); await expect(count(page)).toHaveText('Enter text to find');
    expect(await viewport(page).evaluate(element => element.scrollTop)).toBe(top);
    await queryField(page).fill('x'.repeat(200)); await queryField(page).press('End'); await queryField(page).press('x');
    await expect(queryField(page)).toHaveValue('x'.repeat(200)); await expect(count(page)).toHaveText('No matches');
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
    for (const name of ['Previous', 'Next', 'Close Find']) await expect(page.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
    await desktop.capture(`find-forced-colors-${width}`);
    await queryField(page).press('Escape');
    await expect(queryField(page)).toHaveCount(0); await expect(transcript(page).locator('mark')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Find in conversation', exact: true })).toBeFocused();
    expect(await viewport(page).evaluate(element => element.scrollTop)).toBe(top);
    await openFind(page); await queryField(page).fill('echo');
    await page.getByRole('button', { name: 'Close Find', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Find in conversation', exact: true })).toBeFocused();
    await openFind(page); await queryField(page).fill('echo');
    await page.getByRole('button', { name: 'Close Find', exact: true }).click();
    await expect(queryField(page)).toHaveCount(0);
    await openFind(page); await queryField(page).fill('echo');
    await editor(page).press('Escape');
    await expect(queryField(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Find in conversation', exact: true })).toBeFocused();
    await page.getByRole('button', { name: 'Latest messages' }).click();
    await expect.poll(() => viewport(page).evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
    await expect(page.getByRole('button', { name: 'Latest messages' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  desktop.answer('Normal following restored.\n' + 'A public following check line.\n'.repeat(30));
  await editor(page).fill('Following check'); await editor(page).press('Enter');
  await expect(transcript(page)).toContainText('Normal following restored.');
  await expect.poll(() => viewport(page).evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
  await expect(page.getByRole('button', { name: 'Latest messages' })).toHaveCount(0);
  await editor(page).fill('Keep this draft');
  for (const name of ['Memories', 'Skills & actions', 'Routines & inbox']) {
    await page.getByRole('button', { name, exact: true }).click();
    // Focus a control in the visible panel; the hidden Transcript's window handler must be detached.
    await page.getByRole('button', { name: /Back/ }).first().focus();
    await page.keyboard.press('ControlOrMeta+f');
    expect(await page.locator('#transcript-query').count()).toBe(0);
    await page.getByRole('button', { name: /Back/ }).first().click();
    await expect(editor(page)).toHaveValue('Keep this draft');
  }
  expect(desktop.calls()).toBe(2);
});

test('Find: retained unadmitted payload and failure labels never enter saved text matches', async ({ desktop }) => {
  let { page } = await desktop.launch({ fault: 'before-admission' });
  await editor(page).fill('Retained unadmitted needle'); await editor(page).press('Enter');
  await expect(page.getByRole('alert')).toContainText('Admission unknown');
  const journal = await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8');
  await openFind(page); await queryField(page).fill('Retained unadmitted needle'); await expect(count(page)).toHaveText('No matches');
  await queryField(page).press('Enter'); await queryField(page).press('Escape');
  await expect(editor(page)).toHaveValue('Retained unadmitted needle');
  expect(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8')).toBe(journal);
  expect(desktop.calls()).toBe(0);
  await desktop.stop();
  desktop.mode('fail');
  ({ page } = await desktop.launch());
  await expect(editor(page)).toHaveValue('Retained unadmitted needle');
  await page.getByRole('button', { name: 'Retry admission', exact: true }).click();
  await expect(transcript(page)).toContainText('Provider failed');
  await openFind(page); await queryField(page).fill('Provider failed'); await expect(count(page)).toHaveText('No matches');
  await queryField(page).fill('Retained unadmitted needle'); await expect(count(page)).toHaveText('1 of 1');
  await visibleMatch(page);
});


test('Find: real tool internals and completed hidden task instructions/results are excluded', async ({ desktop }) => {
  desktop.mode('tools');
  const { page } = await desktop.launch({ workspace: true });
  await editor(page).fill('Read the granted public fact'); await editor(page).press('Enter');
  await expect(transcript(page)).toContainText('SYNTHETIC_WORKSPACE_FACT_42');
  desktop.mode('answer'); desktop.answer('HIDDEN_TASK_RESULT_NEEDLE');
  await page.getByRole('button', { name: 'Skills & actions', exact: true }).click();
  await page.getByLabel('Task instructions').fill('HIDDEN_TASK_INSTRUCTIONS_NEEDLE');
  await page.getByRole('button', { name: 'Review task', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
  await page.getByRole('button', { name: 'View committed result', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Committed task result' })).toContainText('HIDDEN_TASK_RESULT_NEEDLE');
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
  await expect(transcript(page).getByRole('listitem')).toHaveCount(1);
  const calls = desktop.calls();
  await openFind(page);
  for (const query of ['read_text_file', 'report.txt', 'HIDDEN_TASK_INSTRUCTIONS_NEEDLE', 'HIDDEN_TASK_RESULT_NEEDLE']) {
    await queryField(page).fill(query); await expect(count(page)).toHaveText('No matches');
  }
  await queryField(page).fill('SYNTHETIC_WORKSPACE_FACT_42'); await expect(count(page)).toHaveText('1 of 1'); await visibleMatch(page);
  expect(desktop.calls()).toBe(calls);
  await desktop.capture('find-excludes-tools-hidden-tasks');
});
