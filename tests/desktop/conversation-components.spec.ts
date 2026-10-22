import { test, expect } from './fixtures.js';

const ANSWER = 'Plain saved answer 中文 <img src=x onerror="window.UNTRUSTED=true">\n' + 'A readable line with needle.\n'.repeat(40);

test('conversation components: native plain text, shared reading type, IME guard, tool traces and both desktop sizes', async ({ desktop }) => {
  desktop.answer(ANSWER);
  const { app, page } = await desktop.launch({ workspace: true });
  const editor = page.getByRole('textbox', { name: 'Message', exact: true });
  await editor.fill('Synthetic library conversation 中文');
  await editor.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await editor.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 });
  expect(desktop.calls()).toBe(0);
  await expect(editor).toHaveValue('Synthetic library conversation 中文');
  await editor.press('Enter');
  const user = page.getByRole('article', { name: 'Your message', exact: true }).first();
  const assistant = page.getByRole('article', { name: 'Wivyn response', exact: true }).first();
  await expect(assistant.locator(':scope > p')).toHaveText(ANSWER);
  await expect(assistant.locator('img')).toHaveCount(0);
  for (const article of [user, assistant]) {
    expect(await article.evaluate(element => ({ background: getComputedStyle(element).backgroundColor, radius: getComputedStyle(element).borderRadius }))).toEqual({ background: 'rgba(0, 0, 0, 0)', radius: '0px' });
    expect(await article.locator(':scope > p').evaluate(element => ({ size: getComputedStyle(element).fontSize, leading: getComputedStyle(element).lineHeight }))).toEqual({ size: '15px', leading: '26.25px' });
  }
  expect(await page.locator('.conversation-reading').evaluate(element => element.getBoundingClientRect().width)).toBeLessThanOrEqual(760);
  const history = page.getByRole('region', { name: 'Scrollable conversation', exact: true });
  await history.evaluate(element => { element.scrollTop = 80; element.dispatchEvent(new Event('scroll')); });
  const top = await history.evaluate(element => element.scrollTop);
  await editor.fill('A retained unsent draft');
  for (const size of [[900, 700], [760, 560]] as const) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size[0], size[1]), size);
    await expect(editor).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeInViewport();
    expect(await history.evaluate(element => element.scrollTop)).toBe(top);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await desktop.capture(`conversation-components-${size[0]}x${size[1]}`);
  }
  desktop.mode('tools');
  await editor.fill('Read the synthetic workspace report.'); await editor.press('Enter');
  await expect(page.getByRole('list', { name: 'Tool activity', exact: true })).toContainText('read_text_file: completed');
  await expect(page.locator('.activity-step').first()).toBeVisible();
  await expect(page.locator('.activity-status')).toContainText('Agent:');
  await page.getByRole('button', { name: 'Latest messages', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Tool activity', exact: true }).getByText('read_text_file: completed', { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.activity-status')).toBeInViewport({ ratio: 1 });
  await desktop.capture('conversation-components-real-tool-trace');
});
