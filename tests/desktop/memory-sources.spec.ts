import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Page } from '@playwright/test';
import type { MemoryRecord } from '@wivyn/contracts';
import { test, expect, ANSWER } from './fixtures.js';

const ORIGINAL = 'I use Electron 中文😀 <saved>inert</saved>';
const CORRECTION = '我们正式决定改为 Tauri';
const editor = (page: Page) => page.getByLabel('Message', { exact: true });
const inspector = (page: Page) => page.getByRole('region', { name: 'Automatic memory sources', exact: true });
const source = (page: Page, role = 'Original automatic source') => inspector(page).getByRole('region', { name: role, exact: true });
const excerpt = (page: Page, role = 'Original automatic source') => source(page, role).getByRole('region', { name: `Saved user message: ${role}`, exact: true });
const records = (page: Page) => page.evaluate(() => window.wivyn.memory.list());
const selected = async (page: Page) => (await page.getByLabel('Conversation ID', { exact: true }).textContent())!;
const launcher = (page: Page, text = ORIGINAL) => page.getByRole('button', { name: `Inspect automatic sources: ${text} · Memory`, exact: false });
async function ask(page: Page, message: string, answer = ANSWER) {
  await editor(page).fill(message); await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByLabel('Wivyn response', { exact: true }).last().getByText(answer, { exact: true })).toBeVisible();
}
async function terminal(directory: string, count: number) {
  await expect.poll(() => {
    const db = new DatabaseSync(join(directory, 'session.sqlite'), { readOnly: true });
    try { return Number(db.prepare("SELECT count(*) AS n FROM tasks WHERE json_extract(record, '$.kind') = 'wivyn.memory.extract' AND status = 'terminal'").get()!.n); }
    finally { db.close(); }
  }).toBe(count);
}
async function learn(page: Page, directory: string) {
  await ask(page, ORIGINAL); await terminal(directory, 1);
  const saved = (await records(page))[0]!;
  expect(saved.source.kind).toBe('auto'); expect(saved.authority).toBe('automatic');
  return saved;
}
async function create(page: Page) {
  const old = await selected(page);
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect.poll(() => selected(page)).not.toBe(old);
  return selected(page);
}
async function open(page: Page, text = ORIGINAL) {
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await launcher(page, text).click(); await expect(excerpt(page)).toHaveText(ORIGINAL);
}
async function attribution(page: Page, memory: MemoryRecord) {
  await expect(inspector(page)).toContainText(memory.id);
  await expect(inspector(page).locator('dd').filter({ hasText: new RegExp(`^${memory.revision}$`) })).toHaveCount(1);
  if (memory.source.kind !== 'auto') throw Error('Expected native automatic source');
  for (const value of [memory.source.conversationId, memory.source.requestId, memory.source.evidenceHash]) await expect(source(page)).toContainText(value);
  if (memory.latestAutoEvidence) {
    for (const value of [memory.latestAutoEvidence.conversationId, memory.latestAutoEvidence.requestId, memory.latestAutoEvidence.evidenceHash]) await expect(source(page, 'Latest automatic correction')).toContainText(value);
    await expect(excerpt(page, 'Latest automatic correction')).toHaveText(CORRECTION);
  }
  await expect(inspector(page)).toContainText('not reconstructed extraction quotes');
  await expect(inspector(page)).toContainText('not verified here');
  await expect(inspector(page)).not.toContainText(ANSWER);
}

// Quiescent samples span ordinary UI polling without a fixed sleep or hidden test retry.
async function quiet(page: Page, counters: () => number[], expected: number[]) {
  let samples = 0;
  await expect.poll(async () => { expect(counters()).toEqual(expected); await expect(inspector(page)).toBeVisible(); return ++samples; }, { intervals: [100, 300, 500] }).toBeGreaterThanOrEqual(4);
}

