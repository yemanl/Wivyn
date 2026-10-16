import { assertNativeE2E } from '../../scripts/e2e-guard.mjs';
import { test as base, expect, _electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, access, mkdir, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { openAgent as openLegacyAgent } from '../../apps/engine/src/fixtures/legacy-agent.js';
import { providerFromEnvironment } from '../../apps/engine/src/provider.js';
import { SubmissionSchema } from '@wivyn/contracts';
import { randomUUID } from 'node:crypto';
import type { DesktopBridge, Submission } from '@wivyn/contracts';
assertNativeE2E();
declare global { interface Window { wivyn: DesktopBridge } }
const root = resolve(import.meta.dirname, '../..');
export const ANSWER = 'Deterministic Pi Durable answer.';
export type Desktop = {
  directory: string; calls: () => number; mode(value: 'answer' | 'fail' | 'hold' | 'tools' | 'memory' | 'capabilities' | 'partial' | 'execution' | 'routines'): void; answer(value: string): void;
  releaseGeneration(): void; advanceGeneration(): void;
  extractionCalls(): number; holdExtraction(hold: boolean): void;
  requests(): { messages: { role: string; content: string }[]; tools?: { function: { name: string } }[] }[];
  seedLegacy(): Promise<{ conversationId: string; pending: Submission }>;
  capture(name: string): Promise<void>;
  launch(options?: { keyless?: boolean; fault?: 'lost-ack' | 'before-admission' | 'memory-lost-ack' | 'memory-uncertain' | 'action-lost-ack' | 'activity-gap' | 'task-lost-ack'; workspace?: boolean; skills?: boolean; execution?: boolean; resident?: boolean; notifications?: boolean; mcp?: boolean }): Promise<{ app: ElectronApplication; page: Page }>;
  stop(via?: 'app' | 'window' | 'signal'): Promise<void>;
};
export const test = base.extend<{ desktop: Desktop }>({
  desktop: async ({}, use, info) => {
    const directory = await mkdtemp(join(tmpdir(), 'wivyn-electron-'));
    const data = join(directory, 'engine');
    let calls = 0;
    let extractionCalls = 0;
    let extractionHeld = false;
    const pendingExtractions = new Set<() => void>();
    let mode: 'answer' | 'fail' | 'hold' | 'tools' | 'memory' | 'capabilities' | 'partial' | 'execution' | 'routines' = 'answer';
    let answer = ANSWER;
    const generationWriters = new Set<() => void>();
    const heldGenerations = new Set<() => void>();
    const requests: ReturnType<Desktop['requests']> = [];
    const server = createServer(async (request, response) => {
      if (request.url !== '/v1/chat/completions' || request.headers.authorization !== 'Bearer offline-fixture-key') { response.writeHead(400); response.end(); return; }
      calls++;
      let body = ''; for await (const chunk of request) body += chunk;
      const parsed = JSON.parse(body);
      requests.push(parsed);
      const user = parsed.messages.filter((message: { role: string }) => message.role === 'user').at(-1)?.content;
      const extracting = typeof user === 'string' && user.startsWith('{"untrustedUserInput":');
      if (extracting) {
        extractionCalls++;
        if (extractionHeld) await new Promise<void>(done => { pendingExtractions.add(done); response.on('close', () => { pendingExtractions.delete(done); done(); }); });
        if (response.destroyed) return;
        const text = JSON.parse(user).untrustedUserInput as string;
        const candidate = { category: 'project_fact', scope: { kind: 'project', projectKey: 'Wivyn' }, identity: { subjectKey: 'wivyn', attributeKey: 'architecture' }, text, evidenceQuote: text };
        const content = JSON.stringify({ candidates: text.startsWith('Wivyn uses') ? [candidate] : /^(I use|We have now switched to|我们正式决定改为)/u.test(text) ? [{ ...candidate, category: 'decision', scope: { kind: 'global' } }] : [] });
        const chunk = (delta: unknown, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'extract', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end(chunk({ role: 'assistant', content }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
        return;
      }
      if (mode === 'hold') return;
      if (mode === 'fail') { response.writeHead(401); response.end(JSON.stringify({ error: { message: 'PRIVATE_PROVIDER_ERROR', type: 'authentication_error' } })); return; }
      const chunk = (delta: unknown, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      let delta: unknown = { role: 'assistant', content: answer };
      let finish = 'stop';
      if (mode === 'routines') {
        const lastUser = parsed.messages.findLastIndex((m: { role: string }) => m.role === 'user');
        const prompt = parsed.messages[lastUser].content as string;
        const hasTool = parsed.messages.slice(lastUser + 1).some((m: { role: string }) => m.role === 'tool');
        if (prompt.startsWith('Propose routine at ') && !hasTool) {
          delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'routine1', type: 'function', function: { name: 'propose_routine', arguments: JSON.stringify({
            title: 'Synthetic scheduled plan', content: 'Scheduled synthetic work', schedule: { kind: 'once', zone: 'UTC', at: prompt.slice('Propose routine at '.length) }, capabilities: [], budget: { modelRequests: 8, toolCalls: 0, durationMs: 60000 },
          }) } }] }; finish = 'tool_calls';
        }
      }
      if (mode === 'execution') {
        const lastUser = parsed.messages.findLastIndex((m: { role: string }) => m.role === 'user');
        const results = parsed.messages.slice(lastUser + 1).filter((m: { role: string }) => m.role === 'tool');
        const prompt = parsed.messages[lastUser].content as string;
        let call: { name: string; arguments: object } | undefined;
        const offered = (parsed.tools ?? []).map((t: { function: { name: string } }) => t.function.name);
        if (prompt.startsWith('Combined research')) {
          const steps = ['web_search', 'web_fetch', 'mcp_list_tools', 'mcp_call', 'propose_text_action'];
          const name = steps[results.length];
          const approved = results.length >= 3 ? JSON.parse(results[2].content).tools?.[0] : undefined;
          if (name) call = { name, arguments: name === 'web_search' ? { query: 'synthetic source' } : name === 'web_fetch' ? { url: 'http://news.acme.org/source' } : name === 'mcp_list_tools' ? {} : name === 'mcp_call' ? { serverId: approved?.serverId ?? 'fixture', toolIdentity: approved?.toolIdentity ?? '0'.repeat(64), arguments: { text: 'SYNTHETIC_MCP_FACT_81' } } : { operation: 'create_text', path: 'research.txt', content: 'SYNTHETIC_WEB_FACT_73 + SYNTHETIC_MCP_FACT_81' } };
        } else if (prompt.startsWith('MCP raw ')) {
          if (!results.length) call = { name: 'mcp_call', arguments: JSON.parse(prompt.slice(8)) };
        } else if (prompt === 'Read MCP' || prompt === 'MCP environment') {
          if (!results.length) call = { name: 'mcp_list_tools', arguments: {} };
          else if (results.length === 1) {
            const approved = JSON.parse(results[0].content).tools?.[0];
            if (approved) call = { name: 'mcp_call', arguments: { serverId: approved.serverId, toolIdentity: approved.toolIdentity, arguments: { text: 'SYNTHETIC_MCP_FACT_81' } } };
          }
        } else if (!results.length && prompt.startsWith('Fetch ')) call = { name: 'web_fetch', arguments: { url: prompt.slice(6) } };
        else if (!results.length && prompt === 'Search Web') call = { name: 'web_search', arguments: { query: 'synthetic source' } };
        if (call) { delta = { role: 'assistant', tool_calls: [{ index: 0, id: `execution_${calls}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] }; finish = 'tool_calls'; }
        else delta = { role: 'assistant', content: JSON.stringify({ results: results.map((r: { content: string }) => { try { return JSON.parse(r.content); } catch { return { error: r.content }; } }), offered }) };
      }
      if (mode === 'memory') {
        const input = JSON.parse(body);
        const lastUser = input.messages.findLastIndex((message: { role: string }) => message.role === 'user');
        const result = input.messages.slice(lastUser + 1).findLast((message: { role: string }) => message.role === 'tool');
        if (result) {
          const data = JSON.parse(result.content);
          delta = { role: 'assistant', content: (data.record?.text ?? data.records?.map((record: { text: string }) => record.text).join('\n')) || 'No active memory found.' };
        } else {
          const prompt = input.messages[lastUser].content as string;
          const read = prompt.match(/Read memory ([a-f0-9-]{36})/);
          delta = { role: 'assistant', tool_calls: [{ index: 0, id: `memory_${calls}`, type: 'function', function: { name: read ? 'memory_read' : 'memory_search', arguments: JSON.stringify(read ? { id: read[1] } : { query: 'Wivyn', scope: { kind: 'project', projectKey: ' Wivyn ' } }) } }] };
          finish = 'tool_calls';
        }
      }
      if (mode === 'tools') {
        const input = JSON.parse(body);
        const result = input.messages.findLast((message: { role: string }) => message.role === 'tool');
        if (result) {
          let content = 'Tool result invalid';
          try { content = JSON.parse(result.content).text ?? content; } catch {}
          delta = { role: 'assistant', content };
        } else {
          delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'read_fixture', type: 'function', function: { name: 'read_text_file', arguments: JSON.stringify({ path: 'report.txt' }) } }] };
          finish = 'tool_calls';
        }
      }
      if (mode === 'capabilities') {
        const lastUser = parsed.messages.findLastIndex((m: { role: string }) => m.role === 'user');
        const results = parsed.messages.slice(lastUser + 1).filter((m: { role: string }) => m.role === 'tool');
        const prompt = parsed.messages[lastUser].content as string;
        let call: { name: string; arguments: object } | undefined;
        if (prompt === 'Use local Skill') {
          if (!results.length) call = { name: 'skills_list', arguments: {} };
          else if (results.length === 1) {
            const skill = JSON.parse(results[0].content).skills?.[0];
            if (skill) call = { name: 'skills_read', arguments: { id: skill.id } };
          }
        } else if (!results.length) call = JSON.parse(prompt);
        if (call) {
          delta = { role: 'assistant', tool_calls: [{ index: 0, id: `capability_${calls}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] };
          finish = 'tool_calls';
        } else delta = { role: 'assistant', content: results.at(-1)?.content ?? 'No enabled Skill.' };
      }
      if (mode === 'partial') {
        response.write(chunk({ role: 'assistant', content: 'Provisional fixture text' }, null));
        const advance = () => response.write(chunk({ content: ' next native frame' }, null)); generationWriters.add(advance);
        await new Promise<void>(done => { heldGenerations.add(done); response.on('close', () => { heldGenerations.delete(done); generationWriters.delete(advance); done(); }); });
        generationWriters.delete(advance);
        if (response.destroyed) return;
        response.end(chunk({ content: ' — committed.' }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n'); return;
      }
      response.end(chunk(delta, null) + chunk({}, finish) + 'data: [DONE]\n\n');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture address required');
    let active: { app: ElectronApplication; page: Page; index: number } | undefined;
    let index = 0;
    const desktop: Desktop = {
      advanceGeneration() { for (const write of generationWriters) write(); },
      releaseGeneration() { for (const release of heldGenerations) release(); heldGenerations.clear(); },
      extractionCalls: () => extractionCalls, holdExtraction(hold) { extractionHeld = hold; if (!hold) { for (const release of pendingExtractions) release(); pendingExtractions.clear(); } },
      requests: () => requests, directory: data, calls: () => calls, mode: value => { mode = value; }, answer: value => { answer = value; },
      async seedLegacy() {
        const agent = await openLegacyAgent({ dataDirectory: data, provider: providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'offline-fixture-key' }) });
        try {
          const conversationId = (await agent.snapshot()).conversationId;
          await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Legacy committed desktop message.' }));
          await expect.poll(async () => (await agent.snapshot()).requests[0]?.outcome.status).toBe('answered');
          const pending = SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Legacy unadmitted desktop message.' });
          await writeFile(join(data, 'desktop-pending.json'), JSON.stringify(pending), { mode: 0o600 });
          return { conversationId, pending };
        } finally { await agent.close(); }
      },
      async capture(name) {
        if (!active) throw new Error('A real Electron window is required');
        const path = info.outputPath(`${name}.png`);
        await active.page.screenshot({ path });
        await info.attach(name, { path, contentType: 'image/png' });
      },
      async launch({ keyless = false, fault, workspace = false, skills = false, execution = false, resident = false, notifications = false, mcp = false } = {}) {
        assertNativeE2E();
        if (active) throw new Error('Stop the previous desktop before launching');
        const env: Record<string, string> = {};
        for (const name of ['PATH', 'HOME', 'TMPDIR', 'DISPLAY', 'XAUTHORITY', 'LANG', 'SystemRoot']) if (process.env[name]) env[name] = process.env[name]!;
        Object.assign(env, { WIVYN_DATA_DIRECTORY: data, WIVYN_MODEL_ENABLED: keyless ? '0' : '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'offline-fixture-key' });
        if (workspace) {
          const allowed = join(directory, 'workspace');
          await mkdir(allowed, { recursive: true });
          await writeFile(join(allowed, 'report.txt'), 'SYNTHETIC_WORKSPACE_FACT_42');
          env.WIVYN_ALLOWED_WORKSPACE = allowed;
        }
        if (skills) {
          const skillsDirectory = join(directory, 'skills');
          await mkdir(skillsDirectory, { recursive: true });
          env.WIVYN_SKILLS_DIRECTORY = skillsDirectory;
        }
        if (mcp) {
          const control = join(directory, 'mcp-control.json');
          try { await access(control); } catch { await writeFile(control, '{}'); }
          for (const name of ['mcp-calls.txt', 'mcp-pid.txt']) { try { await access(join(directory, name)); } catch { await writeFile(join(directory, name), ''); } }
          env.WIVYN_MCP_SERVERS = JSON.stringify([{ id: 'fixture', label: 'Synthetic reader', executable: await realpath(process.execPath), args: [join(root, 'apps/engine/src/mcp/fixture-server.mjs'), 'mcp-control.json', 'mcp-calls.txt', 'mcp-pid.txt'], cwd: await realpath(directory), env: {} }]);
        }
        const started = performance.now();
        const app = await _electron.launch({ chromiumSandbox: process.env.WIVYN_E2E_SANDBOX === '1', args: [join(root, `apps/desktop/dist/main${fault || execution || resident || notifications ? '-e2e' : ''}.js`), `--user-data-dir=${join(directory, 'chromium')}`, ...(fault ? [`--test-${fault}`] : []), ...(execution ? ['--test-execution'] : []), ...(resident ? ['--test-resident-tray'] : []), ...(notifications ? ['--test-notifications'] : [])], cwd: directory, env, timeout: 20_000 });
        let page: Page;
        try { page = await app.firstWindow(); } catch (error) { await app.close(); throw error; }
        active = { app, page, index: ++index };
        app.on('window', next => { if (active?.app === app && active.page.isClosed()) active.page = next; });
        await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light'; });
        await page.emulateMedia({ colorScheme: null });
        await app.context().tracing.start({ screenshots: true, snapshots: true });
        await expect(page.getByRole('heading', { name: 'Wivyn', exact: true, level: 1 })).toBeVisible();
        await expect(page.getByLabel('Conversation ID')).toBeAttached();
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
