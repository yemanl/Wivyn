import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { createRegistry } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { SubmissionSchema, SettingsReplySchema, type ModelInput } from '@wivyn/accord';
import { openAgent } from '../agent.js';
import { providerFromEnvironment } from '../provider.js';
import { createFileSkills } from './file-skills.js';
import { openVines } from './vines.js';
import { prepareHome } from './mien.js';
import { startDesktop } from '../desktop-service.js';
import { openPlugins } from './plugins.js';

async function until(check: () => Promise<boolean>) { for (let i = 0; i < 300; i++) { if (await check()) return; await pause(20); } assert.fail('Timed out'); }

test('model settings persist multi-provider configurations privately, isolate credentials and change the live Harness model', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-model-settings-'));
  const home = join(directory, 'home');
  const calls: { model: string; authorization: string | undefined }[] = [];
  const server = createServer(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    const input = JSON.parse(body); calls.push({ model: input.model, authorization: request.headers.authorization });
    const packet = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'settings', object: 'chat.completion.chunk', created: 1, model: input.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(packet({ role: 'assistant', content: `Model ${input.model}` }, null) + packet({}, 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  let agent = await openAgent({ home, dataDirectory: join(directory, 'data'), provider: providerFromEnvironment({}) });
  try {
    const keyA = 'synthetic-write-only-key-a';
    const keyB = 'synthetic-write-only-key-b';
    const baseUrl = `http://127.0.0.1:${address.port}/v1`;
    const input: ModelInput = {
      providers: [
        { id: 'local-a', name: 'Local A', baseUrl, enabled: true, apiKey: keyA, models: [{ id: 'first', contextWindow: 64_000, maxTokens: 8_192, reasoning: false }] },
        { id: 'local-b', name: 'Local B', baseUrl, enabled: true, apiKey: keyB, models: [{ id: 'second', contextWindow: 200_000, maxTokens: 16_384, reasoning: true }] },
      ],
      defaultModel: { provider: 'local-a', modelId: 'first' },
      compaction: { enabled: true, thresholdPercent: 85 },
    };
    const result = await agent.settings.model(input);
    assert.equal(JSON.stringify(result).includes(keyA), false);
    assert.equal(JSON.stringify(result).includes(keyB), false);
    assert.equal((await stat(join(home, 'config.json'))).mode & 0o777, 0o600);
    const id = (await agent.snapshot()).conversationId;
    async function send(message: string) {
      await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: id, requestId: randomUUID(), message }));
      await until(async () => (await agent.snapshot(id)).turns.every(turn => turn.status === 'answered'));
    }
    await send('first');
    await agent.settings.model({
      ...input,
      providers: input.providers.map(p => ({ ...p, apiKey: undefined })),
      defaultModel: { provider: 'local-b', modelId: 'second' },
    });
    await agent.composer.model(id, 'second', 'local-b');
    await send('second');
    assert.deepEqual(calls.map(call => call.model), ['first', 'second']);
    assert.deepEqual(calls.map(call => call.authorization), [`Bearer ${keyA}`, `Bearer ${keyB}`]);
    await assert.rejects(agent.settings.model({
      ...input,
      providers: [{ ...input.providers[0]!, baseUrl: `http://127.0.0.1:${address.port}/v2`, apiKey: undefined }],
      defaultModel: { provider: 'local-a', modelId: 'first' },
    }));
    await agent.close();
    agent = await openAgent({ home, dataDirectory: join(directory, 'data'), provider: providerFromEnvironment({}) });
    assert.equal(agent.readiness(), 'ready');
    assert.equal((await agent.settings.get()).model?.defaultModel.modelId, 'second');
    await send('reopened');
    assert.equal(calls.at(-1)?.model, 'second');
    assert.equal(calls.at(-1)?.authorization, `Bearer ${keyB}`);
    assert.equal(SettingsReplySchema.safeParse({ schemaVersion: 17, id: randomUUID(), kind: 'settings', value: { ...result, model: { ...result.model!, providers: input.providers } } }).success, false);
  } finally { await agent.close(); server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); await rm(directory, { recursive: true, force: true }); }
});