test('memory sources: native extraction, exact A source while B draft, Find, pins, filter and reader remain intact', async ({ desktop }) => {
  const { page } = await desktop.launch(); const a = await selected(page);
  const memory = await learn(page, desktop.directory);
  const saved = await page.evaluate(id => window.wivyn.getConversation(id), a);
  expect(memory.source.kind === 'auto' && memory.source.requestId).toBe(saved.snapshot.requests[0]!.requestId);
  const b = await create(page);
  desktop.answer('Saved B answer\n' + 'B reader line\n'.repeat(65));
  await ask(page, 'A synthetic B reading question', 'Saved B answer\n' + 'B reader line\n'.repeat(65));
  await editor(page).fill('B unsent draft 中文😀');
  await page.getByRole('button', { name: 'Pin conversation', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Unpin conversation', exact: true })).toBeEnabled();
  await page.getByLabel('Filter conversations', { exact: true }).fill('Conversation');
  await page.getByRole('button', { name: 'Find in conversation', exact: true }).click();
  await page.getByLabel('Find saved text', { exact: true }).fill('reader');
  const viewport = page.locator('.history-scroll');
  await viewport.evaluate(element => { element.scrollTop = 40; });
  const before = await viewport.evaluate(element => element.scrollTop);
  const counts = [desktop.calls(), desktop.extractionCalls()];
  await open(page); await attribution(page, memory);
  expect(await excerpt(page).locator('saved').count()).toBe(0);
  await expect(excerpt(page)).toContainText('中文😀 <saved>inert</saved>');
  await quiet(page, () => [desktop.calls(), desktop.extractionCalls()], counts);
  expect(await selected(page)).toBe(b);
  expect(await records(page)).toEqual([memory]);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(editor(page)).toHaveValue('B unsent draft 中文😀');
  await expect(page.getByLabel('Find saved text', { exact: true })).toHaveValue('reader');
  expect(await viewport.evaluate(element => element.scrollTop)).toBe(before);
  await expect(page.getByLabel('Filter conversations', { exact: true })).toHaveValue('Conversation');
  await expect(page.getByRole('button', { name: 'Unpin conversation', exact: true })).toBeEnabled();
  await desktop.capture('memory-original-source-selected-B-preserved');
});

test('memory sources: native correction in another conversation, archived original, user authority and complete keyless restart', async ({ desktop }) => {
  let { page } = await desktop.launch(); const a = await selected(page);
  const original = await learn(page, desktop.directory);
  const c = await create(page); await ask(page, CORRECTION); await terminal(desktop.directory, 2);
  const corrected = (await records(page))[0]!;
  expect(corrected.id).toBe(original.id); expect(corrected.revision).toBeGreaterThan(original.revision);
  expect(corrected.source).toEqual(original.source); expect(corrected.latestAutoEvidence?.conversationId).toBe(c);
  await page.evaluate(async id => {
    const entry = (await window.wivyn.listConversations()).conversations.find(item => item.conversationId === id)!;
    await window.wivyn.updateConversation({ action: 'archive', conversationId: entry.conversationId, archived: true });
  }, a);
  const b = await create(page); await editor(page).fill('Independent unsent draft');
  await open(page, corrected.text); await attribution(page, corrected);
  await page.getByRole('button', { name: `Edit memory: ${corrected.text}`, exact: true }).click();
  // Editor owns Escape; closing it preserves the inspector.
  await page.getByLabel('Memory text', { exact: true }).press('Escape'); await expect(inspector(page)).toBeVisible();
  await page.getByRole('button', { name: `Edit memory: ${corrected.text}`, exact: true }).click();
  await page.getByLabel('Memory text', { exact: true }).fill('Owner maintained architecture');
  await page.getByRole('button', { name: 'Save memory', exact: true }).click();
  await expect(inspector(page)).toHaveCount(0);
  const maintained = (await records(page))[0]!;
  expect(maintained.authority).toBe('user'); expect(maintained.source).toEqual(original.source);
  expect(maintained.latestAutoEvidence).toEqual(corrected.latestAutoEvidence);
  await launcher(page, maintained.text).click(); await attribution(page, maintained);
  await expect(inspector(page)).toContainText('User-maintained · automatic origin');
  const counts = [desktop.calls(), desktop.extractionCalls()];
  await desktop.capture('memory-original-and-latest-user-maintained');
  await desktop.stop(); ({ page } = await desktop.launch({ keyless: true }));
  expect(await selected(page)).toBe(b); expect(await records(page)).toEqual([maintained]);
  await open(page, maintained.text); await attribution(page, maintained);
  await quiet(page, () => [desktop.calls(), desktop.extractionCalls()], counts);
  await desktop.capture('memory-sources-full-keyless-reopen');
});

test('memory sources: keyboard, composition, compact media, close focus, manual exclusion and disconnection freshness', async ({ desktop }) => {
  const { app, page } = await desktop.launch(); await learn(page, desktop.directory);
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  for (const width of [760, 900]) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setSize(width, width === 760 ? 560 : 700), width);
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
      await page.emulateMedia({ colorScheme: null, forcedColors: theme === 'dark' ? 'active' : 'none', reducedMotion: 'reduce' });
      await launcher(page).focus(); await page.keyboard.press('Enter');
      await expect(inspector(page).getByRole('heading', { name: 'Saved automatic sources', exact: true })).toBeFocused();
      await expect(excerpt(page)).toHaveText(ORIGINAL);
      await excerpt(page).focus(); await expect(excerpt(page)).toBeInViewport();
      expect(await excerpt(page).evaluate(element => ({ outline: getComputedStyle(element).outlineStyle, width: getComputedStyle(element).outlineWidth, scroll: getComputedStyle(element).scrollBehavior }))).toEqual({ outline: 'solid', width: '2px', scroll: 'auto' });
      await excerpt(page).dispatchEvent('compositionstart', { data: '中' });
      await excerpt(page).dispatchEvent('keydown', { key: 'Escape' });
      await expect(inspector(page)).toBeVisible();
      await excerpt(page).dispatchEvent('compositionend', { data: '中' });
      await excerpt(page).dispatchEvent('keydown', { key: 'Escape', isComposing: true });
      await excerpt(page).dispatchEvent('keydown', { key: 'Escape', keyCode: 229 });
      await expect(inspector(page)).toBeVisible();
      await excerpt(page).press('Escape'); await expect(inspector(page)).toHaveCount(0); await expect(launcher(page)).toBeFocused();
      await launcher(page).press('Space'); await expect(excerpt(page)).toHaveText(ORIGINAL);
      const close = page.getByRole('button', { name: 'Close source inspector', exact: true });
      await close.focus(); await expect(close).toBeInViewport({ ratio: 1 }); await close.press('Enter');
      await expect(launcher(page)).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  }
  await page.getByRole('button', { name: 'New memory', exact: true }).click();
  await page.getByLabel('Memory text', { exact: true }).fill('Manual source has no exact request');
  await page.getByRole('button', { name: 'Save memory', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Inspect automatic sources:/ })).toHaveCount(1);
  await launcher(page).click(); await expect(excerpt(page)).toHaveText(ORIGINAL);
  const counts = [desktop.calls(), desktop.extractionCalls()];
  const owner = Number(await readFile(join(desktop.directory, 'engine.lock/owner'), 'utf8')); process.kill(owner, 'SIGTERM');
  await expect(inspector(page)).toContainText('Engine disconnected');
  await expect(excerpt(page)).toHaveText(ORIGINAL);
  await page.getByRole('button', { name: 'Close source inspector', exact: true }).click();
  await launcher(page).click(); await expect(source(page)).toContainText('Source unavailable.');
  await expect(excerpt(page)).toHaveCount(0);
  const retry = page.getByRole('button', { name: 'Retry unavailable sources', exact: true });
  await retry.focus(); await retry.press('Enter'); await expect(source(page)).toContainText('Source unavailable.');
  await expect(retry).toBeFocused();
  expect([desktop.calls(), desktop.extractionCalls()]).toEqual(counts);
  await desktop.capture('memory-source-disconnected-truthful-retry');
});

