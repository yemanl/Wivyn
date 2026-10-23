import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.js';

const rows = (page: Page) => page.locator('.conversation-row');
const row = (page: Page, id: string) => page.locator(`.conversation-row[data-conversation-id="${id}"]`);
const editor = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
const history = (page: Page) => page.getByRole('list', { name: 'Conversation history' });
const viewport = (page: Page) => page.getByRole('region', { name: 'Scrollable conversation', exact: true });
const filter = (page: Page) => page.getByRole('textbox', { name: 'Filter conversations', exact: true });
const selectedId = async (page: Page) => (await page.getByLabel('Conversation ID').textContent())!;
const ids = (page: Page) => rows(page).evaluateAll(elements => elements.map(element => element.getAttribute('data-conversation-id')));
async function rename(page: Page, title: string) {
  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  await page.getByRole('textbox', { name: 'Conversation title', exact: true }).fill(title);
  await page.getByRole('button', { name: 'Save title', exact: true }).click();
  await expect(page.getByLabel('Current conversation', { exact: true })).toHaveText(title);
}
async function create(page: Page, title: string) {
  const before = await selectedId(page);
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect(page.getByLabel('Conversation ID')).not.toHaveText(before);
  await rename(page, title); return selectedId(page);
}
async function select(page: Page, id: string) {
  const selection = row(page, id).locator('button[data-slot="sidebar-menu-button"]');
  await expect(selection).toHaveRole('button');
  await selection.click();
  await expect(page.getByLabel('Conversation ID')).toHaveText(id);
}
async function pin(page: Page, pinned: boolean, key?: 'Enter' | 'Space') {
  const control = page.getByRole('button', { name: pinned ? 'Pin conversation' : 'Unpin conversation', exact: true });
  await expect(control).toBeEnabled(); await expect(control).toHaveAttribute('aria-disabled', 'false');
  if (key) { await control.focus(); await page.keyboard.press(key); } else await control.click();
  await expect(page.getByRole('button', { name: pinned ? 'Unpin conversation' : 'Pin conversation', exact: true })).toHaveAttribute('aria-disabled', 'false');
}
async function save(page: Page, message: string, answer: string) {
  await editor(page).fill(message); await editor(page).press('Enter');
  await expect(history(page).locator('.assistant-message > p').last()).toHaveText(answer);
  await expect(editor(page)).toHaveValue('');
}
async function saved(page: Page, id: string) {
  return page.evaluate(async id => {
    const { snapshot: { progress, ...snapshot }, pending } = await window.wivyn.getConversation(id);
    return { snapshot, pending };
  }, id);
}

test('pins: exact public UUID ordering, duplicate histories, archives and complete keyless restart without provider calls', async ({ desktop }) => {
  let { page } = await desktop.launch();
  const all: string[] = [], titles = ['First', 'Duplicate', 'Duplicate', 'Archived'];
  for (const [index, title] of titles.entries()) {
    if (!index) { await rename(page, title); all.push(await selectedId(page)); }
    else all.push(await create(page, title));
    desktop.answer(`Saved independent answer ${index}`);
    await save(page, `Synthetic question ${index}`, `Saved independent answer ${index}`);
  }
  await page.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Restore', exact: true })).toBeVisible();
  const before = await page.evaluate(() => window.wivyn.listConversations());
  const histories = await Promise.all(all.map(id => saved(page, id)));
  await pin(page, true, 'Enter');
  await expect.poll(() => ids(page)).toEqual([all[3], all[0], all[1], all[2]]);
  await expect(row(page, all[3]!).getByText('Pinned', { exact: true })).toBeVisible();
  await expect(row(page, all[3]!).locator('button[data-slot="sidebar-menu-button"]')).toHaveAccessibleDescription('Pinned');
  await expect(row(page, all[3]!).locator('button[data-slot="sidebar-menu-button"]')).toHaveText('Archived (archived)');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await select(page, all[2]!); await pin(page, true, 'Space');
  await expect.poll(() => ids(page)).toEqual([all[2], all[3], all[0], all[1]]);
  await select(page, all[1]!); await pin(page, true);
  await expect.poll(() => ids(page)).toEqual([all[1], all[2], all[3], all[0]]);
  await select(page, all[2]!); await pin(page, false);
  await expect.poll(() => ids(page)).toEqual([all[1], all[3], all[0], all[2]]);
  for (const index of [1, 2]) {
    await select(page, all[index]!);
    await expect(history(page).locator('.assistant-message > p')).toHaveText(`Saved independent answer ${index}`);
    await expect(editor(page)).toHaveValue('');
  }
  const after = await page.evaluate(() => window.wivyn.listConversations());
  expect(after.conversations).toEqual(before.conversations);
  expect(await Promise.all(all.map(id => saved(page, id)))).toEqual(histories);
  expect(desktop.calls()).toBe(4);
  await desktop.capture('pins-real-order-and-duplicate-history');
  await desktop.stop(); ({ page } = await desktop.launch({ keyless: true }));
  await expect(page.getByLabel('Conversation ID')).toHaveText(all[2]!);
  await expect.poll(() => ids(page)).toEqual([all[1], all[3], all[0], all[2]]);
  await expect(rows(page).getByText('Pinned', { exact: true })).toHaveCount(2);
  for (const index of [1, 2, 3]) {
    await select(page, all[index]!);
    await expect(history(page).locator('.assistant-message > p')).toHaveText(`Saved independent answer ${index}`);
  }
  expect((await page.evaluate(() => window.wivyn.listConversations())).conversations).toEqual(before.conversations);
  expect(desktop.calls()).toBe(4);
  await desktop.capture('pins-keyless-restored');
});

