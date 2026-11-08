import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium, expect } from '@playwright/test';

test('an input method composing never opens the composer menu or chooses from it; what it commits does', async () => {
  const server = await createServer({ configFile: fileURLToPath(new URL('../../apps/pergola/vite.config.ts', import.meta.url)), root: fileURLToPath(new URL('../../apps/pergola', import.meta.url)), server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  const address = server.httpServer?.address();
  assert.ok(address && typeof address !== 'string');
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const browser = await chromium.launch({ ...(process.platform === 'darwin' && existsSync(chrome) ? { executablePath: chrome } : {}), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.addInitScript('window.__name = (value) => value');
    await page.goto(`http://127.0.0.1:${address.port}/preview/index.html?transcript=empty`);
    const input = page.getByRole('textbox', { name: '消息', exact: true });
    const menu = page.getByRole('listbox', { name: '建议' });
    await input.click();
    // The real input method path: Chromium's composition events, as a Chinese input method sends them.
    const ime = await page.context().newCDPSession(page);
    const compose = (text: string) => ime.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });

    await compose('＠words');
    await expect(input).toHaveValue('＠words');
    await page.waitForTimeout(400);
    await expect(menu).toHaveCount(0);
    await ime.send('Input.insertText', { text: '＠words' });
    await expect(menu.getByRole('option', { name: /words\.ts/ })).toBeVisible();

    // Composing in an open menu closes it, and Enter that confirms the composition neither chooses nor sends.
    await compose('ce');
    await expect(menu).toHaveCount(0);
    // The Enter an input method takes to confirm: keyCode 229, no character of its own.
    await ime.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 });
    await ime.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 });
    await ime.send('Input.insertText', { text: '测' });
    await expect(input).toHaveValue('＠words测');
    await expect(page.getByRole('button', { name: '发送', exact: true })).toBeEnabled();

    await input.fill('');
    await input.pressSequentially('@words');
    await expect(menu.getByRole('option').first()).toBeVisible();
    await input.press('ArrowDown');
    await input.press('Enter');
    await expect(input).toHaveValue('@src/words.test.ts ');
    await expect(menu).toHaveCount(0);
    await input.pressSequentially('/new');
    await page.waitForTimeout(400);
    await expect(menu, '/ opens the menu only at the start of the message').toHaveCount(0);
  } finally {
    await browser.close();
    await server.close();
  }
});
