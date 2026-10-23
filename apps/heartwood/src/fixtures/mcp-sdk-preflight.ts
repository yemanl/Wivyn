import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { Ajv } from '@modelcontextprotocol/client/validators/ajv';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createRegistry, defineExtension, defineTool, ToolTask } from '@earendil-works/pi-durable';
import { Type } from '@earendil-works/pi-ai';

// Synthetic wire fixture only; no server SDK or production MCP implementation.
const server = String.raw`
const { createInterface } = require('node:readline');
createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  let result;
  switch (request.method) {
    case 'server/discover':
      result = { supportedVersions: ['2026-07-28'], capabilities: { tools: {} }, ttlMs: 0, cacheScope: 'private' }; break;
    case 'tools/list':
      result = { resultType: 'complete', ttlMs: 0, cacheScope: 'private', tools: [{ name: 'fixture_read', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }] }; break;
    case 'tools/call':
      if (request.params.name !== 'fixture_read') process.exit(2);
      result = { resultType: 'complete', content: [{ type: 'text', text: 'synthetic fixture' }] }; break;
    default:
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Unknown method' } }) + '\n'); return;
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
});
`;

export async function runSdkPreflight() {
  const validate = new Ajv({ strict: true }).compile({ type: 'object', properties: {}, additionalProperties: false });
  assert.equal(validate({}), true);
  assert.equal(validate({ unexpected: true }), false);
  const tool = defineTool({
    name: 'preflight_read', description: 'Synthetic compatibility check',
    parameters: Type.Object({}), replay: 'unsafe', callers: ['model'],
    execute: async () => ({ output: [{ type: 'text' as const, text: 'fixture' }] }),
  });
  createRegistry().install(defineExtension({ name: 'test.mcp-preflight', tools: [tool] }));
  assert.equal(tool.replay, 'unsafe');
  assert.ok(ToolTask);
  for (let attempt = 0; attempt < 2; attempt++) {
    const client = new Client({ name: 'wivyn-stage0', version: '0.0.0' }, {
      versionNegotiation: { mode: { pin: '2026-07-28' } },
      inputRequired: { autoFulfill: false }, listMaxPages: 1,
    });
    const transport = new StdioClientTransport({
      command: process.execPath, args: ['-e', server],
      env: { ELECTRON_RUN_AS_NODE: '1' }, stderr: 'pipe', maxBufferSize: 16_384,
    });
    let pid: number | null = null;
    try {
      await client.connect(transport, { timeout: 2000 });
      pid = transport.pid;
      assert.ok(pid);
      assert.equal(client.getNegotiatedProtocolVersion(), '2026-07-28');
      assert.equal(client.getProtocolEra(), 'modern');
      const list = await client.listTools({}, { timeout: 2000 });
      assert.deepEqual(list.tools.map(tool => tool.name), ['fixture_read']);
      const result = await client.callTool({ name: 'fixture_read', arguments: {} }, { timeout: 2000 });
      assert.deepEqual(result.content, [{ type: 'text', text: 'synthetic fixture' }]);
    } finally {
      await client.close();
      await transport.close();
    }
    assert.ok(pid);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  }
  console.log(`Stage 0 runtime: Node ${process.versions.node}; Electron ${process.versions.electron ?? 'none'}; ${process.platform}/${process.arch}`);
}
