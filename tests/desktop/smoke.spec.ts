// Desktop smoke suite: the few journeys whose failure would mean the product is unsafe or broken
// (ADR-0010). Detailed behaviour belongs in Engine/contract tests and the design preview.
import type { Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect, ANSWER, PARTIAL } from './fixtures.js';

const composer = (page: Page) => page.getByRole('textbox', { name: '消息', exact: true });
const send = (page: Page) => page.getByRole('button', { name: '发送', exact: true });
const transcript = (page: Page) => page.getByRole('region', { name: '消息阅读区' });
const sidebar = (page: Page) => page.locator('[data-sidebar=sidebar]');
const projectChip = (page: Page) => page.getByRole('button', { name: /^(没有项目目录|项目目录：)/ });
async function projectAction(page: Page, name: string) {
  if (name === '选择项目目录') await projectChip(page).click();
  else await page.getByRole('button', { name, exact: true }).click();
}
async function openSettings(page: Page) {
  await sidebar(page).getByRole('button', { name: 'Wivyn 菜单', exact: true }).click();
  await page.getByRole('menuitem', { name: '设置', exact: true }).click();
}
async function returnToWorkspace(page: Page) {
  await sidebar(page).getByRole('button', { name: '返回 Wivyn', exact: true }).click();
}
/** Every conversation starts titled "Conversation"; the selected one is the active sidebar row. */
const activeRow = (page: Page) => sidebar(page).locator('[data-sidebar=menu-item]').filter({ has: page.locator('[data-sidebar=menu-button][data-active=true]') });
const rowMenu = async (page: Page, row: ReturnType<Page['locator']>, item: string) => {
  await row.locator('[data-sidebar=menu-action]').click();
  await page.getByRole('menuitem', { name: item }).click();
};

async function sendMessage(page: Page, text: string) {
  await composer(page).fill(text);
  await send(page).click();
}

test('window default fits the real workArea and normal bounds survive close, quit and offscreen restart', async ({ desktop }) => {
  let { app, page } = await desktop.launch({ keyless: true });
  const initial = await app.evaluate(({ BrowserWindow, screen }) => ({ bounds: BrowserWindow.getAllWindows()[0]!.getBounds(), area: screen.getPrimaryDisplay().workArea }));
  const width = Math.min(1440, initial.area.width - 48);
  const height = Math.min(900, initial.area.height - 48);
  expect(initial.bounds).toEqual({ x: initial.area.x + Math.floor((initial.area.width - width) / 2), y: initial.area.y + Math.floor((initial.area.height - height) / 2), width, height });
  const resized = { x: initial.area.x + 50, y: initial.area.y + 60, width: 1000, height: 720 };
  await app.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()[0]!.setBounds(bounds), resized);
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getNormalBounds())).toEqual(resized);
  await desktop.stop('window');
  expect(JSON.parse(await readFile(join(desktop.directory, 'desktop-window-state.json'), 'utf8'))).toEqual({ schemaVersion: 1, bounds: resized });
  ({ app, page } = await desktop.launch({ keyless: true }));
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBounds())).toEqual(resized);
  await expect(composer(page)).toBeVisible();
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getMinimumSize())).toEqual([Math.min(900, initial.area.width), Math.min(600, initial.area.height)]);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setBounds({ width: 900, height: 600 }));
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => { const { width, height } = BrowserWindow.getAllWindows()[0]!.getBounds(); return { width, height }; })).toEqual({ width: 900, height: 600 });
  await expect(composer(page)).toBeInViewport();
  await desktop.capture('window-minimum-900x600');
  await desktop.stop();
  await writeFile(join(desktop.directory, 'desktop-window-state.json'), JSON.stringify({ schemaVersion: 1, bounds: { x: 50000, y: 50000, width: 4000, height: 3000 } }));
  ({ app } = await desktop.launch({ keyless: true }));
  const fitted = await app.evaluate(({ BrowserWindow, screen }) => ({ bounds: BrowserWindow.getAllWindows()[0]!.getBounds(), area: screen.getPrimaryDisplay().workArea }));
  expect(fitted.bounds.x).toBe(fitted.area.x);
  expect(fitted.bounds.y).toBe(fitted.area.y);
  expect(fitted.bounds.width).toBeGreaterThanOrEqual(fitted.area.width - 1);
  expect(fitted.bounds.width).toBeLessThanOrEqual(fitted.area.width);
  expect(fitted.bounds.height).toBeGreaterThanOrEqual(fitted.area.height - 1);
  expect(fitted.bounds.height).toBeLessThanOrEqual(fitted.area.height);
  expect(desktop.calls()).toBe(0);
});

