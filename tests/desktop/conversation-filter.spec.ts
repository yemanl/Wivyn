import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.js';

const filter = (page: Page) => page.getByRole('textbox', { name: 'Filter conversations', exact: true });
const clear = (page: Page) => page.getByRole('button', { name: 'Clear conversation filter', exact: true });
const rows = (page: Page) => page.getByRole('navigation', { name: 'Saved conversations' }).getByRole('button');
const count = (page: Page) => page.locator('#conversation-filter-count');
const editor = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
const history = (page: Page) => page.getByRole('list', { name: 'Conversation history' });
const viewport = (page: Page) => page.getByRole('region', { name: 'Scrollable conversation', exact: true });
const id = async (page: Page) => (await page.getByLabel('Conversation ID').textContent())!;
async function rename(page: Page, title: string) {
  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  await page.getByRole('textbox', { name: 'Conversation title', exact: true }).fill(title);
  await page.getByRole('button', { name: 'Save title', exact: true }).click();
  await expect(page.getByLabel('Current conversation', { exact: true })).toHaveText(title);
}
async function create(page: Page) {
  const previous = await id(page);
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect(page.getByLabel('Conversation ID')).not.toHaveText(previous);
  return id(page);
}
async function save(page: Page, message: string, answer: string) {
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled(); // Empty ordinary draft.
  await editor(page).fill(message);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await editor(page).press('Enter');
  await expect(history(page).locator('.assistant-message > p').last()).toHaveText(answer);
  await expect(editor(page)).toHaveValue('');
}
async function saved(page: Page, conversationId: string) {
  return page.evaluate(async conversationId => {
    const { snapshot: { progress, ...snapshot }, pending } = await window.wivyn.getConversation(conversationId);
    return { snapshot, pending };
  }, conversationId);
}

test('conversation filter: literal titles, count/order, archived and duplicate UUIDs open genuine saved histories', async ({ desktop }) => {
  const { page } = await desktop.launch();
  const titles = ['Echo ECHO', '中文😀 [a.*]', 'Duplicate', 'Duplicate', '<img src=x onerror="window.UNTRUSTED=true">', 'İÉß'];
  const ids: string[] = [];
  for (const [index, title] of titles.entries()) {
    if (index) await create(page);
    await rename(page, title);
    ids.push(await id(page));
    desktop.answer(`Saved answer ${index}`);
    await save(page, `Saved question ${index}`, `Saved answer ${index}`);
    if (index === 1) {
      await page.getByRole('button', { name: 'Archive', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Restore', exact: true })).toBeVisible();
    }
  }
  const expectedRows = titles.map((title, index) => title + (index === 1 ? ' (archived)' : ''));
  await expect(rows(page)).toHaveText(expectedRows);
  await expect(count(page)).toHaveText('6 of 6 conversations');
  await expect(count(page)).toHaveAttribute('aria-live', 'polite');
  const before = await Promise.all(ids.map(conversationId => saved(page, conversationId)));
  for (const [query, indices] of [
    [' \tEcHo ', [0]], ['中文', [1]], ['😀', [1]], ['[a.*]', [1]], ['.*', [1]],
    ['duplicate', [2, 3]], ['<img src=x', [4]], ['é', []], ['É', [5]], ['(archived)', []], ['absent', []], ['   ', [0, 1, 2, 3, 4, 5]],
  ] as const) {
    await filter(page).fill(query);
    await expect(rows(page)).toHaveText(indices.map(index => expectedRows[index]!));
    await expect(count(page)).toHaveText(`${indices.length} of 6 conversations`);
    await expect(page.getByText('No matching conversations', { exact: true })).toHaveCount(indices.length ? 0 : 1);
    await expect(page.getByLabel('Conversation ID')).toHaveText(ids[5]!);
    await expect(history(page)).toContainText('Saved answer 5');
    await expect(page.getByRole('button', { name: 'New conversation', exact: true })).toBeEnabled();
  }
  await filter(page).fill('duplicate');
  for (const [rowIndex, sourceIndex] of [[0, 2], [1, 3]] as const) {
    await rows(page).nth(rowIndex).focus();
    await page.keyboard.press(rowIndex ? 'Space' : 'Enter');
    await expect(page.getByLabel('Conversation ID')).toHaveText(ids[sourceIndex]!);
    await expect(history(page).locator('.assistant-message > p')).toHaveText(`Saved answer ${sourceIndex}`);
    await expect(filter(page)).toHaveValue('duplicate');
  }
  await filter(page).fill('中文');
  await rows(page).first().click();
  await expect(page.getByLabel('Conversation ID')).toHaveText(ids[1]!);
  await expect(history(page)).toContainText('Saved answer 1');
  await expect(page.getByRole('button', { name: 'Restore', exact: true })).toBeVisible();
  await filter(page).fill('<img');
  await rows(page).first().click();
  await expect(page.getByLabel('Conversation ID')).toHaveText(ids[4]!);
  await expect(history(page)).toContainText('Saved answer 4');
  await expect(page.locator('.conversation-sidebar img')).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, 'UNTRUSTED'))).toBeUndefined();
  await clear(page).click();
  await expect(rows(page)).toHaveText(expectedRows);
  expect(await Promise.all(ids.map(conversationId => saved(page, conversationId)))).toEqual(before);
  expect((await page.evaluate(() => window.wivyn.listConversations())).conversations.map(item => item.title)).toEqual(titles);
  expect(desktop.calls()).toBe(titles.length);
  await desktop.capture('conversation-filter-literal-order');
  await filter(page).fill('not retained on recreation');
  await page.reload();
  await expect(filter(page)).toHaveValue('');
  await expect(rows(page)).toHaveText(expectedRows);
  await expect(page.getByLabel('Conversation ID')).toHaveText(ids[4]!);
  await expect(history(page)).toContainText('Saved answer 4');
});

