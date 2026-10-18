import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, ANSWER } from './fixtures.js';
import type { Desktop } from './fixtures.js';

const NAME = 'owner-inspection';
const BODY = '当前指令 中文🙂\n<script>window.UNTRUSTED=true</script>\nhttps://example.invalid/no-navigation\n' + 'Long selectable instruction line '.repeat(80) + '\n' + 'Scrollable local instruction line\n'.repeat(150);
const header = `---\nname: ${NAME}\ndescription: Synthetic inspectable workflow\n---\n`;
const viewer = (page: Page) => page.getByRole('region', { name: 'Skill instructions', exact: true });
const body = (page: Page) => page.getByRole('region', { name: 'Local instruction body', exact: true });
const launcher = (page: Page) => page.getByRole('button', { name: `Inspect instructions: ${NAME}`, exact: true });
const checkbox = (page: Page) => page.getByRole('checkbox', { name: NAME, exact: true });
const editor = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
const selected = (page: Page) => page.evaluate(async () => (await window.wivyn.listConversations()).selectedConversationId!);
async function seed(desktop: Desktop) {
  const file = join(dirname(desktop.directory), 'skills', NAME, 'SKILL.md');
  await mkdir(dirname(file), { recursive: true }); await writeFile(file, (header + BODY).replace(/\n/g, '\r\n'));
  return file;
}
async function panel(page: Page) { await page.getByRole('button', { name: 'Skills & actions', exact: true }).click(); await expect(checkbox(page)).toBeVisible(); }
async function setEnabled(page: Page, enabled: boolean) {
  const skill = await page.evaluate(async name => (await window.wivyn.capabilities.skills()).skills.find(item => item.name === name), NAME);
  if (!skill) throw new Error('Synthetic inspection Skill is unavailable');
  expect(skill.enabled).toBe(!enabled);
  if (enabled) await expect(checkbox(page)).not.toBeChecked();
  else await expect(checkbox(page)).toBeChecked();
  // This controlled checkbox reflects committed Engine settings. Its click may
  // finish before the reply: perform exactly one mutation, then await authority.
  await checkbox(page).click();
  await expect.poll(() => page.evaluate(async id => (await window.wivyn.capabilities.skills()).skills.find(item => item.id === id)?.enabled, skill.id)).toBe(enabled);
  if (enabled) { await expect(checkbox(page)).toBeChecked(); await expect(launcher(page)).toBeEnabled(); }
  else { await expect(checkbox(page)).not.toBeChecked(); await expect(launcher(page)).toHaveCount(0); }
}
async function enable(page: Page) { await setEnabled(page, true); }
async function inspect(page: Page, expected = BODY) {
  await launcher(page).click(); await expect(body(page)).toBeVisible(); expect(await body(page).textContent()).toBe(expected);
}
async function quiet(page: Page, desktop: Desktop, counts: number[]) {
  // Several real metadata polls settle; no body-prefetch/model side effects are permitted.
  for (let i = 0; i < 4; i++) { await page.waitForTimeout(300); expect([desktop.calls(), desktop.extractionCalls()]).toEqual(counts); }
}

