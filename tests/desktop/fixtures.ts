import { assertNativeE2E } from '../../scripts/e2e-guard.mjs';
import { test as base, expect, _electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, access, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import type { WivynBridge } from '@wivyn/accord';
assertNativeE2E();
declare global { interface Window { wivyn: WivynBridge } }
const root = resolve(import.meta.dirname, '../..');
export const ANSWER = 'Deterministic Pi Durable answer.';
export const PARTIAL = 'Partial answer before stop.';
export type Desktop = {
  directory: string; modelBaseUrl: string; calls: () => number;
  /** The system prompt of every model request so far, in order. */
  prompts: () => string[];
  /** The Wivyn home Heartwood runs with; Vines go in its `extensions`. */
  home: string;
  /** How the offline provider replies: the fixed answer, a held partial stream, or an authentication failure. */
  mode(value: 'answer' | 'fail' | 'stall' | 'changes'): void;
  capture(name: string): Promise<void>;
  launch(options?: { keyless?: boolean }): Promise<{ app: ElectronApplication; page: Page }>;
  stop(via?: 'app' | 'window' | 'signal'): Promise<void>;
};
export const test = base.extend<{ desktop: Desktop }>({
  desktop: async ({}, use, info) => {
    const directory = await mkdtemp(join(tmpdir(), 'wivyn-electron-'));
    const data = join(directory, 'heartwood');
    let calls = 0;
    const prompts: string[] = [];
    let changeCalls = 0;
    let mode: 'answer' | 'fail' | 'stall' | 'changes' = 'answer';
    const server = createServer(async (request, response) => {
      if (request.url === '/v1/models' && request.headers.authorization === 'Bearer offline-fixture-key') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ data: [{ id: 'offline' }, { id: 'offline-second' }] })); return; }
      if (request.url !== '/v1/chat/completions' || request.headers.authorization !== 'Bearer offline-fixture-key') { response.writeHead(400); response.end(); return; }
      calls++;
      let body = '';
      for await (const chunk of request) body += chunk;
      const system = (JSON.parse(body) as { messages: { role: string; content: unknown }[] }).messages.find(message => message.role === 'system' || message.role === 'developer')?.content;
      prompts.push(typeof system === 'string' ? system : JSON.stringify(system ?? null));
      if (mode === 'fail') { response.writeHead(401); response.end(JSON.stringify({ error: { message: 'PRIVATE_PROVIDER_ERROR', type: 'authentication_error' } })); return; }
      const chunk = (delta: unknown, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      if (mode === 'stall') {
        // One content delta, then the stream stays open: the turn keeps working until stopped.
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.write(chunk({ role: 'assistant', content: PARTIAL }, null));
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (mode === 'changes' && changeCalls++ === 0) {
        response.end(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'durable_write', type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: join(directory, 'changed.txt'), content: 'Durable file content.\n' }) } }] }, null) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
        return;
      }
      response.end(chunk({ role: 'assistant', content: ANSWER }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture address required');
    let active: { app: ElectronApplication; page: Page; index: number } | undefined;
    let index = 0;
    const desktop: Desktop = {
      directory: data, home: join(directory, 'home'), modelBaseUrl: `http://127.0.0.1:${address.port}/v1`, calls: () => calls, prompts: () => [...prompts], mode: value => { mode = value; },
      async capture(name) {
        if (!active) throw new Error('A real Electron window is required');
        const path = info.outputPath(`${name}.png`);
        await active.page.screenshot({ path });
        await info.attach(name, { path, contentType: 'image/png' });
      },
      async launch({ keyless = false } = {}) {
        assertNativeE2E();
        if (active) throw new Error('Stop the previous desktop before launching');
        const env: Record<string, string> = {};
        for (const name of ['PATH', 'HOME', 'TMPDIR', 'DISPLAY', 'XAUTHORITY', 'LANG', 'SystemRoot']) if (process.env[name]) env[name] = process.env[name]!;
        Object.assign(env, { WIVYN_HOME: join(directory, 'home'), WIVYN_DATA_DIRECTORY: data, WIVYN_MODEL_ENABLED: keyless ? '0' : '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'offline-fixture-key' });
        // Conversations keep their default titles unless a test switches the title Vine on; a relaunch keeps the owner's switches.
        await mkdir(join(directory, 'home'), { recursive: true });
        await writeFile(join(directory, 'home', 'vines.json'), JSON.stringify({ off: ['title'] }), { flag: 'wx' }).catch(error => { if (error.code !== 'EEXIST') throw error; });
        const started = performance.now();
        const app = await _electron.launch({ chromiumSandbox: process.env.WIVYN_E2E_SANDBOX === '1', args: [join(root, 'apps/desktop/dist/main.js'), `--user-data-dir=${join(directory, 'chromium')}`], cwd: directory, env, timeout: 20_000 });
        let page: Page;
        try { page = await app.firstWindow(); } catch (error) { await app.close(); throw error; }
        active = { app, page, index: ++index };
        app.on('window', next => { if (active?.app === app && active.page.isClosed()) active.page = next; });
        await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light'; });
        await page.emulateMedia({ colorScheme: null });
        await app.context().tracing.start({ screenshots: true, snapshots: true });
        // Ready once the Engine's conversations are listed; a fresh install has none selected yet.
        await expect(page.locator('[data-sidebar=menu-button]', { hasText: 'Conversation' }).first()).toBeVisible();
        const metrics = await app.evaluate(({ app }) => ({ versions: process.versions, metrics: app.getAppMetrics().map(item => ({ type: item.type, name: item.name, pid: item.pid, memory: item.memory })) }));
        await info.attach(`boot-${index}.json`, { body: JSON.stringify({ launchToConversationMs: performance.now() - started, ...metrics }, null, 2), contentType: 'application/json' });
        return { app, page };
      },
      async stop(via = 'app') {
        if (!active) return;
        const current = active;
        active = undefined;
        let enginePid: number | undefined;
        try { enginePid = Number(await readFile(join(data, 'engine.lock/owner'), 'utf8')); } catch {}
        const pids = await current.app.evaluate(({ app }) => app.getAppMetrics().map(item => item.pid)).catch(() => [current.app.process().pid!]);
        if (enginePid) pids.push(enginePid);
        try {
        await current.page.screenshot({ path: info.outputPath(`window-${current.index}.png`) });
        await info.attach(`window-${current.index}`, { path: info.outputPath(`window-${current.index}.png`), contentType: 'image/png' });
        await current.app.context().tracing.stop({ path: info.outputPath(`trace-${current.index}.zip`) });
        await info.attach(`trace-${current.index}`, { path: info.outputPath(`trace-${current.index}.zip`), contentType: 'application/zip' });
        } finally {
          if (via !== 'app') {
            const closed = current.app.waitForEvent('close');
            if (via === 'window') await current.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
            else process.kill(current.app.process().pid!, 'SIGTERM');
            await closed;
          }
          await current.app.close();
        }
        await expect.poll(async () => { try { await access(join(data, 'engine.lock')); return true; } catch { return false; } }).toBe(false);
        for (const pid of new Set(pids)) await expect.poll(() => { try { process.kill(pid, 0); return true; } catch { return false; } }).toBe(false);
      },
    };
    try { await use(desktop); }
    finally {
      try { await desktop.stop(); }
      finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); await rm(directory, { recursive: true, force: true }); }
    }
  },
});
export { expect };

/** A Vine call from the window, through the real preload, Main and Heartwood. Resolves to the value or the failure code. */
export async function call<T = unknown>(page: Page, vine: string, method: string, input: unknown = {}): Promise<{ ok: true; value: T } | { ok: false; code: string }> {
  return page.evaluate(([v, m, i]) => window.wivyn.call(v, m, i).then(value => ({ ok: true as const, value: value as T }), (error: Error) => ({ ok: false as const, code: error.message })), [vine, method, input] as const);
}
/** The value of a call that must succeed. */
export async function value<T = unknown>(page: Page, vine: string, method: string, input: unknown = {}): Promise<T> {
  const reply = await call<T>(page, vine, method, input);
  if (!reply.ok) throw new Error(`${vine}.${method} failed: ${reply.code}`);
  return reply.value;
}
