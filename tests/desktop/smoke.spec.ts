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
  await page.getByRole('button', { name: '选择项目目录', exact: true }).click();
  expect(await page.evaluate(async () => (await window.wivyn.listConversations()).conversations[0]!.project)).toBeNull();
  const project = await app.evaluate(async ({ dialog, app }) => {
    const cwd = app.getPath('userData');
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [cwd] });
    return cwd;
  });
  await page.getByRole('button', { name: '选择项目目录', exact: true }).click();
  await expect.poll(() => page.evaluate(async () => (await window.wivyn.listConversations()).conversations[0]!.project?.cwd)).toBe(project);
  await expect(sidebar(page).getByRole('button', { name: 'chromium', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '移除项目目录', exact: true })).toBeVisible();
  await desktop.capture('conversation-project');
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  await expect(page.getByRole('button', { name: '选择项目目录', exact: true })).toContainText('chromium');
  await expect(sidebar(page).getByRole('button', { name: 'chromium', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '移除项目目录', exact: true }).click();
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
  const picker = page.getByRole('button', { name: '选择项目目录', exact: true });
  const remove = page.getByRole('button', { name: '移除项目目录', exact: true });
  await expect(picker).toBeEnabled();
  await picker.click();
  await expect(remove).toBeEnabled();
  await sendMessage(page, 'Synthetic stop diagnostic.');
  const stop = page.getByRole('button', { name: '停止', exact: true });
  await expect(page.locator('[data-prompt-mode=stop]')).toBeVisible();
  await expect(transcript(page).getByText(PARTIAL)).toBeVisible();
  await expect(picker).toBeDisabled();
  await expect(remove).toBeDisabled();
  await expect(page.getByRole('button', { name: /^项目目录：/ })).toBeDisabled();
  await stop.click();
  await expect(page.locator('[data-prompt-mode=send]')).toBeVisible();
  await expect(composer(page)).toHaveValue('');
  await expect(transcript(page).getByText(PARTIAL)).toBeVisible();
  await expect(transcript(page).getByText('已停止。你的消息已保存。')).toBeVisible();
  await expect(picker).toBeEnabled();
  await expect(remove).toBeEnabled();
  await desktop.capture('turn-stopped');
  expect(desktop.calls()).toBe(1);
});

test('conversations: create, rename, switch with separate drafts, archive', async ({ desktop }) => {
  const { page } = await desktop.launch();
  const title = page.getByRole('heading', { level: 1 });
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
  await sidebar(page).getByRole('button', { name: '已归档' }).click();
  await expect(activeRow(page)).toHaveText('Conversation');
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
    { link: '设置', heading: '设置', tabs: ['模型', 'Vines', 'Graft', '关于'] },
  ];
  for (const { link, heading, tabs } of panels) {
    await sidebar(page).getByRole('button', { name: link }).click();
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    for (const tab of tabs) {
      await page.getByRole('tab', { name: new RegExp(`^${tab}`) }).click();
      await expect(page.getByRole('tab', { name: new RegExp(`^${tab}`) })).toHaveAttribute('aria-selected', 'true');
      await desktop.capture(`panel-${heading}-${tab}`);
    }
    if (!tabs.length) await desktop.capture(`panel-${heading}`);
    await sidebar(page).getByRole('button', { name: 'Conversation', exact: true }).click();
    await expect(composer(page)).toHaveValue('Unsent draft');
  }
});

test('model Settings displays effective environment configuration and safely reuses its key', async ({ desktop }) => {
  const { page } = await desktop.launch();
  await sidebar(page).getByRole('button', { name: '设置', exact: true }).click();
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
  await sidebar(page).getByRole('button', { name: '设置', exact: true }).click();
  await page.getByLabel('Base URL', { exact: true }).fill(desktop.modelBaseUrl);
  await page.getByLabel('模型 ID', { exact: true }).fill('offline');
  await page.getByLabel('其他模型 ID', { exact: true }).fill('offline-second');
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
  await sidebar(page).getByRole('button', { name: 'Conversation', exact: true }).click();
  await composer(page).fill('Configured live through Settings');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(page.getByText(ANSWER, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '模型：offline', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '模型：offline', exact: true }).click();
  await page.getByRole('menuitem', { name: 'offline-second', exact: true }).click();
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
  await sidebar(page).getByRole('button', { name: '设置', exact: true }).click();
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