test('saved undersized bounds at the workArea edge expand without going offscreen', async ({ desktop }) => {
  let { app } = await desktop.launch({ keyless: true });
  const area = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
  await desktop.stop();
  const saved = { x: area.x + area.width - 800, y: area.y + area.height - 500, width: 800, height: 500 };
  await writeFile(join(desktop.directory, 'desktop-window-state.json'), JSON.stringify({ schemaVersion: 1, bounds: saved }));
  ({ app } = await desktop.launch({ keyless: true }));
  const check = async () => {
    const bounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBounds());
    expect(bounds.width).toBeGreaterThanOrEqual(Math.min(900, area.width));
    expect(bounds.height).toBeGreaterThanOrEqual(Math.min(600, area.height));
    expect(bounds.x).toBeGreaterThanOrEqual(area.x);
    expect(bounds.y).toBeGreaterThanOrEqual(area.y);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(area.x + area.width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(area.y + area.height);
  };
  await check();
  await app.evaluate(({ BrowserWindow }, saved) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    window.setMinimumSize(0, 0);
    window.setBounds(saved);
  }, saved);
  await expect(check).toPass();
  await desktop.capture('window-small-saved-edge-restored');
  expect(desktop.calls()).toBe(0);
});

test('real desktop layouts keep the composer visible at supported window sizes', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  const area = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
  for (const [width, height] of [[1440, 900], [1280, 800], [900, 600]]) {
    if (area.width < width! || area.height < height!) continue;
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setContentSize(size.width, size.height), { width: width!, height: height! });
    await expect.poll(() => page.evaluate(() => ({ width: innerWidth, height: innerHeight }))).toEqual({ width, height });
    await expect(composer(page)).toBeInViewport();
    await desktop.capture(`real-window-${width}x${height}`);
  }
});

test('window adapts to simulated OS display removal and workArea change events', async ({ desktop }) => {
  const { app } = await desktop.launch({ keyless: true });
  // Only OS display discovery/events are simulated. The Main listener and BrowserWindow are real.
  const corrected = await app.evaluate(({ BrowserWindow, screen }) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    const original = screen.getPrimaryDisplay();
    const area = { x: 0, y: 0, width: 1100, height: 800 };
    screen.getAllDisplays = () => [{ ...original, workArea: area }];
    screen.getPrimaryDisplay = () => ({ ...original, workArea: area });
    screen.emit('display-removed', {}, original);
    screen.emit('display-metrics-changed', {}, original, ['workArea']);
    return window.getBounds();
  });
  expect(corrected.width).toBeLessThanOrEqual(1100);
  expect(corrected.height).toBeLessThanOrEqual(800);
  expect(corrected.x).toBeGreaterThanOrEqual(0);
  expect(corrected.y).toBeGreaterThanOrEqual(0);
  expect(corrected.x + corrected.width).toBeLessThanOrEqual(1100);
  expect(corrected.y + corrected.height).toBeLessThanOrEqual(800);
  expect(desktop.calls()).toBe(0);
});