test('Graft discovers file edits immediately and reads instructions only on demand', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wivyn-file-skills-'));
  try {
    const skills = await createFileSkills(home);
    const root = join(home, 'skills', 'example'); await mkdir(root);
    const path = join(root, 'SKILL.md');
    await writeFile(path, '---\nname: example\ndescription: Example workflow\n---\nFIRST INSTRUCTIONS');
    const listed = await skills.list();
    assert.equal(listed[0]?.name, 'example'); assert.equal(JSON.stringify(listed).includes('FIRST INSTRUCTIONS'), false);
    assert.equal((await skills.read('example')).instructions, 'FIRST INSTRUCTIONS');
    await writeFile(path, '---\nname: example\ndescription: Updated workflow\n---\nSECOND INSTRUCTIONS');
    assert.equal((await skills.list())[0]?.description, 'Updated workflow');
    assert.equal((await skills.read('example')).instructions, 'SECOND INSTRUCTIONS');
    await assert.rejects(skills.read('../config'));
    await rm(root, { recursive: true }); assert.deepEqual(await skills.list(), []);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('Vines executes a real TS extension, replaces it live, retains a valid version on syntax failure and uninstalls deleted files', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wivyn-vines-'));
  const registry = createRegistry(); let changes = 0;
  const vines = await openVines(home, registry, async () => { changes++; });
  try {
    const path = join(home, 'extensions', 'example.ts');
    const code = (answer: string) => `import { defineExtension, section } from '@earendil-works/pi-durable';\nconst answer: string = '${answer}';\nexport default defineExtension({ name: 'example', sections: [section('example', () => answer)] });`;
    await writeFile(path, code('one')); await vines.sync();
    const first = registry.snapshot().installed().find(item => item.name === 'example'); assert.ok(first);
    assert.equal(await first.sections![0]!.render({} as Parameters<NonNullable<typeof first.sections>[number]['render']>[0], BACKGROUND_CONTEXT), 'one');
    await writeFile(path, code('two')); await vines.sync();
    const second = registry.snapshot().installed().find(item => item.name === 'example'); assert.ok(second); assert.notEqual(second, first);
    assert.equal(await second.sections![0]!.render({} as Parameters<NonNullable<typeof second.sections>[number]['render']>[0], BACKGROUND_CONTEXT), 'two');
    await writeFile(path, 'export default { invalid syntax'); await vines.sync();
    assert.equal(vines.list()[0]?.status, 'failed');
    assert.equal(registry.snapshot().installed().find(item => item.name === 'example'), second);
    await rm(path); await vines.sync();
    assert.equal(registry.snapshot().installed().some(item => item.name === 'example'), false); assert.equal(changes, 3);
  } finally { await vines.close(); await rm(home, { recursive: true, force: true }); }
});

test('prepareHome seeds the default Pele Vine once and diagram_check validates Mermaid syntax', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wivyn-pele-vine-'));
  const registry = createRegistry();
  try {
    await prepareHome(home);
    const vines = await openVines(home, registry, async () => {});
    try {
      const status = vines.list().find(item => item.name === 'Pele');
      assert.equal(status?.status, 'loaded');
      const extension = registry.snapshot().installed().find(item => item.name === 'pele');
      assert.ok(extension);
      const rendered = await extension.sections?.[0]?.render({} as Parameters<NonNullable<typeof extension.sections>[number]['render']>[0], BACKGROUND_CONTEXT);
      assert.match(rendered ?? '', /diagram_check/);
      const tool = extension.tools?.find(item => item.name === 'diagram_check');
      assert.ok(tool);
      const api = {} as Parameters<typeof tool.execute>[1];
      const valid = await tool.execute({ source: 'flowchart LR\n  A[Pergola] --> B[Heartwood]' }, api, BACKGROUND_CONTEXT);
      assert.equal(valid.isError, undefined);
      assert.deepEqual(JSON.parse((valid.output?.[0] as { text: string }).text), { ok: true, type: 'flowchart', mermaidType: 'flowchart-v2' });
      const invalid = await tool.execute({ source: 'flowchart LR\n  A -->' }, api, BACKGROUND_CONTEXT);
      assert.equal(invalid.isError, true);
      const error = JSON.parse((invalid.output?.[0] as { text: string }).text);
      assert.equal(error.ok, false);
      assert.equal(error.code, 'syntax');
      assert.equal(typeof error.line, 'number');
      assert.equal(typeof error.column, 'number');
      assert.equal(typeof error.snippet, 'string');
    } finally {
      await vines.close();
    }
    const indexPath = join(home, 'extensions', 'pele', 'index.ts');
    const custom = (await readFile(indexPath, 'utf8')) + '\n// owner customization\n';
    await writeFile(indexPath, custom);
    await prepareHome(home);
    assert.equal(await readFile(indexPath, 'utf8'), custom);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('startDesktop queues early health, list and pin requests sent before openAgent finishes starting', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-desktop-startup-'));
  const home = join(root, 'home');
  const dataDirectory = join(root, 'data');
  const replies: Record<string, unknown>[] = [];
  const healthId = randomUUID();
  const listId = randomUUID();
  const pinsId = randomUUID();
  const closeId = randomUUID();
  const port = Object.assign(new EventEmitter(), {
    postMessage(message: Record<string, unknown>) {
      replies.push(message);
      if (message.channel === 'desktop-host' && message.kind === 'settings') {
        // Send renderer startup requests while openAgent is still blocked on the host settings reply.
        port.emit('message', { data: { schemaVersion: 1, id: healthId, operation: 'health' } });
        port.emit('message', { data: { schemaVersion: 2, id: listId, operation: 'list' } });
        port.emit('message', { data: { schemaVersion: 8, id: pinsId, operation: 'pins_read', input: {} } });
        setImmediate(() => port.emit('message', { data: { channel: 'desktop-host-reply', id: message.id, ok: true } }));
      }
    },
  });
  const proc = process as unknown as { parentPort: typeof port | undefined };
  const previousPort = proc.parentPort;
  const previousExit = process.exit;
  proc.parentPort = port;
  process.exit = (() => {}) as never;
  try {
    await startDesktop({ home, dataDirectory, provider: providerFromEnvironment({}) });
    await until(async () => [healthId, listId, pinsId].every(id => replies.some(item => item.id === id)));
    assert.equal(replies.find(item => item.id === healthId)?.kind, 'health');
    assert.equal(replies.find(item => item.id === listId)?.kind, 'list');
    assert.equal(replies.find(item => item.id === pinsId)?.kind, 'pins_read');
    port.emit('message', { data: { schemaVersion: 1, id: closeId, operation: 'close' } });
    await until(async () => replies.some(item => item.id === closeId && item.kind === 'close'));
  } finally {
    process.exit = previousExit;
    proc.parentPort = previousPort;
    await rm(root, { recursive: true, force: true });
  }
});

test('prepareHome seeds the default Web Vine once, web_fetch cleans HTML out of the box and web_search reads web.json on demand', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wivyn-web-vine-'));
  const registry = createRegistry();
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/page') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html><head><title>Wivyn &amp; Vine</title><style>body{color:red}</style><script>alert(1)</script></head><body><h1>Hello</h1><p>Readable&nbsp;paragraph.</p></body></html>');
      return;
    }
    if (url.pathname === '/search' && request.headers['x-subscription-token'] === 'synthetic-brave-key') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({
        web: {
          results: [
            { title: 'Result One', url: 'https://example.com/one', description: 'First snippet' },
            { title: 'Result Two', url: 'https://example.com/two', description: 'Second snippet' },
          ],
        },
      }));
      return;
    }
    response.writeHead(404);
    response.end('not found');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    await prepareHome(home);
    const vines = await openVines(home, registry, async () => {});
    try {
      const status = vines.list().find(item => item.name === 'Web');
      assert.equal(status?.status, 'loaded');
      const extension = registry.snapshot().installed().find(item => item.name === 'web');
      assert.ok(extension);
      const fetchTool = extension.tools?.find(item => item.name === 'web_fetch');
      const searchTool = extension.tools?.find(item => item.name === 'web_search');
      assert.ok(fetchTool);
      assert.ok(searchTool);
      const api = {} as Parameters<typeof fetchTool.execute>[1];

      const fetched = await fetchTool.execute({ url: `http://127.0.0.1:${address.port}/page` }, api, BACKGROUND_CONTEXT);
      assert.equal(fetched.isError, undefined);
      const parsedFetch = JSON.parse((fetched.output?.[0] as { text: string }).text);
      assert.equal(parsedFetch.title, 'Wivyn & Vine');
      assert.equal(parsedFetch.contentType, 'text/html');
      assert.equal(parsedFetch.content, 'Hello\n\nReadable paragraph.');
      assert.equal(parsedFetch.content.includes('alert(1)'), false);

      const unconfigured = await searchTool.execute({ query: 'wivyn' }, api, BACKGROUND_CONTEXT);
      assert.equal(unconfigured.isError, true);
      assert.match((unconfigured.output?.[0] as { text: string }).text, /web\.json/);

      await writeFile(join(home, 'web.json'), JSON.stringify({
        provider: 'brave',
        apiKey: 'synthetic-brave-key',
        baseUrl: `http://127.0.0.1:${address.port}/search`,
      }));
      const searched = await searchTool.execute({ query: 'wivyn', limit: 1 }, api, BACKGROUND_CONTEXT);
      assert.equal(searched.isError, undefined);
      assert.deepEqual(JSON.parse((searched.output?.[0] as { text: string }).text), {
        provider: 'brave',
        query: 'wivyn',
        results: [{ title: 'Result One', url: 'https://example.com/one', snippet: 'First snippet' }],
      });
    } finally {
      await vines.close();
    }
    const indexPath = join(home, 'extensions', 'web', 'index.ts');
    const custom = (await readFile(indexPath, 'utf8')) + '\n// owner customization\n';
    await writeFile(indexPath, custom);
    await prepareHome(home);
    assert.equal(await readFile(indexPath, 'utf8'), custom);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(home, { recursive: true, force: true });
  }
});

