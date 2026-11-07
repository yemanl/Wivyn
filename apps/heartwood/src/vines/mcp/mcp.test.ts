import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { McpServer } from '@wivyn/accord';
import { openTrellis } from '../../trellis/trellis.js';
import mcpVine from './index.js';

for (const mode of [{ paging: true }, { cursor: true }]) test(`MCP discovery handles ${mode.paging ? 'later pages and actual calls' : 'repeated cursors without exposing partial tools'}`, async () => {
  const home = await mkdtemp(join(tmpdir(), 'wivyn-paged-mcp-'));
  const control = join(home, 'control.json'); const calls = join(home, 'calls'); const pid = join(home, 'pid');
  await writeFile(control, JSON.stringify(mode));
  await writeFile(join(home, 'mcp.json'), JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [join(import.meta.dirname, '../../fixtures/mcp-server.mjs'), control, calls, pid] } } }));
  const host = await openTrellis({ home, dataDirectory: join(home, 'data'), vines: [mcpVine], userVines: false });
  const extension = host.extension('mcp')!;
  const servers = () => host.call({ vine: 'mcp', method: 'list', input: {} }) as Promise<McpServer[]>;
  try {
    assert.equal(await readFile(calls + '.list', 'utf8'), 'list\nlist\n');
    const search = extension.tools?.find(tool => tool.name === 'tool_search'); assert.ok(search);
    const api = {} as Parameters<typeof search.execute>[1];
    const found = await search.execute({ query: 'fixture' }, api, BACKGROUND_CONTEXT);
    if (mode.paging) {
      assert.deepEqual(await servers(), [{ name: 'MCP fixture', description: '2 个工具', status: 'connected' }]);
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
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});
