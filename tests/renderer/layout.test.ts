import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium, expect } from '@playwright/test';

const evidence = process.env.WIVYN_RENDERER_EVIDENCE;

test('workspace survives settings, archive restores project and pin, composer docks without replacing its input', async () => {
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
    await expect(page.getByRole('textbox', { name: '消息', exact: true })).toBeVisible();
    const selected = await page.evaluate(async () => {
      const world = Reflect.get(window, 'wivyn');
      const list = await world.listConversations();
      const id = list.selectedConversationId;
      await world.updateConversation({ action: 'project', conversationId: id, cwd: '/fixture/Wivyn' });
      await world.pins.set({ conversationId: id, pinned: true });
      world.chooseConversationProject = async (conversationId: string) => world.updateConversation({ action: 'project', conversationId, cwd: '/fixture/Selected' });
      world.composer = { get: async () => ({ models: [], current: null, context: null }) };
      return { id, title: list.conversations.find((item: { conversationId: string }) => item.conversationId === id).title };
    });
    const input = page.getByRole('textbox', { name: '消息', exact: true });
    await expect(page.getByRole('button', { name: '移除项目目录', exact: true })).toBeVisible();
    await input.fill('保留工作草稿');
    await input.evaluate(node => Reflect.set(window, 'originalInput', node));
    const enterSettings = async () => {
      await page.getByRole('button', { name: 'Wivyn 菜单', exact: true }).click();
      await page.getByRole('menuitem', { name: '设置', exact: true }).click();
    };
    const capture = async (name: string) => { if (evidence) { mkdirSync(evidence, { recursive: true }); await page.screenshot({ path: `${evidence}/${name}.png` }); } };
    for (const [width, height] of [[1440, 900], [1280, 800]]) {
      await page.setViewportSize({ width: width!, height: height! });
      const bounds = await page.locator('main').boundingBox();
      assert.deepEqual(bounds, { x: 240, y: 44, width: width! - 248, height: height! - 72 });
      const composer = await page.getByRole('form', { name: '发送消息' }).boundingBox();
      assert.equal(composer?.width, 720);
      assert.equal(composer!.x + composer!.width / 2, bounds!.x + bounds!.width / 2);
      await capture(`after-empty-${width}`);
    }
    await page.setViewportSize({ width: 900, height: 600 });
    await expect(input).toBeInViewport();
    const minimumForm = await page.getByRole('form', { name: '发送消息' }).boundingBox();
    assert.ok(minimumForm && minimumForm.x >= 240 && minimumForm.x + minimumForm.width <= 892 && minimumForm.y >= 44 && minimumForm.y + minimumForm.height <= 572);
    await capture('after-empty-900x600');
    await enterSettings();
    await expect(page.getByLabel('模型 ID', { exact: true })).toBeVisible();
    await capture('after-settings-900x600');
    await page.getByRole('button', { name: '返回 Wivyn', exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 900 });
    await enterSettings();
    // Settings categories are a list, not tabs; the conversation tabs in the title strip sit outside the card.
    await expect(page.locator('[data-slot=sidebar-inset]').getByRole('tab')).toHaveCount(0);
    await page.getByLabel('模型 ID', { exact: true }).fill('unsaved-model');
    await page.getByRole('button', { name: 'Vines', exact: true }).click();
    await page.getByRole('button', { name: '模型', exact: true }).click();
    await expect(page.getByLabel('模型 ID', { exact: true })).toHaveValue('unsaved-model');
    await capture('after-settings-1440');
    await page.setViewportSize({ width: 1280, height: 800 });
    await capture('after-settings-1280');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: '返回 Wivyn', exact: true }).click();
    await expect(input).toHaveValue('保留工作草稿');
    assert.equal(await input.evaluate(node => node === Reflect.get(window, 'originalInput')), true);
    await enterSettings();
    await expect(page.getByLabel('模型 ID', { exact: true })).toHaveValue('unsaved-model');
    await page.evaluate(async id => { await Reflect.get(window, 'wivyn').updateConversation({ action: 'archive', conversationId: id, archived: true }); }, selected.id);
    await page.getByRole('button', { name: '归档', exact: true }).click();
    await expect(page.getByRole('button', { name: `查看 ${selected.title}`, exact: true })).toBeVisible();
    await capture('after-archive-1440');
    await page.setViewportSize({ width: 1280, height: 800 });
    await capture('after-archive-1280');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: `查看 ${selected.title}`, exact: true }).click();
    await expect(input).toHaveValue('保留工作草稿');
    await expect(input).toBeDisabled();
    await enterSettings();
    await page.getByRole('button', { name: '归档', exact: true }).click();
    await page.getByRole('button', { name: `恢复 ${selected.title}`, exact: true }).click();
    await expect(page.getByRole('button', { name: `恢复 ${selected.title}`, exact: true })).toHaveCount(0);
    const restored = await page.evaluate(async id => {
      const world = Reflect.get(window, 'wivyn');
      return { item: (await world.listConversations()).conversations.find((item: { conversationId: string }) => item.conversationId === id), pins: await world.pins.read() };
    }, selected.id);
    assert.equal(restored.item.archived, false);
    assert.equal(restored.item.project.cwd, '/fixture/Wivyn');
    assert.ok(restored.pins.conversationIds.includes(selected.id));
    await page.getByRole('button', { name: '返回 Wivyn', exact: true }).click();
    await expect(input).toBeEnabled();
    await page.getByRole('button', { name: '移除项目目录', exact: true }).click();
    await expect(page.getByRole('button', { name: '移除项目目录', exact: true })).toHaveCount(0);
    assert.equal(await page.evaluate(async id => (await Reflect.get(window, 'wivyn').listConversations()).conversations.find((item: { conversationId: string }) => item.conversationId === id).project, selected.id), null);
    await page.getByRole('button', { name: '没有项目目录', exact: true }).click();
    await expect(page.getByRole('button', { name: '项目目录：/fixture/Selected', exact: true })).toBeVisible();
    assert.equal(await page.evaluate(async id => (await Reflect.get(window, 'wivyn').listConversations()).conversations.find((item: { conversationId: string }) => item.conversationId === id).project.cwd, selected.id), '/fixture/Selected');
    await input.dispatchEvent('compositionstart');
    await input.press('Enter');
    await expect(page.locator('[data-conversation-layout]')).toHaveAttribute('data-conversation-layout', 'empty');
    await expect(input).toHaveValue('保留工作草稿\n');
    await input.dispatchEvent('compositionend');
    await input.press('Enter');
    await expect(page.locator('[data-conversation-layout]')).toHaveAttribute('data-conversation-layout', 'docked');
    assert.equal(await input.evaluate(node => node === Reflect.get(window, 'originalInput')), true);
    await expect(page.getByRole('button', { name: '项目目录：/fixture/Selected', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: '移除项目目录', exact: true })).toBeDisabled();
    await capture('after-sending-1440');
    const frames = await page.evaluate(async () => {
      const trigger = document.querySelector<HTMLButtonElement>('[data-sidebar="trigger"]')!;
      const main = document.querySelector('main')!;
      const samples: { ms: number; left: number }[] = [];
      const start = performance.now();
      trigger.click();
      let reversed = false;
      await new Promise<void>(done => {
        function sample() {
          const ms = performance.now() - start;
          samples.push({ ms, left: main.getBoundingClientRect().left });
          if (ms > 90 && !reversed) { reversed = true; trigger.click(); }
          if (ms < 450) requestAnimationFrame(sample); else done();
        }
        requestAnimationFrame(sample);
      });
      return samples;
    });
    assert.ok(frames.some(frame => frame.left > 8 && frame.left < 240));
    assert.equal(frames.at(-1)?.left, 240);
    if (evidence) writeFileSync(`${evidence}/animation-retarget.json`, JSON.stringify(frames, null, 2));
    await page.getByRole('button', { name: '切换侧栏', exact: true }).click();
    await page.mouse.move(700, 30);
    await expect.poll(async () => (await page.locator('main').boundingBox())?.x).toBe(8);
    await capture('after-collapsed-1440');
    await page.setViewportSize({ width: 1280, height: 800 });
    await capture('after-collapsed-1280');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.mouse.move(1, 200);
    await expect(page.getByRole('button', { name: 'Wivyn 菜单', exact: true })).toBeInViewport();
    await page.mouse.move(700, 30);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByRole('button', { name: '切换侧栏', exact: true }).click();
    await expect.poll(async () => (await page.locator('main').boundingBox())?.x).toBe(240);
    assert.equal(await page.locator('[data-slot="sidebar-gap"]').evaluate(node => getComputedStyle(node).transitionProperty), 'none');
    await page.goto(`http://127.0.0.1:${address.port}/preview/index.html?transcript=long`);
    const reading = page.getByRole('region', { name: '消息阅读区', exact: true });
    await expect.poll(() => reading.evaluate(node => node.scrollHeight - node.clientHeight)).toBeGreaterThan(400);
    await reading.hover();
    await page.mouse.wheel(0, -800);
    await page.waitForTimeout(300);
    const readingTop = await reading.evaluate(node => node.scrollTop);
    assert.ok(readingTop > 0);
    assert.ok(await reading.evaluate(node => node.scrollTop < node.scrollHeight - node.clientHeight - 100));
    await enterSettings();
    await page.getByRole('button', { name: '返回 Wivyn', exact: true }).click();
    await expect.poll(() => reading.evaluate(node => node.scrollTop)).toBe(readingTop);
    await page.getByRole('button', { name: 'Hiraeth', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Hiraeth', exact: true })).toBeVisible();
    await enterSettings();
    await page.getByRole('button', { name: '返回 Wivyn', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Hiraeth', exact: true })).toBeVisible();
    for (const [scenario, message] of [['transcript=empty&agent=not_configured', '配置模型后才能发送。'], ['transcript=empty&engine=down', 'Heartwood 未连接，暂时不能发送。'], ['transcript=error', '暂时无法读取对话，正在重试。']]) {
      await page.goto(`http://127.0.0.1:${address.port}/preview/index.html?${scenario}`);
      await expect(page.getByText(message!, { exact: true })).toBeVisible();
      await capture(`state-${scenario!.includes('agent=') ? 'no-model' : scenario!.includes('engine=') ? 'offline' : 'read-error'}-1440`);
    }
  } finally {
    await browser.close();
    await server.close();
  }
});
