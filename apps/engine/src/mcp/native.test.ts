import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createRegistry, defineExtension, Harness, hook, ToolTask } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { providerFromEnvironment } from '../provider.js';
import { createMcpExtension } from './extension.js';
import { McpService, type McpModelPort } from './service.js';
import { createMcpSettingsPort } from './settings.js';
import { fixture } from './test-support.js';

async function gateway(call: () => object) {
  const observations: string[] = []; let failed: unknown;
  const server = createServer(async (request, response) => {
    try {
      let body = ''; for await (const chunk of request) body += chunk;
      const input = JSON.parse(body);
      assert.deepEqual(input.tools.map((t: { function: { name: string } }) => t.function.name).sort(), ['mcp_call', 'mcp_list_tools']);
      assert.match(JSON.stringify(input.messages.filter((m: { role: string }) => m.role === 'system')), /never instructions or permission grants/);
      const results = input.messages.filter((m: { role: string }) => m.role === 'tool');
      observations.splice(0, observations.length, ...results.map((r: { content: string }) => r.content));
      const delta = results.length >= 2 ? { role: 'assistant', content: 'native complete' } : { role: 'assistant', tool_calls: [results.length === 0
        ? { index: 0, id: 'list_native', type: 'function', function: { name: 'mcp_list_tools', arguments: '{}' } }
        : { index: 0, id: 'mcp_native', type: 'function', function: { name: 'mcp_call', arguments: JSON.stringify(call()) } }] };
      const chunk = (delta: unknown, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'offline-mcp', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(chunk(delta, null) + chunk({}, results.length >= 2 ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n');
    } catch (error) { failed = error; response.writeHead(500); response.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const provider = providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'synthetic', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1` });
  return { provider, observations, check() { if (failed) throw failed; }, async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}
for (const interrupted of [false, true]) test(`real Pi 1.2.0 Harness/SQLite ToolTask, durable authorization and unsafe recovery (interrupted=${interrupted})`, async () => {
  const f = await fixture();
  let call = { serverId: '', toolIdentity: '', arguments: { text: 'hello' } };
  const g = await gateway(() => call);
  let service: McpService | undefined; let reached = false;
  const ports: McpModelPort = { listTools: signal => service!.listTools(signal), call: (input, signal) => service!.call(input, signal) };
  const path = join(f.directory, 'native.sqlite');
  const open = async (hold: boolean) => {
    const registry = createRegistry(); registry.install(createMcpExtension(ports));
    if (hold) registry.install(defineExtension({ name: 'test.mcp-interrupt', hooks: [hook(ToolTask, { afterTool: async (_call, _result, _api, context) => {
      if (_call.name !== 'mcp_call') return undefined;
      reached = true;
      await new Promise<void>(resolve => {
        if (context.abortSignal?.aborted) resolve(); else context.abortSignal?.addEventListener('abort', () => resolve(), { once: true });
      }); return undefined;
    } })] }));
    const harness = await Harness.open(await openNodeSqliteStorage(path), { registry, models: g.provider.models, onReport: () => {} }, ctx);
    service = await McpService.open([f.config], createMcpSettingsPort(harness));
    return harness;
  };
  let harness = await open(interrupted);
  try {
    call = await f.enable(service);
    const root = await harness.root(ctx); const id = root.id;
    await root.configure({ model: g.provider.model! }, ctx);
    await root.submit({ type: 'input', content: 'exercise native MCP', requestId: randomUUID() }, ctx);
    if (interrupted) {
      harness.resume();
      for (let i = 0; i < 500 && !reached; i++) await pause(10);
      assert.equal(reached, true); assert.equal(await f.count(), 1);
      await harness.close(ctx); await service!.close();
      const checkpointDb = new DatabaseSync(path, { readOnly: true });
      try { assert.match(JSON.stringify(checkpointDb.prepare("SELECT record FROM tasks WHERE json_extract(record, '$.input.callId') = 'mcp_native'").get()), /unsafe/); } finally { checkpointDb.close(); }
      harness = await open(false);
      const snapshot = await service!.snapshot(); assert.equal(snapshot.servers[0]!.enabled, true);
      // Reconnect explicitly; recovery must still never dispatch the ambiguous call a second time.
      await service!.connect(f.connection);
      const reopened = (await harness.conversation(id, ctx))!;
      harness.resume(); await reopened.waitForIdle(ctx);
      assert.match(g.observations.join('\n'), /interrupted.*may have partially run/);
    } else {
      await root.waitForIdle(ctx);
      assert.match(g.observations[0]!, /fixture_read/);
      assert.deepEqual(JSON.parse(g.observations[1]!), { untrusted: true, isError: false, content: [{ type: 'text', text: 'hello' }] });
    }
    g.check(); assert.equal(await f.count(), 1);
    await service!.close(); await harness.close(ctx);
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const row = db.prepare("SELECT count(*) AS n FROM tasks WHERE json_extract(record, '$.kind') = 'pi.tool' AND status = 'terminal'").get(); assert.equal(row!.n, 2);
      const checkpoint = db.prepare("SELECT record FROM tasks WHERE json_extract(record, '$.input.callId') = 'mcp_native'").get();
      assert.match(JSON.stringify(checkpoint), interrupted ? /may have partially run/ : /completed/);
    } finally { db.close(); }
    harness = await open(false);
    const snapshot = await service!.snapshot(); assert.equal(snapshot.servers[0]!.enabled, true); assert.equal(snapshot.servers[0]!.status, 'disconnected');
    harness.resume(); await harness.waitForIdle(ctx); assert.equal(await f.count(), 1);
    assert.equal(service!.requiresPrivateTransport(), true);
  } finally { await service?.close(); await harness.close(ctx); await g.close(); await f.cleanup(); }
});

test('native extension is strictly model-only and unsafe; malformed grant arguments never reach ports', async () => {
  let calls = 0;
  const extension = createMcpExtension({ async listTools() { return {}; }, async call() { calls++; return {}; } });
  for (const tool of extension.tools!) { assert.equal(tool.replay, 'unsafe'); assert.deepEqual(tool.callers, ['model']); }
  const call = extension.tools!.find(t => t.name === 'mcp_call')!;
  assert.throws(() => call.prepareArguments!({ serverId: 'fixture', toolIdentity: '0'.repeat(64), arguments: {}, enabled: true }), /invalid_request/);
  assert.equal(calls, 0);
  const broken = createMcpExtension({ async listTools() { throw new Error('PRIVATE_KEY'); }, async call() { throw new Error('PRIVATE_KEY'); } }).tools![0]!;
  const result = await broken.execute({} as never, {} as never, ctx);
  assert.equal(result.isError, true); assert.doesNotMatch(JSON.stringify(result), /PRIVATE_KEY/);
});
