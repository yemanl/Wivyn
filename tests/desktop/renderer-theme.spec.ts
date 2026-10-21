import { test, expect } from './fixtures.js';

// Genuine Engine/SQLite journey. These assertions supplement the existing
// workspace geometry/IME and transcript/result-Find preservation cases.
test('dark tokens: OS preferences, reading text, Find, panel inheritance and forced colors', async ({ desktop }) => {
  desktop.answer('Public theme fixture: echo echo 中文.');
  const { app, page } = await desktop.launch();
  const editor = page.getByRole('textbox', { name: 'Message', exact: true });
  await editor.fill('Public echo echo theme fixture.');
  await editor.press('Enter');
  await expect(page.locator('.assistant-message > p')).toHaveText('Public theme fixture: echo echo 中文.');
  await page.getByRole('button', { name: 'Find in conversation', exact: true }).click();
  await page.getByRole('textbox', { name: 'Find saved text', exact: true }).fill('echo');
  await expect(page.locator('.message mark')).toHaveCount(4);
  for (const width of [900, 760]) {
    await app.evaluate(({ BrowserWindow }, width) => {
      BrowserWindow.getAllWindows()[0]!.setSize(width, width === 900 ? 700 : 560);
    }, width);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    for (const preference of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, value) => { nativeTheme.themeSource = value; }, preference);
      await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(preference === 'dark');
      expect(await page.evaluate(() => {
        const root = getComputedStyle(document.documentElement);
        const user = getComputedStyle(document.querySelector('.user-message > p')!);
        const agent = getComputedStyle(document.querySelector('.assistant-message > p')!);
        const active = getComputedStyle(document.querySelector('.message mark[data-active="true"]')!);
        const other = getComputedStyle(document.querySelector('.message mark:not([data-active="true"])')!);
        return { scheme: root.colorScheme, background: root.backgroundColor,
          sharedSystemFont: user.fontFamily === agent.fontFamily && user.fontFamily.includes('PingFang SC'), sizes: [user.fontSize, agent.fontSize],
          leading: [user.lineHeight, agent.lineHeight], weights: [user.fontWeight, agent.fontWeight],
          text: [user.color, agent.color], marks: [other.backgroundColor, active.backgroundColor],
          activeOutline: active.outlineStyle };
      })).toMatchObject({ scheme: 'dark', background: 'rgb(13, 10, 19)',
        sharedSystemFont: true, sizes: ['15px', '15px'], leading: ['26.25px', '26.25px'], weights: ['400', '400'],
        text: ['rgb(185, 177, 198)', 'rgb(232, 227, 238)'],
        marks: ['rgb(207, 195, 238)', 'rgb(142, 125, 196)'], activeOutline: 'solid' });
      expect(await editor.evaluate(element => getComputedStyle(element).fontFamily)).toContain('PingFang SC');
      await expect(page.locator('.connection')).toBeInViewport({ ratio: 1 });
      await desktop.capture(`theme-find-${preference}-${width}`);
    }
  }
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await page.getByRole('textbox', { name: 'Find saved text', exact: true }).focus();
  expect(await page.locator('.message mark[data-active="true"]').evaluate(element => {
    const css = getComputedStyle(element);
    return { outline: css.outlineStyle, width: css.outlineWidth };
  })).toEqual({ outline: 'solid', width: '2px' });
  await desktop.capture('theme-find-forced-colors');
  await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' });
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await expect(page.locator('.memory-manager')).toBeVisible();
  expect(await page.locator('.memory-manager').evaluate(element => {
    const css = getComputedStyle(element); return { background: css.backgroundColor, text: css.color };
  })).toEqual({ background: 'rgb(13, 10, 19)', text: 'rgb(232, 227, 238)' });
  await desktop.capture('theme-memory-760');
  expect(desktop.calls()).toBe(1);
});