test('conversation filter: hidden selection keeps draft, Find and reader; explicit navigation and live metadata remain authoritative', async ({ desktop }) => {
  desktop.answer('Alpha saved needle\n' + 'Synthetic long reading line.\n'.repeat(100));
  const { page } = await desktop.launch();
  const a = await id(page);
  await rename(page, 'Alpha');
  await save(page, 'Question A', 'Alpha saved needle\n' + 'Synthetic long reading line.\n'.repeat(100));
  const b = await create(page);
  await rename(page, 'Beta');
  desktop.answer('Beta saved answer');
  await save(page, 'Question B', 'Beta saved answer');
  await editor(page).fill('Beta ordinary draft');
  await rows(page).first().click();
  await expect(page.getByLabel('Conversation ID')).toHaveText(a);
  await editor(page).fill('Alpha ordinary draft');
  await page.getByRole('button', { name: 'Find in conversation', exact: true }).click();
  const find = page.getByRole('textbox', { name: 'Find saved text', exact: true });
  await find.fill('needle');
  await expect(history(page).locator('mark[data-active=true]')).toHaveCount(1);
  const mark = await history(page).locator('mark[data-active=true]').getAttribute('data-find-id');
  await viewport(page).evaluate(element => { element.scrollTop = 120; element.dispatchEvent(new Event('scroll')); });
  const top = await viewport(page).evaluate(element => element.scrollTop);
  expect(top).toBeGreaterThan(0);
  const before = await saved(page, a);
  for (const query of ['Beta', 'zero results']) {
    await filter(page).fill(query);
    await expect(page.locator('.conversation-filter-outside')).toHaveText('Current conversation is outside the filter: Alpha');
    await expect(page.getByLabel('Conversation ID')).toHaveText(a);
    await expect(editor(page)).toHaveValue('Alpha ordinary draft');
    await expect(find).toHaveValue('needle');
    await expect(history(page).locator('mark[data-active=true]')).toHaveAttribute('data-find-id', mark!);
    expect(await viewport(page).evaluate(element => element.scrollTop)).toBe(top);
  }
  await filter(page).press('Escape');
  await expect(filter(page)).toBeFocused();
  await expect(find).toHaveValue('needle');
  expect(await viewport(page).evaluate(element => element.scrollTop)).toBe(top);
  expect(await saved(page, a)).toEqual(before);
  await filter(page).fill('Beta');
  await rows(page).first().click();
  await expect(page.getByLabel('Conversation ID')).toHaveText(b);
  await expect(editor(page)).toHaveValue('Beta ordinary draft');
  await expect(find).toHaveCount(0); // Existing explicit-switch Find lifetime.
  await clear(page).click();
  await rows(page).first().click();
  await expect(page.getByLabel('Conversation ID')).toHaveText(a);
  await expect(editor(page)).toHaveValue('Alpha ordinary draft');
  await expect.poll(() => viewport(page).evaluate(element => element.scrollTop)).toBe(top);
  await filter(page).fill('Alpha');
  await rename(page, 'Renamed');
  await expect(count(page)).toHaveText('0 of 2 conversations');
  await expect(page.locator('.conversation-filter-outside')).toContainText('Renamed');
  await expect(page.getByLabel('Conversation ID')).toHaveText(a);
  await expect(history(page)).toContainText('Alpha saved needle');
  await page.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Restore', exact: true })).toBeVisible();
  await filter(page).fill('Renamed');
  await expect(rows(page)).toHaveText(['Renamed (archived)']);
  await expect(count(page)).toHaveText('1 of 2 conversations');
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(rows(page)).toHaveText(['Renamed']);
  await expect(count(page)).toHaveText('1 of 2 conversations');
  // Real concurrent metadata mutation, observed through the ordinary validated list poll.
  const renamed = await page.evaluate(async conversationId => {
    const list = await window.wivyn.listConversations();
    const entry = list.conversations.find(item => item.conversationId === conversationId);
    if (!entry) throw new Error('Expected saved Beta conversation');
    return window.wivyn.updateConversation({ action: 'rename', conversationId: entry.conversationId, title: 'Renamed Beta' });
  }, b);
  expect(renamed.conversationId).toBe(b);
  expect(renamed.title).toBe('Renamed Beta');
  await expect(count(page)).toHaveText('2 of 2 conversations');
  await expect(rows(page)).toHaveText(['Renamed', 'Renamed Beta']);
  await expect(page.getByLabel('Conversation ID')).toHaveText(a);
  await expect(filter(page)).toHaveValue('Renamed');
  for (const panel of ['Memories', 'Skills & actions', 'Routines & inbox']) {
    await page.getByRole('button', { name: panel, exact: true }).click();
    await expect(filter(page)).toHaveValue('Renamed');
    await page.getByRole('button', { name: /Back/ }).first().click();
    await expect(filter(page)).toHaveValue('Renamed');
  }
  await expect(editor(page)).toHaveValue('Alpha ordinary draft');
  await filter(page).fill('Renamed');
  await create(page);
  await expect(filter(page)).toHaveValue('');
  await expect(count(page)).toHaveText('3 of 3 conversations');
  await expect(history(page).getByRole('listitem')).toHaveCount(0);
  expect(desktop.calls()).toBe(2);
  await desktop.capture('conversation-filter-new-cleared');
});