test('Skill inspection: persisted enablement, fixed private read, inert body, explicit retry and complete keyless restart', async ({ desktop }) => {
  await seed(desktop);
  let { page } = await desktop.launch({ skills: true }); await panel(page);
  await expect(checkbox(page)).not.toBeChecked(); await expect(launcher(page)).toHaveCount(0);
  await expect(page.getByText('Inspection requires existing enablement.', { exact: true })).toBeVisible();
  const skill = await page.evaluate(async () => (await window.wivyn.capabilities.skills()).skills[0]!);
  expect(await page.evaluate(id => window.wivyn.capabilities.readSkill(id).then(() => false, () => true), skill.id)).toBe(true);
  await enable(page);
  const counts = [desktop.calls(), desktop.extractionCalls()];
  const settings = await page.evaluate(() => window.wivyn.capabilities.skills());
  await inspect(page);
  const exact = await page.evaluate(id => window.wivyn.capabilities.readSkill(id), skill.id);
  expect(exact.instructions).toBe(BODY); expect(exact.skill.id).toBe(skill.id);
  for (const text of [NAME, skill.id, `${NAME}/SKILL.md`]) await expect(viewer(page)).toContainText(text);
  await expect(body(page).locator('script, a, img')).toHaveCount(0);
  expect(await body(page).evaluate(element => getComputedStyle(element).userSelect)).toBe('text');
  await body(page).evaluate(element => { element.scrollTop = 80; }); await body(page).focus();
  const top = await body(page).evaluate(element => element.scrollTop);
  await quiet(page, desktop, counts); await expect(body(page)).toBeFocused();
  expect(await body(page).evaluate(element => element.scrollTop)).toBe(top);
  await viewer(page).getByRole('button', { name: 'Retry instruction read', exact: true }).click();
  await expect(body(page)).toBeVisible(); expect(await body(page).textContent()).toBe(BODY);
  await viewer(page).getByRole('button', { name: 'Close instruction viewer', exact: true }).click();
  await expect(launcher(page)).toBeFocused(); await expect(viewer(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.wivyn.capabilities.skills())).toEqual(settings);
  await quiet(page, desktop, counts); await desktop.capture('skill-inspection-explicit-inert-read');
  await desktop.stop();
  ({ page } = await desktop.launch({ skills: true, keyless: true })); await panel(page);
  await expect(checkbox(page)).toBeChecked(); await expect(viewer(page)).toHaveCount(0);
  await inspect(page); await expect(viewer(page)).toContainText(skill.id);
  await quiet(page, desktop, counts); await desktop.capture('skill-inspection-full-keyless-reopen');
});

test('Skill inspection: actual file replacement clears old identity/body and requires fresh explicit enablement; disable clears/refuses reads', async ({ desktop }) => {
  const file = await seed(desktop); const { page } = await desktop.launch({ skills: true });
  await panel(page); await enable(page); await inspect(page);
  const old = await page.evaluate(async () => (await window.wivyn.capabilities.skills()).skills[0]!.id);
  await body(page).focus();
  await writeFile(file + '.new', header + 'Replacement instructions 中文😀'); await rename(file + '.new', file);
  await expect(checkbox(page)).not.toBeChecked(); await expect(viewer(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Back to conversation', exact: true })).toBeFocused();
  await expect(launcher(page)).toHaveCount(0);
  expect(await page.evaluate(id => window.wivyn.capabilities.readSkill(id).then(() => false, () => true), old)).toBe(true);
  const replacement = await page.evaluate(async () => (await window.wivyn.capabilities.skills()).skills[0]!.id);
  expect(replacement).not.toBe(old);
  await enable(page); await inspect(page, 'Replacement instructions 中文😀');
  await expect(viewer(page)).toContainText(replacement); await expect(viewer(page)).not.toContainText(old);
  await setEnabled(page, false); await expect(viewer(page)).toHaveCount(0); await expect(checkbox(page)).not.toBeChecked();
  expect(await page.evaluate(id => window.wivyn.capabilities.readSkill(id).then(() => false, () => true), replacement)).toBe(true);
  await desktop.capture('skill-inspection-replacement-disabled');
});

test('Skill inspection: keyboard, composition, focus, compact themes and disconnected last-read/unavailable retry', async ({ desktop }) => {
  await seed(desktop); const { app, page } = await desktop.launch({ skills: true }); await panel(page); await enable(page);
  for (const width of [760, 900]) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setSize(width, width === 760 ? 560 : 700), width);
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
      await page.emulateMedia({ colorScheme: null, forcedColors: theme === 'dark' ? 'active' : 'none', reducedMotion: 'reduce' });
      await launcher(page).focus(); await launcher(page).press('Enter');
      await expect(viewer(page).getByRole('heading', { name: 'Current local Skill instructions', exact: true })).toBeFocused();
      await body(page).focus(); await body(page).press('End'); await expect(body(page)).toBeInViewport();
      expect(await body(page).evaluate(element => ({ select: getComputedStyle(element).userSelect, wrap: getComputedStyle(element).whiteSpace, scroll: getComputedStyle(element).scrollBehavior }))).toEqual({ select: 'text', wrap: 'pre-wrap', scroll: 'auto' });
      await body(page).dispatchEvent('compositionstart', { data: '中' }); await body(page).dispatchEvent('keydown', { key: 'Escape' }); await expect(viewer(page)).toBeVisible();
      await body(page).dispatchEvent('compositionend', { data: '中' });
      await body(page).dispatchEvent('keydown', { key: 'Escape', isComposing: true }); await body(page).dispatchEvent('keydown', { key: 'Escape', keyCode: 229 }); await expect(viewer(page)).toBeVisible();
      await body(page).press('Escape'); await expect(viewer(page)).toHaveCount(0); await expect(launcher(page)).toBeFocused();
      await launcher(page).press('Space'); await expect(body(page)).toBeVisible();
      const close = viewer(page).getByRole('button', { name: 'Close instruction viewer', exact: true });
      await close.focus(); await expect(close).toBeInViewport({ ratio: 1 }); await close.press('Enter'); await expect(launcher(page)).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  }
  await inspect(page); const counts = [desktop.calls(), desktop.extractionCalls()];
  const owner = Number(await readFile(join(desktop.directory, 'engine.lock/owner'), 'utf8')); process.kill(owner, 'SIGTERM');
  await expect(viewer(page)).toContainText('Engine disconnected'); expect(await body(page).textContent()).toBe(BODY);
  const retry = viewer(page).getByRole('button', { name: 'Retry instruction read', exact: true });
  await retry.focus(); await retry.press('Enter'); await expect(viewer(page).getByRole('alert')).toContainText('Instructions unavailable');
  await expect(body(page)).toHaveCount(0); await expect(retry).toBeFocused();
  await viewer(page).getByRole('button', { name: 'Close instruction viewer', exact: true }).click();
  await launcher(page).click(); await expect(viewer(page).getByRole('alert')).toContainText('Instructions unavailable');
  expect([desktop.calls(), desktop.extractionCalls()]).toEqual(counts); await desktop.capture('skill-inspection-disconnected');
});