test('security boundary: sandboxed renderer, narrow bridge, strict IPC and denied navigation', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  await expect(composer(page)).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: '配置模型后才能发送。' })).toBeVisible();
  await composer(page).fill('Not sent without a model.');
  await expect(send(page)).toBeDisabled();
  expect(await page.evaluate(() => ({ node: typeof (globalThis as any).require, process: typeof (globalThis as any).process, origin: location.href })))
    .toEqual({ node: 'undefined', process: 'undefined', origin: 'wivyn://app/index.html' });
  expect(await page.evaluate(() => Object.keys(window.wivyn).sort())).toEqual(['answerAsk', 'automaticMemory', 'cancelTurn', 'capabilities', 'chooseConversationProject', 'composer', 'createConversation', 'desktopStatus', 'execution', 'getConversation', 'getHealth', 'listConversations', 'memory', 'openLink', 'pins', 'proactive', 'selectConversation', 'settings', 'submitMessage', 'updateConversation']);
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
  // Links leave the window only through Main, which refuses other schemes and files that do not exist.
  expect(await page.evaluate(() => Promise.all(['javascript:alert(1)', 'missing-file.ts'].map(target => window.wivyn.openLink(target).then(() => 'opened', (error: Error) => error.message)))))
    .toEqual(['invalid_link', 'file_unavailable']);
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

test('project picker cancel, grouping, native persistence and keyless restart', async ({ desktop }) => {
  let { app, page } = await desktop.launch({ keyless: true });
  await expect(composer(page)).toBeVisible();
  await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }); });
  await projectAction(page, '选择项目目录');
  expect(await page.evaluate(async () => (await window.wivyn.listConversations()).conversations[0]!.project)).toBeNull();
  const project = await app.evaluate(async ({ dialog, app }) => {
    const cwd = app.getPath('userData');
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [cwd] });
    return cwd;
  });
  await projectAction(page, '选择项目目录');
  await expect.poll(() => page.evaluate(async () => (await window.wivyn.listConversations()).conversations[0]!.project?.cwd)).toBe(project);
  await expect(sidebar(page).getByRole('button', { name: 'chromium', exact: true })).toBeVisible();
  await expect(projectChip(page)).toHaveAccessibleName(/^项目目录：/);
  await desktop.capture('conversation-project');
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  await expect(projectChip(page)).toContainText('chromium');
  await expect(sidebar(page).getByRole('button', { name: 'chromium', exact: true })).toBeVisible();
  await projectAction(page, '移除项目目录');
  await expect(sidebar(page).getByRole('button', { name: '日常', exact: true })).toBeVisible();
  expect(desktop.calls()).toBe(0);
});

test('a sent message is answered once and survives a full quit', async ({ desktop }) => {
  let { page } = await desktop.launch();
  await expect(composer(page)).toBeVisible();
  const initial = await page.evaluate(() => window.wivyn.listConversations());
  expect(initial.selectedConversationId).not.toBeNull();
  expect(JSON.parse(await readFile(join(desktop.directory, 'desktop-selection.json'), 'utf8')))
    .toEqual({ schemaVersion: 1, conversationId: initial.selectedConversationId });
  await sendMessage(page, 'Synthetic desktop durability diagnostic.');
  await expect(transcript(page).getByText(ANSWER, { exact: true })).toHaveCount(1);
  await expect(composer(page)).toHaveValue('');
  await desktop.capture('conversation-answered');
  await desktop.stop('window');
  // The selection is saved too, so the relaunched window opens on the same conversation.
  ({ page } = await desktop.launch({ keyless: true }));
  expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(initial.selectedConversationId);
  await expect(transcript(page).getByRole('region', { name: '一轮对话' })).toHaveCount(1);
  await expect(transcript(page)).toContainText('Synthetic desktop durability diagnostic.');
  await expect(transcript(page).getByText(ANSWER, { exact: true })).toHaveCount(1);
  expect(desktop.calls()).toBe(1);
});

