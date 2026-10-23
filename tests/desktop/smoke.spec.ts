// Desktop smoke suite: the desktop security boundary. User journeys are added back as the
// Frontend v2 renderer rebuilds them (ADR-0011); detailed behaviour belongs in Engine/contract tests.
import { test, expect } from './fixtures.js';

test('security boundary: sandboxed renderer, narrow bridge, strict IPC and denied navigation', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  await expect(page.getByRole('status')).toContainText('No model configured');
  expect(await page.evaluate(() => ({ node: typeof (globalThis as any).require, process: typeof (globalThis as any).process, origin: location.href })))
    .toEqual({ node: 'undefined', process: 'undefined', origin: 'wivyn://app/index.html' });
  expect(await page.evaluate(() => Object.keys(window.wivyn).sort())).toEqual(['automaticMemory', 'capabilities', 'createConversation', 'desktopStatus', 'execution', 'getConversation', 'getHealth', 'listConversations', 'memory', 'pins', 'proactive', 'selectConversation', 'submitMessage', 'updateConversation']);
  expect(await app.evaluate(({ BrowserWindow }) => {
    const prefs = (BrowserWindow.getAllWindows()[0]!.webContents as unknown as { getLastWebPreferences(): Electron.WebPreferences }).getLastWebPreferences();
    return { nodeIntegration: prefs.nodeIntegration, contextIsolation: prefs.contextIsolation, sandbox: prefs.sandbox };
  })).toEqual({ nodeIntegration: false, contextIsolation: true, sandbox: true });
  // The Engine is reachable only through the private bridge, and the bridge validates every payload.
  expect(await page.evaluate(async () => { try { await fetch('http://127.0.0.1:4318/health'); return true; } catch { return false; } })).toBe(false);
  expect(await page.evaluate(async () => { try { await window.wivyn.submitMessage({ unexpected: true } as any); return 'accepted'; } catch { return 'rejected'; } })).toBe('rejected');
  expect(await page.evaluate(async () => {
    const read = window.wivyn.capabilities.readSkill as unknown as (...args: unknown[]) => Promise<unknown>;
    return Promise.all([[], ['../arbitrary'], ['a'.repeat(64), true]].map(args => read(...args).then(() => 'accepted', () => 'rejected')));
  })).toEqual(['rejected', 'rejected', 'rejected']);
  expect(await page.evaluate(() => window.open('https://example.com'))).toBeNull();
  await app.evaluate(({ BrowserWindow }) => {
    const result = { rejected: false };
    BrowserWindow.getAllWindows()[0]!.webContents.emit('will-navigate', { preventDefault() { result.rejected = true; } } as any, 'https://example.com');
    if (!result.rejected) throw new Error('Navigation not denied');
  });
  // A second window with the same preload is not a trusted sender.
  const extraWindow = app.waitForEvent('window');
  await app.evaluate(async ({ BrowserWindow }) => {
    const current = BrowserWindow.getAllWindows()[0]!;
    const prefs = (current.webContents as unknown as { getLastWebPreferences(): Electron.WebPreferences }).getLastWebPreferences();
    const extra = new BrowserWindow({ show: false, webPreferences: { preload: prefs.preload!, sandbox: true, contextIsolation: true, nodeIntegration: false, session: current.webContents.session } });
    await extra.loadURL('wivyn://app/index.html');
  });
  const untrusted = await extraWindow;
  expect(await untrusted.evaluate(async () => { try { await window.wivyn.getHealth(); return 'accepted'; } catch { return 'rejected'; } })).toBe('rejected');
  await untrusted.close();
  expect(desktop.calls()).toBe(0);
});
