import { test, expect } from './fixtures.js';

const sidebar = (page: import('@playwright/test').Page) => page.getByRole('complementary', { name: 'Conversations', exact: true });

test('desktop shell: keyboard and pointer resize, panel return, compact geometry and full restart', async ({ desktop }) => {
  desktop.answer('A real persisted answer in the redesigned desktop shell.');
  let { app, page } = await desktop.launch();
  const editor = () => page.getByRole('textbox', { name: 'Message', exact: true });
  await editor().fill('Synthetic shell conversation'); await editor().press('Enter');
  await expect(page.locator('.assistant-message > p')).toHaveText('A real persisted answer in the redesigned desktop shell.');
  await editor().fill('Unsent in-window draft');
  const handle = () => page.getByRole('separator', { name: 'Resize conversation sidebar', exact: true });
  const width = () => sidebar(page).evaluate(element => element.getBoundingClientRect().width);
  await expect(handle()).toBeVisible();
  const initial = await width();
  await handle().focus(); await handle().press('ArrowRight');
  await expect.poll(width).toBeGreaterThan(initial);
  const box = (await handle().boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down(); await page.mouse.move(box.x + 35, box.y + box.height / 2, { steps: 5 }); await page.mouse.up();
  const resized = await width();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('wivyn-desktop-layout')!).state.sidebarWidth)).toBe(Math.round(resized));
  for (const name of ['Memories', 'Skills & actions', 'Routines & inbox']) {
    const launcher = page.getByRole('button', { name, exact: true });
    await launcher.focus(); await launcher.press('Enter');
    await page.getByRole('button', { name: name === 'Memories' ? 'Back' : 'Back to conversation', exact: true }).click();
    await expect(launcher).toBeFocused(); await expect(editor()).toHaveValue('Unsent in-window draft');
  }
  for (const size of [[900, 700], [760, 560]] as const) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size[0], size[1]), size);
    await expect(editor()).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Routines & inbox', exact: true })).toBeInViewport();
    expect(await page.locator('.context-bar').evaluate(element => element.getBoundingClientRect().height)).toBe(54);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await desktop.capture(`shell-${size[0]}x${size[1]}`);
  }
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await handle().focus(); await handle().press('ArrowRight'); await expect(handle()).toBeFocused();
  expect(await handle().evaluate(element => getComputedStyle(element).outlineWidth)).toBe('2px');
  await desktop.capture('shell-forced-colors-keyboard-resize');
  await page.getByLabel('Conversation information', { exact: true }).click();
  await expect(page.getByText('History is stored locally and restored when you reopen Wivyn.', { exact: true })).toBeVisible();
  await expect(page.getByText('When you send a message using an online model, your message and conversation context may be sent to your configured model provider.', { exact: true })).toBeVisible();
  const savedWidth = await page.evaluate(() => JSON.parse(localStorage.getItem('wivyn-desktop-layout')!).state.sidebarWidth);
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await desktop.stop();
  ({ app, page } = await desktop.launch({ keyless: true }));
  await expect.poll(width).toBeCloseTo(savedWidth, 0);
  await expect(editor()).toBeVisible(); await expect(editor()).toHaveValue('');
  await expect(page.locator('.assistant-message > p')).toHaveText('A real persisted answer in the redesigned desktop shell.');
  expect(desktop.calls()).toBe(1);
});