test('Skill inspection: chat draft, Find/reader, filter/pins and running native work keep their existing owners', async ({ desktop }) => {
  async function backToChat() {
    await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
    // The shell returns launcher focus in requestAnimationFrame. Let it settle before typing.
    await expect(page.getByRole('button', { name: 'Skills & actions', exact: true })).toBeFocused();
    await expect(page.getByRole('region', { name: 'Skills and file actions', exact: true })).toHaveCount(0);
  }
  await seed(desktop); const { page } = await desktop.launch({ skills: true });
  await panel(page); await enable(page); await backToChat();
  desktop.answer('Saved reading answer\n' + 'reader line\n'.repeat(100));
  await editor(page).fill('Synthetic reading question'); await editor(page).press('Enter');
  await expect(page.getByRole('list', { name: 'Conversation history' })).toContainText('Saved reading answer');
  const id = await selected(page);
  await page.getByRole('button', { name: 'Pin conversation', exact: true }).click(); await expect(page.getByRole('button', { name: 'Unpin conversation', exact: true })).toBeEnabled();
  await page.getByLabel('Filter conversations', { exact: true }).fill('Conversation');
  await page.getByRole('button', { name: 'Find in conversation', exact: true }).click(); await page.getByLabel('Find saved text', { exact: true }).fill('reader');
  const history = page.locator('.history-scroll'); await history.evaluate(element => { element.scrollTop = 45; }); const top = await history.evaluate(element => element.scrollTop);
  await editor(page).fill('Unsent draft 中文🙂'); const counts = [desktop.calls(), desktop.extractionCalls()];
  await panel(page); await inspect(page); await quiet(page, desktop, counts);
  await backToChat();
  await expect(editor(page)).toHaveValue('Unsent draft 中文🙂'); await expect(page.getByLabel('Find saved text', { exact: true })).toHaveValue('reader');
  expect(await history.evaluate(element => element.scrollTop)).toBe(top); expect(await selected(page)).toBe(id);
  await expect(page.getByLabel('Filter conversations', { exact: true })).toHaveValue('Conversation'); await expect(page.getByRole('button', { name: 'Unpin conversation', exact: true })).toBeEnabled();
  await panel(page); await expect(viewer(page)).toHaveCount(0); await backToChat();
  const heldMessage = 'Independent held work';
  const heldRequests = () => desktop.requests().filter(request => request.messages.filter(message => message.role === 'user').at(-1)?.content === heldMessage);
  expect(heldRequests()).toHaveLength(0);
  desktop.mode('partial'); await editor(page).fill(heldMessage); await editor(page).press('Enter');
  await expect.poll(() => heldRequests().length).toBe(1);
  await expect.poll(() => page.evaluate(async ({ id, message }) => (await window.wivyn.getConversation(id)).snapshot.requests.find(request => request.message === message)?.outcome.status, { id, message: heldMessage })).toBe('pending');
  const pending = (await page.evaluate(id => window.wivyn.getConversation(id), id)).snapshot.requests.find(request => request.message === heldMessage)!;
  await expect(page.getByLabel('Provisional assistant output')).toContainText('Provisional fixture text');
  const heldCounts = [desktop.calls(), desktop.extractionCalls()]; await panel(page); await inspect(page); await quiet(page, desktop, heldCounts);
  expect(await selected(page)).toBe(id); expect(heldRequests()).toHaveLength(1);
  desktop.releaseGeneration(); await backToChat();
  await expect(page.getByRole('list', { name: 'Conversation history' })).toContainText('Provisional fixture text — committed.');
  const completed = (await page.evaluate(id => window.wivyn.getConversation(id), id)).snapshot.requests.filter(request => request.message === heldMessage);
  expect(completed).toHaveLength(1); expect(completed[0]!.requestId).toBe(pending.requestId);
  expect(completed[0]!.outcome).toEqual({ status: 'answered', answer: 'Provisional fixture text — committed.' });
  expect(heldRequests()).toHaveLength(1);
  await desktop.capture('skill-inspection-keeps-chat-and-work');
});