test('pins: title-only filtering preserves selected draft, Find, reader and archive restrictions through reordering', async ({ desktop }) => {
  const { page } = await desktop.launch();
  const a = await selectedId(page); await rename(page, 'Alpha');
  const answer = 'Alpha saved needle\n' + 'Synthetic reading line.\n'.repeat(100);
  desktop.answer(answer); await save(page, 'Synthetic question A', answer);
  const b = await create(page, 'Beta'); desktop.answer('Beta saved history'); await save(page, 'Synthetic question B', 'Beta saved history');
  await editor(page).fill('Beta ordinary draft');
  await pin(page, true);
  await select(page, a); await editor(page).fill('Alpha ordinary draft');
  await page.getByRole('button', { name: 'Find in conversation', exact: true }).click();
  const find = page.getByRole('textbox', { name: 'Find saved text', exact: true }); await find.fill('needle');
  await expect(history(page).locator('mark[data-active=true]')).toHaveCount(1);
  await viewport(page).evaluate(element => { element.scrollTop = 120; element.dispatchEvent(new Event('scroll')); });
  const top = await viewport(page).evaluate(element => element.scrollTop); expect(top).toBeGreaterThan(0);
  for (const query of ['Beta', 'zero matches', 'Alpha']) {
    await filter(page).fill(query);
    await pin(page, true);
    await expect(page.getByLabel('Conversation ID')).toHaveText(a);
    await expect(editor(page)).toHaveValue('Alpha ordinary draft'); await expect(find).toHaveValue('needle');
    expect(await viewport(page).evaluate(element => element.scrollTop)).toBe(top);
    await pin(page, false);
    await expect(filter(page)).toHaveValue(query);
    expect(await viewport(page).evaluate(element => element.scrollTop)).toBe(top);
  }
  await filter(page).fill('Pinned'); await expect(page.locator('#conversation-filter-count')).toHaveText('0 of 2 conversations');
  await filter(page).fill('Alpha'); await pin(page, true);
  await page.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(row(page, a).locator('button[data-slot="sidebar-menu-button"]')).toHaveText('Alpha (archived)');
  await expect(row(page, a).getByText('Pinned', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await expect(find).toHaveValue('needle');
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await filter(page).fill('Beta'); await select(page, b);
  await expect(editor(page)).toHaveValue('Beta ordinary draft');
  await pin(page, false); await expect(filter(page)).toHaveValue('Beta');
  await filter(page).fill('Alpha'); await select(page, a);
  await expect(editor(page)).toHaveValue('Alpha ordinary draft');
  await expect(find).toHaveCount(0); // Existing explicit-selection lifetime remains intact.
  await expect.poll(() => viewport(page).evaluate(element => element.scrollTop)).toBe(top);
  expect(desktop.calls()).toBe(2);
  await desktop.capture('pins-filter-draft-find-reader');
});

test('pins: genuine pre-feature SQLite defaults remain marker-free, retain admissions/history and survive repeated keyless reopen', async ({ desktop }) => {
  const legacy = await desktop.seedLegacy();
  let { page } = await desktop.launch({ keyless: true });
  await expect(page.getByLabel('Conversation ID')).toHaveText(legacy.conversationId);
  await expect(rows(page).getByText('Pinned', { exact: true })).toHaveCount(0);
  await expect(history(page)).toContainText('Deterministic Pi Durable answer.');
  await expect(editor(page)).toHaveValue(legacy.pending.message);
  const before = await saved(page, legacy.conversationId);
  const registry = (await page.evaluate(() => window.wivyn.listConversations())).conversations;
  await desktop.stop(); ({ page } = await desktop.launch({ keyless: true }));
  await expect(rows(page).getByText('Pinned', { exact: true })).toHaveCount(0);
  expect(await saved(page, legacy.conversationId)).toEqual(before);
  expect((await page.evaluate(() => window.wivyn.listConversations())).conversations).toEqual(registry);
  await pin(page, true);
  for (let reopen = 0; reopen < 2; reopen++) {
    await desktop.stop(); ({ page } = await desktop.launch({ keyless: true }));
    await expect(row(page, legacy.conversationId).getByText('Pinned', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Conversation ID')).toHaveText(legacy.conversationId);
    expect(await saved(page, legacy.conversationId)).toEqual(before);
    expect((await page.evaluate(() => window.wivyn.listConversations())).conversations).toEqual(registry);
  }
  expect(desktop.calls()).toBe(1);
  await desktop.stop(); ({ page } = await desktop.launch());
  await page.getByRole('button', { name: 'Retry admission', exact: true }).click();
  await expect(history(page).getByRole('listitem')).toHaveCount(2);
  await expect(history(page).locator('.assistant-message > p')).toHaveCount(2);
  const recovered = await saved(page, legacy.conversationId);
  expect(recovered.snapshot.requests[0]).toEqual(before.snapshot.requests[0]);
  expect(recovered.snapshot.requests[1]?.requestId).toBe(legacy.pending.requestId);
  expect(recovered.snapshot.requests[1]?.message).toBe(legacy.pending.message);
  expect(desktop.calls()).toBe(2);
  await desktop.capture('pins-authentic-upgrade');
});

test('pins: unresolved admission retains original conversation/request/message identities around pins and full restart', async ({ desktop }) => {
  let { page } = await desktop.launch({ fault: 'before-admission' });
  const a = await selectedId(page); await rename(page, 'Retained');
  const b = await create(page, 'Other'); await select(page, a);
  await editor(page).fill('Synthetic original unresolved submission'); await editor(page).press('Enter');
  await expect(page.getByRole('alert')).toContainText('Admission unknown');
  const path = join(desktop.directory, 'desktop-pending.json'), original = await readFile(path, 'utf8');
  const payload = JSON.parse(original).submissions[0] as { conversationId: string; requestId: string; message: string };
  await pin(page, true); await pin(page, false); await pin(page, true);
  await filter(page).fill('Other');
  await expect(page.getByLabel('Conversation ID')).toHaveText(a);
  await expect(editor(page)).toHaveValue(payload.message);
  expect(await readFile(path, 'utf8')).toBe(original); expect(desktop.calls()).toBe(0);
  await desktop.stop(); ({ page } = await desktop.launch({ keyless: true }));
  await expect.poll(() => ids(page)).toEqual([a, b]);
  await expect(row(page, a).getByText('Pinned', { exact: true })).toBeVisible();
  await expect(editor(page)).toHaveValue(payload.message);
  expect(await readFile(path, 'utf8')).toBe(original);
  await pin(page, false); expect(await readFile(path, 'utf8')).toBe(original); expect(desktop.calls()).toBe(0);
  await desktop.stop(); ({ page } = await desktop.launch());
  await page.getByRole('button', { name: 'Retry admission', exact: true }).click();
  await expect(history(page).locator('.assistant-message > p')).toHaveText('Deterministic Pi Durable answer.');
  const committed = await saved(page, a);
  expect(committed.snapshot.requests.map(request => ({ requestId: request.requestId, message: request.message }))).toEqual([{ requestId: payload.requestId, message: payload.message }]);
  expect(payload.conversationId).toBe(a); expect(desktop.calls()).toBe(1);
  await desktop.capture('pins-retained-admission');
});

test('pins: compact keyboard/media, composition safety, focus retention and graceful real Engine disconnection', async ({ desktop }) => {
  const { app, page } = await desktop.launch();
  const a = await selectedId(page); await rename(page, 'Alpha'); await save(page, 'Synthetic durable question', 'Deterministic Pi Durable answer.');
  const b = await create(page, 'Beta'); await select(page, a); await editor(page).fill('Unsent ordinary draft');
  for (const width of [760, 900]) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setSize(width, width === 760 ? 560 : 700), width);
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
      for (const colors of ['none', 'active'] as const) {
        await page.emulateMedia({ colorScheme: null, reducedMotion: 'reduce', forcedColors: colors });
        const pinControl = page.getByRole('button', { name: 'Pin conversation', exact: true });
        await page.getByRole('button', { name: 'Archive', exact: true }).focus(); await page.keyboard.press('Tab');
        await expect(pinControl).toBeFocused(); await expect(pinControl).toBeInViewport({ ratio: 1 });
        expect(await pinControl.evaluate(element => ({ style: getComputedStyle(element).outlineStyle, width: getComputedStyle(element).outlineWidth }))).toEqual({ style: 'solid', width: '2px' });
        const before = await page.evaluate(() => window.wivyn.pins.read());
        await pinControl.dispatchEvent('compositionstart');
        await pinControl.dispatchEvent('keydown', { key: 'Enter' }); await pinControl.dispatchEvent('click');
        await pinControl.dispatchEvent('compositionend');
        for (const key of ['Enter', ' ']) {
          await pinControl.dispatchEvent('keydown', { key, isComposing: true });
          await pinControl.dispatchEvent('keydown', { key, keyCode: 229 });
        }
        await expect(editor(page)).toHaveValue('Unsent ordinary draft');
        expect(await page.evaluate(() => window.wivyn.pins.read())).toEqual(before);
        await pin(page, true, 'Enter');
        const unpin = page.getByRole('button', { name: 'Unpin conversation', exact: true });
        await expect(unpin).toBeFocused(); await expect(unpin).toBeInViewport({ ratio: 1 });
        await expect.poll(() => ids(page)).toEqual([a, b]);
        await pin(page, false, 'Space');
        await expect(pinControl).toBeFocused();
        await expect(history(page)).toContainText('Deterministic Pi Durable answer.');
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await desktop.capture(`pins-${width}-${theme}-${colors}`);
      }
    }
  }
  await select(page, b); await pin(page, true); await select(page, a);
  await expect.poll(() => ids(page)).toEqual([b, a]);
  const owner = Number(await readFile(join(desktop.directory, 'engine.lock/owner'), 'utf8')); process.kill(owner, 'SIGTERM');
  await expect(page.locator('.connection[role=status]')).toContainText('Engine disconnected');
  await expect(page.locator('.conversation-pin-status')).toContainText('Showing last confirmed pins');
  await expect(page.getByRole('button', { name: 'Pin conversation', exact: true })).toBeDisabled();
  await expect.poll(() => ids(page)).toEqual([b, a]); await expect(row(page, b).getByText('Pinned', { exact: true })).toBeVisible();
  await expect(history(page)).toContainText('Deterministic Pi Durable answer.'); await expect(editor(page)).toHaveValue('Unsent ordinary draft');
  expect(desktop.calls()).toBe(1);
  await desktop.capture('pins-engine-disconnected');
});

test('pins: unresolved memory writes keep pin and navigation controls locked', async ({ desktop }) => {
  const { page } = await desktop.launch({ keyless: true, fault: 'memory-uncertain' });
  const a = await selectedId(page); await create(page, 'Other'); await select(page, a);
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await page.getByRole('button', { name: 'New memory', exact: true }).click();
  await page.getByLabel('Memory text', { exact: true }).fill('Synthetic memory with unresolved reply');
  await page.getByRole('button', { name: 'Save memory', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Retry same request', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pin conversation', exact: true })).toBeDisabled();
  for (const button of await rows(page).getByRole('button').all()) await expect(button).toBeDisabled();
  await page.getByRole('button', { name: 'Retry same request', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit memory: Synthetic memory with unresolved reply', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pin conversation', exact: true })).toBeEnabled();
  expect(desktop.calls()).toBe(0);
});

