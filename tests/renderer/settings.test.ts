import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';

test('real Settings sections reconcile a completed save and discard stale draft probes', async () => {
  const bundle = await build({
    stdin: { contents: `
      import React, { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { SettingsPage } from './SettingsPage';
      import { WorkspaceProvider } from '../app-shell/workspace';
      const workspace = { readiness: { status: 'loading' }, writable: true, conversations: { list: { status: 'loading' }, setArchived: async () => {} }, openConversation: () => {} };
      const initial = {
        modelSource: 'environment',
        model: {
          providers: [{ id: 'fixture', name: 'fixture', baseUrl: 'http://127.0.0.1:1/v1', enabled: true, configured: true, models: [{ id: 'old', contextWindow: 32_768, maxTokens: 4_096, reasoning: false }] }],
          defaultModel: { provider: 'fixture', modelId: 'old' },
          compaction: { enabled: true, thresholdPercent: 85 },
          configured: true,
        },
        skills: [],
        vines: [],
      };
      let value = initial;
      const pending = {};
      window.fixture = {
        pending,
        complete(action, result) { pending[action].resolve(result); delete pending[action]; },
        fail(action) { pending[action].reject(new Error('auth')); delete pending[action]; },
        saved: () => value,
      };
      const defer = action => new Promise((resolve, reject) => { pending[action] = { resolve, reject }; });
      const handlers = {
        models: {
          settings: async () => structuredClone({ model: value.model, modelSource: value.modelSource }),
          save: async input => {
          await defer('save');
          value = {
            ...value,
            modelSource: 'file',
            model: {
              providers: input.providers.map(({ apiKey, ...p }) => ({ ...p, configured: true })),
              defaultModel: input.defaultModel,
              compaction: input.compaction,
              configured: true,
            },
          };
            return structuredClone({ model: value.model, modelSource: value.modelSource });
          },
          discover: () => defer('discover'),
          test: () => defer('test').then(() => null),
        },
        graft: { list: async () => value.skills },
        mcp: { list: async () => [] },
        trellis: { vines: async () => value.vines },
      };
      window.wivyn = { call: async (vine, method, input) => handlers[vine][method](input), on: () => () => {} };
      const root = createRoot(document.getElementById('root'));
      function Host() {
        const [section, setSection] = useState('model');
        const [active, setActive] = useState(true);
        window.fixture.hide = () => setActive(false);
        window.fixture.show = () => setActive(true);
        return <><nav>{['model', 'vines', 'graft'].map((id, i) => <button key={id} onClick={() => setSection(id)}>{['模型', 'Vines', 'Graft'][i]}</button>)}</nav><div hidden={!active}><WorkspaceProvider value={workspace}><SettingsPage active={active} section={section} /></WorkspaceProvider></div></>;
      }
      window.fixture.mount = () => root.render(<Host />);
      window.fixture.leave = () => root.render(<p>Conversation</p>);
      window.fixture.mount();
    `, resolveDir: fileURLToPath(new URL('../../apps/pergola/src/settings', import.meta.url)), sourcefile: 'settings-regression.tsx', loader: 'tsx' },
    bundle: true, write: false, format: 'iife', platform: 'browser', conditions: ['development'],
    tsconfig: fileURLToPath(new URL('../../apps/pergola/tsconfig.json', import.meta.url)),
    define: { 'process.env.NODE_ENV': '"development"' },
  });
  const script = bundle.outputFiles[0]?.text;
  assert.ok(script);
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', request.url === '/app.js' ? 'application/javascript; charset=utf-8' : 'text/html; charset=utf-8');
    response.end(request.url === '/app.js' ? script : '<div id="root"></div><script src="/app.js"></script>');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const browser = await chromium.launch({ ...(process.platform === 'darwin' && existsSync(chrome) ? { executablePath: chrome } : {}), headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${address.port}`);
    const model = page.getByLabel('模型 ID', { exact: true });
    const key = page.getByLabel('API Key', { exact: true });
    const effective = page.getByLabel('当前生效配置');
    const invoke = async (method: string, ...args: unknown[]) => page.evaluate(({ method, args }) => Reflect.get(Reflect.get(window, 'fixture'), method)(...args), { method, args });
    const pending = (action: string) => expect.poll(() => page.evaluate(action => Object.hasOwn(Reflect.get(window, 'fixture').pending, action), action)).toBe(true);
    const flush = () => page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await expect(model).toHaveValue('old');
    await model.fill('saved-across-tabs');
    await key.fill('synthetic-write-only-key');
    await page.getByRole('button', { name: '保存模型', exact: true }).click();
    await pending('save');
    await page.getByRole('button', { name: 'Vines', exact: true }).click();
    await expect(model).not.toBeVisible();
    await invoke('complete', 'save');
    await expect.poll(async () => (await invoke('saved')).model.defaultModel.modelId).toBe('saved-across-tabs');
    await page.getByRole('button', { name: '模型', exact: true }).click();
    await expect(effective).toContainText('~/.wivyn/config.json');
    await expect(model).toHaveValue('saved-across-tabs');
    await expect(key).toHaveValue('');
    assert.ok(!JSON.stringify(await invoke('saved')).includes('synthetic-write-only-key'));

    await page.getByRole('button', { name: '获取模型', exact: true }).click();
    await pending('discover');
    await model.fill('newer-draft');
    await invoke('complete', 'discover', ['obsolete-model']);
    await flush();
    await expect(page.getByRole('combobox')).toHaveCount(0);
    await expect(model).toHaveValue('newer-draft');
    await page.getByRole('button', { name: '测试连接', exact: true }).click();
    await pending('test');
    await model.fill('latest-draft');
    await invoke('fail', 'test');
    await flush();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(model).toHaveValue('latest-draft');

    await page.getByRole('button', { name: '获取模型', exact: true }).click();
    await pending('discover');
    await page.getByRole('button', { name: 'Graft', exact: true }).click();
    await expect(model).not.toBeVisible();
    await page.getByRole('button', { name: '模型', exact: true }).click();
    await invoke('complete', 'discover', ['unmounted-model']);
    await flush();
    await expect(page.getByRole('combobox')).toHaveCount(0);
    await expect(model).toHaveValue('latest-draft');

    await page.getByRole('button', { name: '获取模型', exact: true }).click();
    await pending('discover');
    await invoke('hide');
    await expect(model).not.toBeVisible();
    await invoke('complete', 'discover', ['hidden-model']);
    await invoke('show');
    await expect(page.getByRole('combobox')).toHaveCount(0);
    await expect(model).toHaveValue('latest-draft');

    await model.fill('saved-in-place');
    await key.fill('another-synthetic-key');
    await page.getByRole('button', { name: '保存模型', exact: true }).click();
    await pending('save');
    await invoke('complete', 'save');
    await expect(page.getByRole('status')).toContainText('模型配置已保存并立即应用');
    await expect(key).toHaveValue('');
    await expect(effective).toContainText('saved-in-place');

    await model.fill('saved-while-hidden');
    await key.fill('hidden-synthetic-key');
    await page.getByRole('button', { name: '保存模型', exact: true }).click();
    await pending('save');
    await invoke('hide');
    await invoke('complete', 'save');
    await expect.poll(async () => (await invoke('saved')).model.defaultModel.modelId).toBe('saved-while-hidden');
    await invoke('show');
    await expect(key).toHaveValue('');
    await expect(effective).toContainText('saved-while-hidden');

    await model.fill('saved-outside-settings');
    await page.getByRole('button', { name: '保存模型', exact: true }).click();
    await pending('save');
    await invoke('leave');
    await expect(model).not.toBeVisible();
    await invoke('complete', 'save');
    await expect.poll(async () => (await invoke('saved')).model.defaultModel.modelId).toBe('saved-outside-settings');
    await invoke('mount');
    await expect(model).toHaveValue('saved-outside-settings');
    await expect(key).toHaveValue('');
    await expect(effective).toContainText('~/.wivyn/config.json');
  } finally {
    await browser.close();
    await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
  }
});