test('Skill inspection: retained absent admission keeps original UUID/message through inspection and explicit same-ID recovery', async ({ desktop }) => {
  await seed(desktop); let { page } = await desktop.launch({ skills: true }); await panel(page); await enable(page); await desktop.stop();
  ({ page } = await desktop.launch({ skills: true, fault: 'before-admission' }));
  const id = await selected(page); await editor(page).fill('Unrelated retained instruction inspection submission'); await editor(page).press('Enter');
  await expect(page.getByRole('alert')).toContainText('Admission unknown');
  const path = join(desktop.directory, 'desktop-pending.json'), journal = await readFile(path, 'utf8');
  const pending = JSON.parse(journal).submissions[0] as { conversationId: string; requestId: string; message: string };
  const counts = [desktop.calls(), desktop.extractionCalls()]; await panel(page); await inspect(page); await quiet(page, desktop, counts);
  expect(await readFile(path, 'utf8')).toBe(journal); expect(await selected(page)).toBe(id);
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click(); await expect(editor(page)).toHaveValue(pending.message); await expect(editor(page)).toHaveAttribute('readonly', '');
  await desktop.stop(); ({ page } = await desktop.launch({ skills: true, keyless: true })); await panel(page); await inspect(page); expect(await readFile(path, 'utf8')).toBe(journal);
  await desktop.stop(); ({ page } = await desktop.launch({ skills: true })); await page.getByRole('button', { name: 'Retry admission', exact: true }).click();
  await expect(page.getByLabel('Wivyn response', { exact: true }).last()).toContainText(ANSWER);
  const saved = await page.evaluate(id => window.wivyn.getConversation(id), id);
  expect(saved.snapshot.requests.map(request => ({ requestId: request.requestId, message: request.message }))).toEqual([{ requestId: pending.requestId, message: pending.message }]);
  expect(pending.conversationId).toBe(id); expect(desktop.calls()).toBe(counts[0]! + 1); expect(desktop.extractionCalls()).toBe(counts[1]);
  await desktop.capture('skill-inspection-preserves-admission-recovery');
});