test('a real file change opens its durable diff after a full quit', async ({ desktop }) => {
  desktop.mode('changes');
  let { page } = await desktop.launch();
  await sendMessage(page, 'Synthetic durable file change.');
  const summary = () => page.getByRole('region', { name: '本轮改动', exact: true });
  await expect(summary()).toContainText('1 个文件');
  await summary().getByRole('button', { name: /查看 diff/ }).click();
  await expect(summary().getByText('Durable file content.', { exact: true })).toBeVisible();
  await desktop.capture('turn-changes-open');
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  await expect(summary()).toContainText('changed.txt');
  await summary().getByRole('button', { name: /查看 diff/ }).click();
  await expect(summary().getByText('Durable file content.', { exact: true })).toBeVisible();
  expect(desktop.calls()).toBe(2);
  await desktop.capture('turn-changes-reopened');
});

test('startup replaces a saved ID missing from the Engine registry', async ({ desktop }) => {
  let { page } = await desktop.launch({ keyless: true });
  await expect(composer(page)).toBeVisible();
  const initial = await page.evaluate(() => window.wivyn.listConversations());
  await desktop.stop();
  await writeFile(join(desktop.directory, 'desktop-selection.json'), JSON.stringify({ schemaVersion: 1, conversationId: '00000000-0000-4000-8000-000000000099' }));
  ({ page } = await desktop.launch({ keyless: true }));
  await expect(composer(page)).toBeVisible();
  expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(initial.selectedConversationId);
  expect(JSON.parse(await readFile(join(desktop.directory, 'desktop-selection.json'), 'utf8')).conversationId).toBe(initial.selectedConversationId);
  expect(desktop.calls()).toBe(0);
});

test('provider failure is shown and does not invent an answer', async ({ desktop }) => {
  desktop.mode('fail');
  const { page } = await desktop.launch();
  await expect(composer(page)).toBeVisible();
  await sendMessage(page, 'Synthetic provider failure.');
  await expect(transcript(page).getByRole('status')).toContainText('回答失败');
  await expect(transcript(page)).toContainText('Synthetic provider failure.');
  await expect(transcript(page)).not.toContainText(ANSWER);
  await expect(transcript(page)).not.toContainText('PRIVATE_PROVIDER_ERROR');
});

test('stop cancels a working turn, keeps the saved message and the generated partial', async ({ desktop }) => {
  desktop.mode('stall');
  const { app, page } = await desktop.launch();
  await expect(composer(page)).toBeVisible();
  await app.evaluate(({ dialog, app }) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [app.getPath('userData')] }); });
  const picker = projectChip(page);
  await expect(picker).toBeEnabled();
  await projectAction(page, '选择项目目录');
  await expect(picker).toHaveAccessibleName(/^项目目录：/);
  await sendMessage(page, 'Synthetic stop diagnostic.');
  const stop = page.getByRole('button', { name: '停止', exact: true });
  await expect(page.locator('[data-prompt-mode=stop]')).toBeVisible();
  await expect(transcript(page).getByText(PARTIAL)).toBeVisible();
  await expect(picker).toBeDisabled();
  await expect(page.getByRole('button', { name: /^项目目录：/ })).toBeDisabled();
  await stop.click();
  await expect(page.locator('[data-prompt-mode=send]')).toBeVisible();
  await expect(composer(page)).toHaveValue('');
  await expect(transcript(page).getByText(PARTIAL)).toBeVisible();
  await expect(transcript(page).getByText('已停止。你的消息已保存。')).toBeVisible();
  await expect(picker).toBeEnabled();
  await desktop.capture('turn-stopped');
  expect(desktop.calls()).toBe(1);
});

