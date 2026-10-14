import { test, expect } from './fixtures.js';

const RESPONSE = `A quieter workspace begins with a clear reading rhythm.

Keep the conversation continuous. Give the question a little weight, let the response breathe, and leave the editor within reach. Status belongs near the action it explains.

For this desktop study, the useful details are ordinary ones: a comfortable line length, visible keyboard focus, and a draft that stays intact when the connection is lost.

这是一段公开的测试文本，用来检查中英文换行与阅读间距。`;

test('workspace: native theme and real window sizes, keyboard editing and synthetic IME guard', async ({ desktop }) => {
  desktop.answer(RESPONSE);
  const { app, page } = await desktop.launch();
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light'; });
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(false);
  await desktop.capture('ready-light-900');
  const editor = page.getByRole('textbox', { name: 'Message', exact: true });
  await editor.focus();
  await expect(editor).toBeFocused();
  await editor.fill('Replace this draft');
  await editor.press('ControlOrMeta+A');
  await editor.press('Backspace');
  await editor.fill('How can a desktop conversation stay quiet and readable?');
  await editor.dispatchEvent('compositionstart', { data: '中' });
  await editor.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
  await editor.dispatchEvent('compositionend', { data: '中' });
  await editor.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 229 });
  expect(desktop.calls()).toBe(0);
  await expect(editor).toHaveValue('How can a desktop conversation stay quiet and readable?');
  await editor.press('Shift+Enter');
  await expect(editor).toHaveValue('How can a desktop conversation stay quiet and readable?\n');
  await editor.press('Tab');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeFocused();
  await editor.focus();
  await editor.press('Enter');
  await expect(page.getByRole('listitem')).toContainText(RESPONSE);
  await expect(editor).toHaveValue('');
  await desktop.capture('answered-light-900');
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark'; });
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true);
  await desktop.capture('answered-dark-900');
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(760, 560); });
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getSize())).toEqual([760, 560]);
  await expect(editor).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeInViewport();
  await desktop.capture('answered-dark-760');
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light'; });
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(false);
  await desktop.capture('answered-light-760');
  await page.getByLabel('Conversation information', { exact: true }).click();
  await expect(page.getByLabel('Conversation ID', { exact: true })).toBeVisible();
  await page.getByLabel('Conversation information', { exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(desktop.calls()).toBe(1);
});

test('workspace: independent long transcript, preserves reading position through polling and new answer', async ({ desktop }) => {
  desktop.answer(RESPONSE.repeat(4));
  const { app, page } = await desktop.launch();
  await app.evaluate(({ BrowserWindow, nativeTheme }) => { BrowserWindow.getAllWindows()[0]!.setSize(760, 560); nativeTheme.themeSource = 'light'; });
  const editor = page.getByRole('textbox', { name: 'Message', exact: true });
  const history = page.getByRole('region', { name: 'Scrollable conversation', exact: true });
  await editor.fill('Public long-reading fixture.\n' + 'A line to check wrapping and independent scrolling.\n'.repeat(24));
  await editor.press('Enter');
  await expect(page.getByRole('listitem')).toContainText(RESPONSE.repeat(4));
  await history.evaluate(element => { element.scrollTop = 0; element.dispatchEvent(new Event('scroll')); });
  await expect(page.getByRole('button', { name: 'Latest messages' })).toBeVisible();
  await editor.fill('Second public message, sent while reading the beginning.');
  await editor.press('Enter');
  await expect(page.getByRole('listitem')).toHaveCount(2);
  await expect(page.getByRole('listitem').last()).toContainText(RESPONSE.repeat(4));
  expect(await history.evaluate(element => element.scrollTop)).toBe(0);
  await expect(editor).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeInViewport();
  await desktop.capture('long-history-reading-760');
  await page.getByRole('button', { name: 'Latest messages' }).click();
  await expect.poll(() => history.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
  await expect(page.getByRole('button', { name: 'Latest messages' })).toHaveCount(0);
  // HTML-like provider content remains text, never executable markup.
  desktop.answer('<img src=x onerror="window.UNTRUSTED=true">');
  await editor.fill('Public text rendering fixture.');
  await editor.press('Enter');
  await expect(page.getByRole('listitem').last()).toContainText('<img src=x');
  await expect(page.getByRole('list').locator('img')).toHaveCount(0);
});

test('workspace: reduced motion and forced color keyboard focus remain visible', async ({ desktop }) => {
  const { page } = await desktop.launch();
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  const editor = page.getByRole('textbox', { name: 'Message', exact: true });
  await editor.focus();
  await expect(editor).toBeFocused();
  expect(await editor.evaluate(element => { const style = getComputedStyle(element.closest('form')!); return { style: style.outlineStyle, width: style.outlineWidth }; })).toEqual({ style: 'solid', width: '2px' });
  await editor.fill('Public high contrast fixture.');
  await editor.press('Tab');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeFocused();
  await desktop.capture('forced-colors-focus');
});