test('conversation filter: uncertain memory write keeps filtered rows and New conversation locked', async ({ desktop }) => {
  const { page } = await desktop.launch({ keyless: true, fault: 'memory-uncertain' });
  const a = await id(page);
  await rename(page, 'Alpha');
  await create(page); await rename(page, 'Beta');
  await rows(page).first().click();
  await expect(page.getByLabel('Conversation ID')).toHaveText(a);
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await page.getByRole('button', { name: 'New memory', exact: true }).click();
  await page.getByLabel('Memory text', { exact: true }).fill('Synthetic uncertain memory');
  await page.getByRole('button', { name: 'Save memory', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Retry same request', exact: true })).toBeVisible();
  await filter(page).fill('Beta');
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toBeDisabled();
  await expect(page.getByRole('button', { name: 'New conversation', exact: true })).toBeDisabled();
  await rows(page).first().dispatchEvent('click');
  expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(a);
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeDisabled();
  await clear(page).click();
  for (const row of await rows(page).all()) await expect(row).toBeDisabled();
  await page.getByRole('button', { name: 'Retry same request', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit memory: Synthetic uncertain memory', exact: true })).toBeVisible();
  await filter(page).fill('Beta');
  await expect(rows(page).first()).toBeEnabled();
  await rows(page).first().click();
  await expect.poll(async () => (await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).not.toBe(a);
  expect(desktop.calls()).toBe(0);
});

test('conversation filter: retained admission identity survives hidden row, full keyless restart and configured same-ID retry', async ({ desktop }) => {
  let { page } = await desktop.launch({ fault: 'before-admission' });
  const a = await id(page);
  await rename(page, 'Retained 中文😀');
  await create(page); await rename(page, 'Other');
  await rows(page).first().click();
  await expect(page.getByLabel('Conversation ID')).toHaveText(a);
  await editor(page).fill('Synthetic original unresolved input');
  await editor(page).press('Enter');
  await expect(page.getByRole('alert')).toContainText('Admission unknown');
  const journalPath = join(desktop.directory, 'desktop-pending.json');
  const original = await readFile(journalPath, 'utf8');
  const payload = JSON.parse(original).submissions[0] as { conversationId: string; requestId: string; message: string };
  expect(payload.conversationId).toBe(a);
  for (const query of ['Other', 'no matches', 'Retained']) {
    await filter(page).fill(query);
    await expect(page.getByLabel('Conversation ID')).toHaveText(a);
    await expect(editor(page)).toHaveValue(payload.message);
    await expect(editor(page)).toHaveAttribute('readonly', '');
    expect(await readFile(journalPath, 'utf8')).toBe(original);
  }
  await page.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(rows(page)).toHaveText(['Retained 中文😀 (archived)']);
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  await expect(filter(page)).toHaveValue('');
  await expect(page.getByLabel('Conversation ID')).toHaveText(a);
  await expect(rows(page)).toHaveText(['Retained 中文😀 (archived)', 'Other']);
  await expect(editor(page)).toHaveValue(payload.message);
  await expect(history(page).getByRole('listitem')).toHaveCount(0);
  expect(await readFile(journalPath, 'utf8')).toBe(original);
  await filter(page).fill(' 中文😀 ');
  await expect(count(page)).toHaveText('1 of 2 conversations');
  expect(desktop.calls()).toBe(0);
  await desktop.stop();
  ({ page } = await desktop.launch());
  await expect(filter(page)).toHaveValue('');
  await expect(editor(page)).toHaveValue(payload.message);
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await page.getByRole('button', { name: 'Retry admission', exact: true }).click();
  await expect(history(page).getByRole('listitem')).toHaveCount(1);
  await expect(history(page)).toContainText('Deterministic Pi Durable answer.');
  const committed = (await saved(page, a)).snapshot;
  expect(committed.conversationId).toBe(payload.conversationId);
  expect(committed.requests.map(request => ({ requestId: request.requestId, message: request.message }))).toEqual([{ requestId: payload.requestId, message: payload.message }]);
  // Retain genuine committed history, selected UUID and archive metadata on another full keyless reopen.
  await page.getByRole('button', { name: 'Archive', exact: true }).click();
  await filter(page).fill('Other');
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  await expect(filter(page)).toHaveValue('');
  await expect(page.getByLabel('Conversation ID')).toHaveText(a);
  await expect(history(page)).toContainText('Deterministic Pi Durable answer.');
  await filter(page).fill('中文😀');
  await expect(rows(page)).toHaveText(['Retained 中文😀 (archived)']);
  expect(desktop.calls()).toBe(1);
  await desktop.capture('conversation-filter-keyless-retained');
});

test('conversation filter: disconnected metadata, keyboard/IME, native bounds, focus and accessibility media at both sizes', async ({ desktop }) => {
  const { app, page } = await desktop.launch();
  const a = await id(page);
  await rename(page, 'Alpha 中文😀');
  await save(page, 'Synthetic durable question', 'Deterministic Pi Durable answer.');
  await create(page); await rename(page, 'Beta');
  await rows(page).first().click();
  await expect(page.getByLabel('Conversation ID')).toHaveText(a);
  await editor(page).fill('Unsent draft');
  await page.getByRole('button', { name: 'Find in conversation', exact: true }).click();
  const find = page.getByRole('textbox', { name: 'Find saved text', exact: true });
  await find.fill('durable');
  const owner = Number(await readFile(join(desktop.directory, 'engine.lock/owner'), 'utf8'));
  process.kill(owner, 'SIGTERM');
  await expect(page.locator('.connection[role=status]')).toContainText('Engine disconnected');
  for (const width of [760, 900]) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setSize(width, width === 760 ? 560 : 700), width);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
      await page.emulateMedia({ colorScheme: null, reducedMotion: 'reduce', forcedColors: 'none' });
      await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark');
      await page.getByRole('button', { name: 'New conversation', exact: true }).focus();
      await page.keyboard.press('Tab');
      await expect(filter(page)).toBeFocused();
      for (const colors of ['none', 'active'] as const) {
        await page.emulateMedia({ forcedColors: colors, reducedMotion: 'reduce' });
        await filter(page).focus();
        expect(await filter(page).evaluate(element => ({ style: getComputedStyle(element).outlineStyle, width: getComputedStyle(element).outlineWidth }))).toEqual({ style: 'solid', width: '2px' });
        await filter(page).fill('Beta');
        await expect(count(page)).toHaveText('1 of 2 conversations');
        await filter(page).press('Enter');
        await expect(page.getByLabel('Conversation ID')).toHaveText(a);
        await filter(page).dispatchEvent('compositionstart', { data: '中' });
        for (const key of ['Escape', 'Enter']) await filter(page).dispatchEvent('keydown', { key });
        await expect(filter(page)).toHaveValue('Beta');
        await clear(page).dispatchEvent('click');
        await expect(filter(page)).toHaveValue('Beta');
        await filter(page).dispatchEvent('compositionend', { data: '中' });
        for (const key of ['Escape', 'Enter']) {
          await filter(page).dispatchEvent('keydown', { key, isComposing: true });
          await filter(page).dispatchEvent('keydown', { key, keyCode: 229 });
        }
        await expect(filter(page)).toHaveValue('Beta');
        await expect(find).toHaveValue('durable');
        await filter(page).press('Escape');
        await expect(filter(page)).toHaveValue('');
        await expect(filter(page)).toBeFocused();
        await expect(rows(page)).toHaveCount(2);
        await expect(find).toHaveValue('durable');
        await filter(page).fill('😀'.repeat(50));
        await filter(page).press('End'); await filter(page).press('x');
        await expect(filter(page)).toHaveValue('😀'.repeat(50));
        await expect(filter(page)).toHaveAttribute('maxlength', '100');
        await expect(count(page)).toHaveText('0 of 2 conversations');
        await page.keyboard.press('Tab');
        await expect(clear(page)).toBeFocused();
        expect(await clear(page).evaluate(element => getComputedStyle(element).outlineWidth)).toBe('2px');
        await page.keyboard.press('Enter');
        await expect(filter(page)).toHaveValue('');
        for (const control of [filter(page), clear(page), page.getByRole('button', { name: 'Rename', exact: true }), page.getByRole('button', { name: 'Archive', exact: true })]) await expect(control).toBeInViewport({ ratio: 1 });
        await filter(page).press('ControlOrMeta+f');
        await expect(find).toBeFocused();
        await expect(find).toHaveValue('durable');
        await expect(page.getByLabel('Conversation ID')).toHaveText(a);
        await expect(editor(page)).toHaveValue('Unsent draft');
        await expect(history(page)).toContainText('Deterministic Pi Durable answer.');
        await expect(page.locator('.connection[role=status]')).toContainText('Engine disconnected');
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await desktop.capture(`conversation-filter-${width}-${theme}-${colors}`);
      }
    }
  }
  await filter(page).fill('Beta');
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect(filter(page)).toHaveValue('');
  await expect(page.getByRole('alert')).toContainText('Could not confirm conversation creation');
  await expect(page.getByLabel('Conversation ID')).toHaveText(a);
  await expect(history(page)).toContainText('Deterministic Pi Durable answer.');
  await expect(editor(page)).toHaveValue('Unsent draft');
  expect(desktop.calls()).toBe(1);
  // Renderer recreation cannot invent a completed search before a validated list.
  await page.reload();
  await expect(filter(page)).toHaveValue('');
  await filter(page).fill('absent');
  await expect(count(page)).toHaveText('Conversations loading / unavailable');
  await expect(page.getByText('No matching conversations', { exact: true })).toHaveCount(0);
});
