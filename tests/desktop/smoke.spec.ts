// Desktop smoke suite: the few journeys whose failure would mean the product is unsafe or broken.
// Detailed behaviour belongs in Engine/contract unit tests, not here.
import { test, expect, ANSWER } from './fixtures.js';

const editor = { name: 'Message', exact: true } as const;

test('security boundary: sandboxed renderer, narrow bridge, strict IPC and denied navigation', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  await expect(page.locator('.connection[role=status]')).toContainText('Model not configured');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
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

test('a sent message is answered once and survives a full quit', async ({ desktop }) => {
  let { page } = await desktop.launch();
  const id = await page.getByLabel('Conversation ID').textContent();
  await page.getByRole('textbox', editor).fill('Synthetic desktop durability diagnostic.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Conversation history' })).toContainText(ANSWER);
  await expect(page.getByRole('textbox', editor)).toHaveValue('');
  await desktop.capture('conversation-answered');
  await desktop.stop('window');
  ({ page } = await desktop.launch({ keyless: true }));
  await expect(page.getByLabel('Conversation ID')).toHaveText(id!);
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('list', { name: 'Conversation history' })).toContainText(ANSWER);
  expect(desktop.calls()).toBe(1);
});

test('provider failure is shown and does not invent an answer', async ({ desktop }) => {
  desktop.mode('fail');
  const { page } = await desktop.launch();
  await page.getByRole('textbox', editor).fill('Synthetic provider failure.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Conversation history' })).toContainText('Provider failed');
  await expect(page.getByRole('list', { name: 'Conversation history' })).not.toContainText(ANSWER);
});

test('conversations: create, rename, switch with separate drafts, archive', async ({ desktop }) => {
  const { page } = await desktop.launch();
  const a = await page.getByLabel('Conversation ID').textContent();
  await page.getByRole('textbox', editor).fill('A draft');
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect(page.getByLabel('Conversation ID')).not.toHaveText(a!);
  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  await page.getByRole('textbox', { name: 'Conversation title' }).fill('B renamed');
  await page.getByRole('button', { name: 'Save title' }).click();
  await expect(page.getByLabel('Current conversation', { exact: true })).toHaveText('B renamed');
  await expect(page.getByRole('textbox', editor)).toHaveValue('');
  await page.getByRole('navigation', { name: 'Saved conversations' }).getByRole('button', { name: 'Conversation', exact: true }).click();
  await expect(page.getByLabel('Conversation ID')).toHaveText(a!);
  await expect(page.getByRole('textbox', editor)).toHaveValue('A draft');
  await page.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Saved conversations' })).toContainText('(archived)');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
});

test('every panel opens, returns focus and keeps the conversation draft', async ({ desktop }) => {
  const { page } = await desktop.launch();
  await page.getByRole('textbox', editor).fill('Unsent draft');
  for (const [name, back] of [['Memories', 'Back'], ['Skills & actions', 'Back to conversation'], ['Routines & inbox', 'Back to conversation']] as const) {
    const launcher = page.getByRole('button', { name, exact: true });
    await launcher.click();
    if (name === 'Routines & inbox') {
      for (const view of ['Inbox', 'Routines', 'Tasks', 'Settings']) {
        await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: view, exact: true }).click();
        await desktop.capture(`panel-${view.toLowerCase()}`);
      }
    } else await desktop.capture(`panel-${name.split(' ')[0]!.toLowerCase()}`);
    await page.getByRole('button', { name: back, exact: true }).click();
    await expect(launcher).toBeFocused();
    await expect(page.getByRole('textbox', editor)).toHaveValue('Unsent draft');
  }
});

test('a manual memory is saved and survives a full quit', async ({ desktop }) => {
  const text = 'Prefers a slow travel pace. 每天最多两处景点。';
  let { page } = await desktop.launch();
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await page.getByRole('button', { name: 'New memory', exact: true }).click();
  await page.getByLabel('Memory text', { exact: true }).fill(text);
  await page.getByRole('button', { name: 'Save memory', exact: true }).click();
  await expect(page.getByRole('button', { name: `Edit memory: ${text}` })).toBeVisible();
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await expect(page.getByRole('button', { name: `Edit memory: ${text}` })).toBeVisible();
});
