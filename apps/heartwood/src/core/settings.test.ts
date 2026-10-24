import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { createRegistry } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { SubmissionSchema, SettingsReplySchema } from '@wivyn/accord';
import { openAgent } from '../agent.js';
import { providerFromEnvironment } from '../provider.js';
import { createFileSkills } from './file-skills.js';
import { openVines } from './vines.js';
import { openPlugins } from './plugins.js';

async function until(check: () => Promise<boolean>) { for (let i = 0; i < 300; i++) { if (await check()) return; await pause(20); } assert.fail('Timed out'); }

test('model settings persist privately and change the live Harness model without environment configuration', async () => {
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
    const model = { provider: 'local', baseUrl: `http://127.0.0.1:${address.port}/v1`, modelId: 'first', apiKey: 'synthetic-write-only-key' };
    const result = await agent.settings.model(model);
    assert.equal(JSON.stringify(result).includes(model.apiKey), false);
    assert.equal('apiKey' in result.model!, false);
    assert.equal((await stat(join(home, 'config.json'))).mode & 0o777, 0o600);
    const id = (await agent.snapshot()).conversationId;
    async function send(message: string) {
      await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: id, requestId: randomUUID(), message }));
      await until(async () => (await agent.snapshot(id)).turns.every(turn => turn.status === 'answered'));
    }
    await send('first');
    await agent.settings.model({ ...model, modelId: 'second', apiKey: undefined });
    await send('second');
    assert.deepEqual(calls.map(call => call.model), ['first', 'second']);
    assert.ok(calls.every(call => call.authorization === `Bearer ${model.apiKey}`));
    await agent.close();
    agent = await openAgent({ home, dataDirectory: join(directory, 'data'), provider: providerFromEnvironment({}) });
    assert.equal(agent.readiness(), 'ready');
    assert.equal((await agent.settings.get()).model?.modelId, 'second');
    await send('reopened');
    assert.equal(calls.at(-1)?.model, 'second');
    assert.equal(SettingsReplySchema.safeParse({ schemaVersion: 17, id: randomUUID(), kind: 'settings', value: { ...result, model } }).success, false);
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