test('model settings save and reopen every supported loopback HTTP hostname', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wivyn-loopback-model-'));
  let agent = await openAgent({ home, dataDirectory: join(home, 'data'), provider: providerFromEnvironment({}) });
  try {
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
      const baseUrl = `http://${host}:1234/v1`;
      const input: ModelInput = {
        providers: [{ id: 'local', name: 'Local', baseUrl, enabled: true, apiKey: 'synthetic-key', models: [{ id: 'fixture', contextWindow: 32_768, maxTokens: 4_096, reasoning: false }] }],
        defaultModel: { provider: 'local', modelId: 'fixture' },
        compaction: { enabled: true, thresholdPercent: 85 },
      };
      assert.equal((await agent.settings.model(input)).model?.providers[0]?.baseUrl, baseUrl);
      assert.equal(agent.readiness(), 'ready');
      await agent.close();
      agent = await openAgent({ home, dataDirectory: join(home, 'data'), provider: providerFromEnvironment({}) });
      assert.equal(agent.readiness(), 'ready');
      assert.equal((await agent.settings.get()).model?.providers[0]?.baseUrl, baseUrl);
    }
  } finally { await agent.close(); await rm(home, { recursive: true, force: true }); }
});

for (const mode of [{ paging: true }, { cursor: true }]) test(`MCP discovery handles ${mode.paging ? 'later pages and actual calls' : 'repeated cursors without exposing partial tools'}`, async () => {
  const home = await mkdtemp(join(tmpdir(), 'wivyn-paged-mcp-'));
  const control = join(home, 'control.json'); const calls = join(home, 'calls'); const pid = join(home, 'pid');
  await writeFile(control, JSON.stringify(mode));
  await writeFile(join(home, 'mcp.json'), JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [join(import.meta.dirname, '../mcp/fixture-server.mjs'), control, calls, pid] } } }));
  const plugins = await openPlugins(home);
  try {
    assert.equal(await readFile(calls + '.list', 'utf8'), 'list\nlist\n');
    const search = plugins.extension.tools?.find(tool => tool.name === 'tool_search'); assert.ok(search);
    const api = {} as Parameters<typeof search.execute>[1];
    const found = await search.execute({ query: 'fixture' }, api, BACKGROUND_CONTEXT);
    if (mode.paging) {
      assert.equal(plugins.list()[0]?.status, 'connected');
      assert.equal(plugins.list()[0]?.description, '2 个工具');
      assert.deepEqual(found.control?.addTools, ['mcp_fixture_fixture_read', 'mcp_fixture_fixture_later']);
      const later = plugins.extension.tools?.find(tool => tool.name === 'mcp_fixture_fixture_later'); assert.ok(later); assert.equal(later.deferred, true);
      assert.match(JSON.stringify(await later.execute({ text: 'later-page result' }, api, BACKGROUND_CONTEXT)), /later-page result/);
      const call = plugins.extension.tools?.find(tool => tool.name === 'tool_call'); assert.ok(call);
      assert.match(JSON.stringify(await call.execute({ name: 'mcp_fixture_fixture_later', arguments: { text: 'exact later call' } }, api, BACKGROUND_CONTEXT)), /exact later call/);
      assert.equal(await readFile(calls, 'utf8'), 'call\ncall\n');
    } else {
      assert.equal(plugins.list()[0]?.status, 'failed');
      assert.deepEqual(found.control?.addTools, []);
      const child = Number(await readFile(pid, 'utf8'));
      assert.throws(() => process.kill(child, 0), { code: 'ESRCH' });
    }
  } finally { await plugins.close(); await rm(home, { recursive: true, force: true }); }
});