test('memory sources: unrelated absent admission keeps original journal identity and explicit same-ID recovery', async ({ desktop }) => {
  let { page } = await desktop.launch(); await learn(page, desktop.directory); await create(page); await desktop.stop();
  ({ page } = await desktop.launch({ fault: 'before-admission' }));
  const b = await selected(page);
  await editor(page).fill('Retained unrelated source inspection submission'); await editor(page).press('Enter');
  await expect(page.getByRole('alert')).toContainText('Admission unknown');
  const path = join(desktop.directory, 'desktop-pending.json'); const journal = await readFile(path, 'utf8');
  const pending = JSON.parse(journal).submissions[0] as { conversationId: string; requestId: string; message: string };
  const counts = [desktop.calls(), desktop.extractionCalls()];
  await open(page); await quiet(page, () => [desktop.calls(), desktop.extractionCalls()], counts);
  expect(await readFile(path, 'utf8')).toBe(journal); expect(await selected(page)).toBe(b);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(editor(page)).toHaveValue(pending.message); await expect(editor(page)).toHaveAttribute('readonly', '');
  await desktop.stop(); ({ page } = await desktop.launch({ keyless: true }));
  await open(page); await expect(excerpt(page)).toHaveText(ORIGINAL);
  expect(await readFile(path, 'utf8')).toBe(journal);
  await desktop.stop(); ({ page } = await desktop.launch());
  await page.getByRole('button', { name: 'Retry admission', exact: true }).click();
  await expect(page.getByLabel('Wivyn response', { exact: true }).last()).toContainText(ANSWER);
  const saved = await page.evaluate(id => window.wivyn.getConversation(id), b);
  expect(saved.snapshot.requests.map(request => ({ requestId: request.requestId, message: request.message }))).toEqual([{ requestId: pending.requestId, message: pending.message }]);
  expect(pending.conversationId).toBe(b); expect(desktop.calls()).toBe(counts[0]! + 1);
  expect(desktop.extractionCalls()).toBe(counts[1]);
  await desktop.capture('memory-sources-preserved-admission-recovery');
});

test('memory sources: inspection keeps ongoing native work alive and switching conversations remounts closed', async ({ desktop }) => {
  const { page } = await desktop.launch(); await learn(page, desktop.directory); const b = await create(page);
  desktop.mode('partial'); await editor(page).fill('Ongoing independent native work'); await editor(page).press('Enter');
  await expect(page.locator('.conversation-content')).toContainText('Provisional fixture text');
  const counts = [desktop.calls(), desktop.extractionCalls()];
  await open(page); await quiet(page, () => [desktop.calls(), desktop.extractionCalls()], counts);
  expect(await selected(page)).toBe(b);
  desktop.releaseGeneration();
  await expect.poll(async () => (await page.evaluate(id => window.wivyn.getConversation(id), b)).snapshot.requests[0]?.outcome.status).toBe('answered');
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect.poll(() => selected(page)).not.toBe(b); await expect(inspector(page)).toHaveCount(0);
  await launcher(page).click(); await expect(excerpt(page)).toHaveText(ORIGINAL);
  expect([desktop.calls(), desktop.extractionCalls()]).toEqual(counts);
  await desktop.capture('memory-sources-independent-work-and-remount');
});