test('HTTP diagnostics refuse MCP configuration before starting its process', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wivyn-http-plugins-'));
  const marker = join(home, 'started');
  try {
    await writeFile(join(home, 'mcp.json'), JSON.stringify({ mcpServers: { fixture: {
      command: process.execPath, args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'started')`],
    } } }));
    await assert.rejects(openAgent({ home, dataDirectory: join(home, 'data'), transport: 'http', provider: providerFromEnvironment({}) }));
    await assert.rejects(stat(marker), { code: 'ENOENT' });
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('HTTP diagnostics reject home Vines before evaluating module side effects', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wivyn-http-vines-'));
  const marker = join(home, 'evaluated');
  try {
    await mkdir(join(home, 'extensions'));
    await writeFile(join(home, 'extensions', 'side-effect.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'evaluated'); export default { name: 'side-effect' };`);
    await assert.rejects(openAgent({ home, dataDirectory: join(home, 'data'), transport: 'http', provider: providerFromEnvironment({}) }));
    await assert.rejects(stat(marker), { code: 'ENOENT' });
    await assert.rejects(stat(join(home, 'data', 'engine.lock')), { code: 'ENOENT' });
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('HTTP diagnostics never load home Vines or skill prompts added after startup', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wivyn-http-late-files-'));
  let body = '';
  const server = createServer(async (request, response) => {
    for await (const chunk of request) body += chunk;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end('data: ' + JSON.stringify({ id: 'late-files', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: 'diagnostic' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const agent = await openAgent({ home, dataDirectory: join(home, 'data'), transport: 'http', provider: providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'fixture', WIVYN_MODEL_API_KEY: 'synthetic-key' }) });
  const marker = join(home, 'evaluated');
  try {
    await mkdir(join(home, 'extensions'), { recursive: true });
    await writeFile(join(home, 'extensions', 'late.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'evaluated'); export default { name: 'late' };`);
    await mkdir(join(home, 'skills', 'late'));
    await writeFile(join(home, 'skills', 'late', 'SKILL.md'), '---\nname: late\ndescription: PRIVATE_LATE_SKILL\n---\nPrivate instructions');
    await pause(900);
    const conversationId = (await agent.snapshot()).conversationId;
    await agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'diagnostic' }), 'http');
    await until(async () => (await agent.snapshot()).turns[0]?.status === 'answered');
    assert.equal(body.includes('PRIVATE_LATE_SKILL'), false);
    assert.equal(body.includes('tool_search'), false);
    await assert.rejects(stat(marker), { code: 'ENOENT' });
    await assert.rejects(agent.settings.get());
    await assert.rejects(agent.settings.skill('late'));
    await assert.rejects(agent.settings.model({ provider: 'fixture', baseUrl: 'http://localhost/v1', modelId: 'fixture', apiKey: 'synthetic-key' }));
    await assert.rejects(stat(join(home, 'config.json')), { code: 'ENOENT' });
  } finally { await agent.close(); server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); await rm(home, { recursive: true, force: true }); }
});

test('invalid Web configuration rejects before any MCP subprocess starts', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wivyn-invalid-web-'));
  const marker = join(home, 'started');
  try {
    await writeFile(join(home, 'mcp.json'), JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'started'); setInterval(() => {}, 1000)`] } } }));
    await writeFile(join(home, 'web.json'), '{invalid');
    await assert.rejects(openPlugins(home), /invalid_web_config/);
    await assert.rejects(stat(marker), { code: 'ENOENT' });
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('model settings save and reopen every supported loopback HTTP hostname', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wivyn-loopback-model-'));
  let agent = await openAgent({ home, dataDirectory: join(home, 'data'), provider: providerFromEnvironment({}) });
  try {
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
      const input = { provider: 'local', baseUrl: `http://${host}:1234/v1`, modelId: 'fixture', apiKey: 'synthetic-key' };
      assert.equal((await agent.settings.model(input)).model?.baseUrl, input.baseUrl);
      assert.equal(agent.readiness(), 'ready');
      await agent.close();
      agent = await openAgent({ home, dataDirectory: join(home, 'data'), provider: providerFromEnvironment({}) });
      assert.equal(agent.readiness(), 'ready');
      assert.equal((await agent.settings.get()).model?.baseUrl, input.baseUrl);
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
      assert.equal(plugins.list()[0]?.description, '2 个工具');
      assert.deepEqual(found.control?.addTools, ['mcp_fixture_fixture_read', 'mcp_fixture_fixture_later']);
      const later = plugins.extension.tools?.find(tool => tool.name === 'mcp_fixture_fixture_later'); assert.ok(later);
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

test('MCP home configuration auto-connects and deferred discovery calls a real server without grants', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wivyn-plugins-'));
  const control = join(home, 'control.json'); const calls = join(home, 'calls'); const pid = join(home, 'pid');
  await writeFile(control, '{}');
  await writeFile(join(home, 'mcp.json'), JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [join(import.meta.dirname, '../mcp/fixture-server.mjs'), control, calls, pid] } } }));
  const plugins = await openPlugins(home);
  try {
    assert.equal(plugins.list()[0]?.status, 'connected');
    const search = plugins.extension.tools?.find(tool => tool.name === 'tool_search'); assert.ok(search);
    const api = {} as Parameters<typeof search.execute>[1];
    const found = await search.execute({ query: 'fixture_read' }, api, BACKGROUND_CONTEXT);
    assert.deepEqual(found.control?.addTools, ['mcp_fixture_fixture_read']);
    const tool = plugins.extension.tools?.find(tool => tool.name === 'mcp_fixture_fixture_read'); assert.ok(tool); assert.equal(tool.deferred, true);
    const result = await tool.execute({ text: 'actual MCP result' }, api, BACKGROUND_CONTEXT);
    assert.match(JSON.stringify(result), /actual MCP result/);
    assert.equal(await readFile(calls, 'utf8'), 'call\n');
  } finally { await plugins.close(); await rm(home, { recursive: true, force: true }); }
});
