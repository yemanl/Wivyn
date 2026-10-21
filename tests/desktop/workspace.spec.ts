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
  await expect(page.getByLabel('Current conversation', { exact: true })).toHaveText('Conversation');
  await expect(page.getByLabel('Current conversation', { exact: true })).toHaveCount(1);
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
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText(RESPONSE);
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
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText(RESPONSE.repeat(4));
  await history.evaluate(element => { element.scrollTop = 0; element.dispatchEvent(new Event('scroll')); });
  await expect(page.getByRole('button', { name: 'Latest messages' })).toBeVisible();
  await history.evaluate(element => { element.scrollTop = 120; element.dispatchEvent(new Event('scroll')); });
  await editor.fill('Public expanded draft.\n'.repeat(50));
  expect(await history.evaluate(element => element.scrollTop)).toBe(120);
  await expect(page.locator('.connection[role=status]')).toBeInViewport({ ratio: 1 });
  await desktop.capture('refined-history-expanded-light-760');
  await editor.fill('Second public message, sent while reading the beginning.');
  await editor.press('Enter');
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toHaveCount(2);
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem').last()).toContainText(RESPONSE.repeat(4));
  expect(await history.evaluate(element => element.scrollTop)).toBe(120);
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
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem').last()).toContainText('<img src=x');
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

test('refinement: client geometry, single focus, privacy, bounded growth and real multiline paste', async ({ desktop }, info) => {
  desktop.answer(RESPONSE);
  const { app, page } = await desktop.launch();
  const editor = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const history = page.getByRole('region', { name: 'Scrollable conversation', exact: true });
  const measurements = [];
  for (const state of ['empty', 'answered']) {
    for (const size of [900, 760]) {
      await app.evaluate(({ BrowserWindow }, width) => { BrowserWindow.getAllWindows()[0]!.setSize(width, width === 900 ? 700 : 560); }, size);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(size);
      for (const theme of ['light', 'dark'] as const) {
        await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
        await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark');
        // Native OS preferences still toggle; Wivyn's dark presentation does not.
        expect(await page.evaluate(() => {
          const root = getComputedStyle(document.documentElement);
          return { scheme: root.colorScheme, background: root.backgroundColor,
            foreground: root.color, font: root.fontFamily };
        })).toMatchObject({ scheme: 'dark', background: 'rgb(13, 10, 19)', foreground: 'rgb(232, 227, 238)' });
        await editor.focus();
        await expect(editor).toBeFocused();
        const geometry = await page.evaluate(() => {
          const height = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().height;
          const form = getComputedStyle(document.querySelector('.composer')!);
          return { clientHeight: innerHeight, history: height('.history-scroll'), footer: height('.writing-dock'), editor: height('textarea'), border: form.borderColor, divider: form.getPropertyValue('--divider').trim(), outline: form.outlineWidth, outlineColor: form.outlineColor, ring: form.getPropertyValue('--ring').trim(), textareaOutline: getComputedStyle(document.querySelector('textarea')!).outlineStyle };
        });
        measurements.push({ state, size, theme, ...geometry });
        expect(geometry.history / geometry.clientHeight).toBeGreaterThanOrEqual(.58);
        expect(geometry.footer / geometry.clientHeight).toBeLessThanOrEqual(.32);
        expect(geometry.editor).toBeLessThanOrEqual(56);
        expect(geometry.outline).toBe('2px');
        expect(geometry.textareaOutline).toBe('none');
        expect(await editor.evaluate(element => {
          const form = element.closest('form')!;
          const style = getComputedStyle(form);
          const probe = document.createElement('span'); form.append(probe);
          probe.style.color = 'var(--divider)'; const divider = getComputedStyle(probe).color;
          probe.style.color = 'var(--ring)'; const ring = getComputedStyle(probe).color;
          probe.remove(); return { border: style.borderColor === divider, outline: style.outlineColor === ring };
        })).toEqual({ border: true, outline: true });
        await desktop.capture(`refined-${state}-${theme}-${size}-focused`);
        await history.focus();
        await expect(history).toBeFocused();
        expect(await editor.evaluate(element => getComputedStyle(element.closest('form')!).outlineStyle)).toBe('none');
        await history.evaluate(element => (element as HTMLElement).blur());
        await desktop.capture(`refined-${state}-${theme}-${size}-unfocused`);
      }
    }
    if (state === 'empty') {
      await editor.fill('How can a desktop conversation stay quiet and readable?');
      await editor.press('Enter');
      await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText(RESPONSE);
    }
  }
  await info.attach('refinement-geometry.json', { body: JSON.stringify(measurements, null, 2), contentType: 'application/json' });
  await page.getByLabel('Conversation information', { exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Conversation ID', { exact: true })).toBeVisible();
  await expect(page.getByText('History is stored locally and restored when you reopen Wivyn.')).toBeVisible();
  await expect(page.getByText('When you send a message using an online model, your message and conversation context may be sent to your configured model provider.')).toBeVisible();
  await desktop.capture('refined-info-dark-760');
  await page.keyboard.press('Enter');
  const initial = (await editor.boundingBox())!.height;
  const multiline = 'Public pasted line one.\nPublic pasted line two.\nPublic pasted line three.\nPublic pasted line four.';
  await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), multiline);
  await editor.focus();
  await editor.press('ControlOrMeta+V');
  await expect(editor).toHaveValue(multiline);
  expect((await editor.boundingBox())!.height).toBeGreaterThan(initial);
  await app.evaluate(({ clipboard }) => clipboard.writeText('Public long draft line.\n'.repeat(200)));
  await editor.press('ControlOrMeta+A');
  await editor.press('ControlOrMeta+V');
  await expect.poll(() => editor.inputValue().then(value => value.length)).toBe(4000);
  await editor.press('End');
  await editor.press('x');
  expect((await editor.inputValue()).length).toBe(4000);
  const bounds = await editor.evaluate(element => ({ height: element.getBoundingClientRect().height, scroll: element.scrollHeight, cap: parseFloat(getComputedStyle(element).maxHeight) }));
  expect(bounds.height).toBeLessThanOrEqual(bounds.cap);
  expect(bounds.scroll).toBeGreaterThan(bounds.height);
  await expect(send).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.connection[role=status]')).toBeInViewport({ ratio: 1 });
  await desktop.capture('refined-long-draft-dark-760');
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light'; });
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(false);
  await desktop.capture('refined-long-draft-light-760');
  await editor.fill('');
  expect((await editor.boundingBox())!.height).toBe(initial);
  expect(desktop.calls()).toBe(1);
  await app.evaluate(({ clipboard }) => clipboard.clear());
});
