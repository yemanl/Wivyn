import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { McpMutation, McpServer } from '@wivyn/protocol';
import { openRuntime } from '../../runtime/runtime.js';
import mcpModule from './index.js';

for (const mode of [{ paging: true }, { cursor: true }]) test(`MCP discovery handles ${mode.paging ? 'later pages and actual calls' : 'repeated cursors without exposing partial tools'}`, async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-paged-mcp-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  const control = join(root, 'control.json'); const calls = join(root, 'calls'); const pid = join(root, 'pid');
  await writeFile(control, JSON.stringify(mode));
  await writeFile(join(home, 'mcp.json'), JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [join(import.meta.dirname, '../../testing/mcp-server.mjs'), control, calls, pid] } } }));
  const host = await openRuntime({ home, dataDirectory: join(root, 'data'), modules: [mcpModule] });
  const extension = host.extension('mcp')!;
  const servers = () => host.call({ module: 'mcp', method: 'list', input: {} }) as Promise<McpServer[]>;
  try {
    assert.equal(await readFile(calls + '.list', 'utf8'), 'list\nlist\n');
    const search = extension.tools?.find(tool => tool.name === 'tool_search'); assert.ok(search);
    const api = {} as Parameters<typeof search.execute>[1];
    const found = await search.execute({ query: 'fixture' }, api, BACKGROUND_CONTEXT);
    if (mode.paging) {
      assert.deepEqual(await servers(), [{ name: 'fixture', description: '', status: 'connected', tools: 2 }]);
      assert.deepEqual(found.control?.addTools, ['mcp_fixture_fixture_read', 'mcp_fixture_fixture_later']);
      const later = extension.tools?.find(tool => tool.name === 'mcp_fixture_fixture_later'); assert.ok(later); assert.equal(later.deferred, true);
      assert.match(JSON.stringify(await later.execute({ text: 'later-page result' }, api, BACKGROUND_CONTEXT)), /later-page result/);
      const call = extension.tools?.find(tool => tool.name === 'tool_call'); assert.ok(call);
      assert.match(JSON.stringify(await call.execute({ name: 'mcp_fixture_fixture_later', arguments: { text: 'exact later call' } }, api, BACKGROUND_CONTEXT)), /exact later call/);
      assert.equal(await readFile(calls, 'utf8'), 'call\ncall\n');
    } else {
      assert.equal((await servers())[0]?.status, 'failed');
      assert.deepEqual(found.control?.addTools, []);
      const child = Number(await readFile(pid, 'utf8'));
      assert.throws(() => process.kill(child, 0), { code: 'ESRCH' });
    }
  } finally { await host.close(); await rm(root, { recursive: true, force: true }); }
});

test('MCP save and remove write mcp.json privately, track pending restarts and connect after core restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-edit-mcp-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  const control = join(root, 'control.json'); const calls = join(root, 'calls'); const pid = join(root, 'pid');
  await writeFile(control, JSON.stringify({ paging: true }));
  const serverPath = join(import.meta.dirname, '../../testing/mcp-server.mjs');
  let host = await openRuntime({ home, dataDirectory: join(root, 'data'), modules: [mcpModule] });
  try {
    assert.deepEqual(await host.call({ module: 'mcp', method: 'list', input: {} }), []);
    await assert.rejects(host.call({ module: 'mcp', method: 'save', input: { json: '{not-json' } }), /invalid_mcp_config/);
    await assert.rejects(host.call({ module: 'mcp', method: 'save', input: { json: '{"empty":{}}' } }), /invalid_mcp_config/);

    const saved = await host.call({
      module: 'mcp',
      method: 'save',
      input: {
        json: JSON.stringify({
          mcpServers: {
            fixture: { command: process.execPath, args: [serverPath, control, calls, pid] },
          },
        }),
      },
    }) as McpMutation;
    assert.deepEqual(saved, { servers: [], pending: ['fixture'], stale: true });
    assert.equal((await stat(join(home, 'mcp.json'))).mode & 0o777, 0o600);

    const bareMerged = await host.call({
      module: 'mcp',
      method: 'save',
      input: {
        json: JSON.stringify({
          extra: { url: 'https://example.com/mcp' },
        }),
      },
    }) as McpMutation;
    assert.deepEqual(bareMerged.pending, ['fixture', 'extra']);

    const removedExtra = await host.call({
      module: 'mcp',
      method: 'remove',
      input: { name: 'extra' },
    }) as McpMutation;
    assert.deepEqual(removedExtra, { servers: [], pending: ['fixture'], stale: true });

    await host.close();
    host = await openRuntime({ home, dataDirectory: join(root, 'data'), modules: [mcpModule] });
    assert.deepEqual(await host.call({ module: 'mcp', method: 'list', input: {} }), [
      { name: 'fixture', description: '', status: 'connected', tools: 2 },
    ]);

    const removedLive = await host.call({
      module: 'mcp',
      method: 'remove',
      input: { name: 'fixture' },
    }) as McpMutation;
    assert.deepEqual(removedLive, { servers: [], pending: [], stale: true });
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('MCP forwards image content blocks without stringifying them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-image-mcp-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  const control = join(root, 'control.json'); const calls = join(root, 'calls'); const pid = join(root, 'pid');
  await writeFile(control, JSON.stringify({ image: true }));
  await writeFile(join(home, 'mcp.json'), JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [join(import.meta.dirname, '../../testing/mcp-server.mjs'), control, calls, pid] } } }));
  const host = await openRuntime({ home, dataDirectory: join(root, 'data'), modules: [mcpModule] });
  try {
    const extension = host.extension('mcp')!;
    const call = extension.tools?.find(tool => tool.name === 'tool_call'); assert.ok(call);
    const api = {} as Parameters<typeof call.execute>[1];
    const result = await call.execute({ name: 'mcp_fixture_fixture_read', arguments: { text: 'look' } }, api, BACKGROUND_CONTEXT);
    assert.deepEqual(result.output, [{ type: 'image', data: 'eA==', mimeType: 'image/png' }]);
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});