test('pins: reordering while native generation runs preserves identity and never resubmits or cancels work', async ({ desktop }) => {
  const { page } = await desktop.launch();
  const a = await selectedId(page); await rename(page, 'Running');
  const b = await create(page, 'Independent'); await select(page, a);
  desktop.mode('partial'); await editor(page).fill('Synthetic running generation'); await editor(page).press('Enter');
  await expect(page.getByLabel('Provisional assistant output')).toContainText('Provisional fixture text');
  const pending = await saved(page, a);
  expect(pending.snapshot.requests).toHaveLength(1);
  const request = pending.snapshot.requests[0]!;
  await pin(page, true); await select(page, b); await pin(page, true);
  await expect.poll(() => ids(page)).toEqual([a, b]);
  expect(desktop.calls()).toBe(1);
  await select(page, a); await pin(page, false);
  await expect.poll(() => ids(page)).toEqual([b, a]);
  await expect(page.getByLabel('Provisional assistant output')).toContainText('Provisional fixture text');
  expect((await saved(page, a)).snapshot.requests[0]?.requestId).toBe(request.requestId);
  desktop.releaseGeneration();
  await expect(history(page).locator('.assistant-message > p')).toHaveText('Provisional fixture text — committed.');
  const committed = (await saved(page, a)).snapshot.requests;
  expect(committed).toHaveLength(1); expect(committed[0]?.requestId).toBe(request.requestId); expect(committed[0]?.message).toBe(request.message);
  expect(desktop.calls()).toBe(1);
  await desktop.capture('pins-retain-running-work');
});