test('conversations: create, rename, switch with separate drafts, archive', async ({ desktop }) => {
  const { page } = await desktop.launch();
  // The open conversation's title is its tab's name (WIVYN-51).
  const title = page.getByRole('tab', { selected: true });
  await expect(composer(page)).toBeVisible();
  await composer(page).fill('A draft');
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  await expect(sidebar(page).locator('[data-sidebar=menu-button]', { hasText: 'Conversation' })).toHaveCount(2);
  await expect(composer(page)).toHaveValue('');

  await rowMenu(page, activeRow(page), '重命名');
  await page.getByRole('textbox', { name: '对话标题' }).fill('B renamed');
  await page.getByRole('textbox', { name: '对话标题' }).press('Enter');
  await expect(title).toHaveText('B renamed');
  await composer(page).fill('B draft');

  await sidebar(page).getByRole('button', { name: 'Conversation', exact: true }).click();
  await expect(title).toHaveText('Conversation');
  await expect(composer(page)).toHaveValue('A draft');
  await sidebar(page).getByRole('button', { name: 'B renamed', exact: true }).click();
  await expect(composer(page)).toHaveValue('B draft');

  await sidebar(page).getByRole('button', { name: 'Conversation', exact: true }).click();
  await expect(title).toHaveText('Conversation');
  await rowMenu(page, activeRow(page), '归档');
  await openSettings(page);
  await sidebar(page).getByRole('button', { name: '归档', exact: true }).click();
  await page.getByRole('button', { name: '查看 Conversation', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '对话已归档' })).toBeVisible();
  await expect(composer(page)).toBeDisabled();
  await desktop.capture('conversations-archived');
});

test('every panel opens and returns to the conversation with its draft', async ({ desktop }) => {
  const { page } = await desktop.launch();
  await expect(composer(page)).toBeVisible();
  await composer(page).fill('Unsent draft');
  const panels = [
    { link: 'Hiraeth', heading: 'Hiraeth', tabs: [] },
    { link: '设置', heading: '设置', tabs: ['模型', '外观', 'Vines', 'Graft', '归档', '关于'] },
  ];
  for (const { link, heading, tabs } of panels) {
    if (link === '设置') await openSettings(page);
    else await sidebar(page).getByRole('button', { name: link }).click();
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    for (const tab of tabs) {
      const category = sidebar(page).getByRole('button', { name: tab, exact: true });
      await category.click();
      await expect(category).toHaveAttribute('data-active', 'true');
      await desktop.capture(`panel-${heading}-${tab}`);
    }
    if (!tabs.length) await desktop.capture(`panel-${heading}`);
    if (link === '设置') await returnToWorkspace(page);
    await sidebar(page).getByRole('button', { name: 'Conversation', exact: true }).click();
    await expect(composer(page)).toHaveValue('Unsent draft');
  }
});

test('model Settings displays effective environment configuration and safely reuses its key', async ({ desktop }) => {
  const { page } = await desktop.launch();
  await openSettings(page);
  await expect(page.getByLabel('当前生效配置')).toContainText('环境变量 / .env');
  await expect(page.getByLabel('Base URL', { exact: true })).toHaveValue(desktop.modelBaseUrl);
  await expect(page.getByLabel('API Key', { exact: true })).toHaveValue('');
  await page.getByRole('button', { name: '获取模型', exact: true }).click();
  await expect(page.getByText('已发现 2 个模型，可选择或手动填写。')).toBeVisible();
  await page.getByLabel('Base URL', { exact: true }).fill(`${desktop.modelBaseUrl}/other`);
  await expect(page.getByRole('button', { name: '测试连接', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: '保存模型', exact: true })).toBeDisabled();
  await page.getByLabel('Base URL', { exact: true }).fill(desktop.modelBaseUrl);
  await page.getByRole('button', { name: '测试连接', exact: true }).click();
  await expect(page.getByText('连接成功，所选模型已返回有效回复。草稿尚未保存。')).toBeVisible();
  await page.getByRole('button', { name: '保存模型', exact: true }).click();
  await expect(page.getByLabel('当前生效配置')).toContainText('~/.wivyn/config.json');
  await desktop.capture('settings-environment-reuse');
});

test('model Settings saves a write-only key, enables sending live and survives a keyless relaunch', async ({ desktop }) => {
  let { page } = await desktop.launch({ keyless: true });
  await openSettings(page);
  await page.getByLabel('Base URL', { exact: true }).fill(desktop.modelBaseUrl);
  await page.getByLabel('模型 ID', { exact: true }).fill('offline');
  await page.getByLabel('添加其他模型 ID', { exact: true }).fill('offline-second');
  await page.getByRole('button', { name: '添加模型', exact: true }).click();
  await page.getByLabel('API Key', { exact: true }).fill('offline-fixture-key');
  await page.getByRole('button', { name: '获取模型', exact: true }).click();
  await expect(page.getByText('已发现 2 个模型，可选择或手动填写。')).toBeVisible();
  await page.getByRole('combobox', { name: '选择发现的模型' }).click();
  await page.getByRole('option', { name: 'offline', exact: true }).click();
  await page.getByRole('button', { name: '测试连接', exact: true }).click();
  await expect(page.getByText('连接成功，所选模型已返回有效回复。草稿尚未保存。')).toBeVisible();
  expect((await page.evaluate(() => window.wivyn.settings.get())).modelSource).toBe('none');
  await page.getByRole('button', { name: '保存模型', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '模型配置已保存并立即应用' })).toBeVisible();
  await expect(page.getByLabel('API Key', { exact: true })).toHaveValue('');
  const saved = await page.evaluate(() => window.wivyn.settings.get());
  expect(JSON.stringify(saved)).not.toContain('offline-fixture-key');
  expect(saved.modelSource).toBe('file');
  await expect(page.getByLabel('当前生效配置')).toContainText('~/.wivyn/config.json');
  await returnToWorkspace(page);
  await sidebar(page).getByRole('button', { name: 'Conversation', exact: true }).click();
  await composer(page).fill('Configured live through Settings');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(page.getByText(ANSWER, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '模型：offline', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '模型：offline', exact: true }).click();
  await page.getByRole('menuitem', { name: /^offline-second/ }).click();
  await expect(page.getByRole('button', { name: '模型：offline-second', exact: true })).toBeVisible();
  const conversations = await page.evaluate(() => window.wivyn.listConversations());
  const firstId = conversations.selectedConversationId!;
  const second = await page.evaluate(async () => window.wivyn.createConversation(crypto.randomUUID()));
  expect((await page.evaluate(id => window.wivyn.composer.get(id), second.conversationId)).current).toBe('offline');
  expect((await page.evaluate(id => window.wivyn.composer.get(id), firstId)).current).toBe('offline-second');
  await expect(page.getByLabel(/上下文已用/)).toBeVisible();
  await desktop.capture('settings-model-live');
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  await openSettings(page);
  await expect(page.getByLabel('模型 ID', { exact: true })).toHaveValue('offline');
  await expect(page.getByLabel('API Key', { exact: true })).toHaveValue('');
  expect((await page.evaluate(() => window.wivyn.getHealth())).agent).toBe('ready');
  expect((await page.evaluate(id => window.wivyn.composer.get(id), firstId)).current).toBe('offline-second');
  expect((await page.evaluate(id => window.wivyn.composer.get(id), second.conversationId)).current).toBe('offline');
});

test('a manual memory is saved and survives a full quit', async ({ desktop }) => {
  const text = 'Prefers a slow travel pace. 每天最多两处景点。';
  let { page } = await desktop.launch();
  await sidebar(page).getByRole('button', { name: 'Hiraeth', exact: true }).click();
  await page.getByRole('button', { name: '新记忆', exact: true }).click();
  await page.getByLabel('记忆内容', { exact: true }).fill(text);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText(text).first()).toBeVisible();
  await desktop.stop('window');
  ({ page } = await desktop.launch({ keyless: true }));
  await sidebar(page).getByRole('button', { name: 'Hiraeth', exact: true }).click();
  await expect(page.getByText(text).first()).toBeVisible();
  expect(desktop.calls()).toBe(0);
});
