import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { SubmissionSchema, type McpMutation, type McpServer } from '@wivyn/protocol';
import { openRuntime } from '../../runtime/runtime.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import { createMockMcpTransportFactory, MockMcpServer } from '../../testing/mock-mcp.js';
import mcpDefault, { mcpModule } from './index.js';
import { MAX_CALL_OUTPUT_CHARS } from './manager.js';
import { renderConnectorCatalogSection } from './tools.js';
import { validateJsonSchema } from './validate.js';

function textOf(result: { output?: ReadonlyArray<{ type: string; text?: string }> | undefined }): string {
  return (result.output ?? [])
    .filter((b): b is { type: 'text'; text: string } => b.type === 'text' && typeof b.text === 'string')
    .map(b => b.text)
    .join('\n');
}

for (const mode of [{ paging: true }, { cursor: true }]) {
  test(`MCP stdio discovery handles ${mode.paging ? 'later pages via connector_discover and connector_call' : 'repeated cursors as error without exposing partial tools'}`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'wivyn-paged-mcp-'));
    const home = join(root, 'home');
    await mkdir(home, { recursive: true });
    const control = join(root, 'control.json');
    const calls = join(root, 'calls');
    const pid = join(root, 'pid');
    await writeFile(control, JSON.stringify(mode));
    await writeFile(
      join(home, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          fixture: {
            command: process.execPath,
            args: [join(import.meta.dirname, '../../testing/mcp-server.mjs'), control, calls, pid],
          },
        },
      }),
    );
    const host = await openRuntime({ home, dataDirectory: join(root, 'data'), modules: [mcpDefault] });
    const extension = host.extension('mcp')!;
    const servers = () => host.call({ module: 'mcp', method: 'list', input: {} }) as Promise<McpServer[]>;
    try {
      assert.equal(await readFile(calls + '.list', 'utf8'), 'list\nlist\n');
      assert.deepEqual(
        (extension.tools ?? []).map(t => t.name).sort(),
        ['connector_call', 'connector_discover', 'connector_status'],
      );
      const discover = extension.tools!.find(tool => tool.name === 'connector_discover')!;
      const callTool = extension.tools!.find(tool => tool.name === 'connector_call')!;
      const api = {} as Parameters<typeof discover.execute>[1];

      const found = JSON.parse(
        textOf(await discover.execute({ query: 'fixture' }, api, BACKGROUND_CONTEXT)),
      ) as { totalMatches: number; tools: Array<{ connector: string; name: string; inputSchema?: unknown }> };

      if (mode.paging) {
        const listed = await servers();
        assert.equal(listed.length, 1);
        assert.equal(listed[0]!.name, 'fixture');
        assert.equal(listed[0]!.status, 'connected');
        assert.equal(listed[0]!.transport, 'stdio');
        assert.equal(listed[0]!.toolCount, 2);
        assert.ok(listed[0]!.schemaVersion && listed[0]!.schemaVersion.length === 16);
        assert.ok(listed[0]!.lastCheckedAt);
        assert.equal(listed[0]!.lastError, null);
        assert.equal(listed[0]!.authHint, null);

        assert.equal(found.totalMatches, 2);
        assert.deepEqual(found.tools.map(t => t.name).sort(), ['fixture_later', 'fixture_read']);
        // Broad search never dumps full inputSchema.
        assert.equal(found.tools[0]!.inputSchema, undefined);

        const targeted = JSON.parse(
          textOf(
            await discover.execute(
              { connector: 'fixture', tool: 'fixture_later' },
              api,
              BACKGROUND_CONTEXT,
            ),
          ),
        ) as { mode: string; tool: { name: string; inputSchema: Record<string, unknown> } };
        assert.equal(targeted.mode, 'tool');
        assert.equal(targeted.tool.name, 'fixture_later');
        assert.ok(targeted.tool.inputSchema);

        const res = await callTool.execute(
          { connector: 'fixture', tool: 'fixture_later', arguments: { text: 'exact later call' } },
          api,
          BACKGROUND_CONTEXT,
        );
        assert.equal(res.isError, undefined);
        assert.match(textOf(res), /exact later call/);
        assert.equal(await readFile(calls, 'utf8'), 'call\n');
      } else {
        const listed = await servers();
        assert.equal(listed[0]?.status, 'error');
        assert.equal(listed[0]?.toolCount, 0);
        assert.equal(listed[0]?.schemaVersion, null);
        assert.match(listed[0]?.lastError ?? '', /repeated_mcp_cursor/);
        assert.equal(found.totalMatches, 0);
        const child = Number(await readFile(pid, 'utf8'));
        assert.throws(() => process.kill(child, 0), { code: 'ESRCH' });
      }
    } finally {
      await host.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}

test('MCP save, reconnect, and remove write mcp.json privately (0600) and hot-reload without mutating static tools', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-edit-mcp-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  const control = join(root, 'control.json');
  const calls = join(root, 'calls');
  const pid = join(root, 'pid');
  await writeFile(control, JSON.stringify({ paging: true }));
  const serverPath = join(import.meta.dirname, '../../testing/mcp-server.mjs');
  const host = await openRuntime({ home, dataDirectory: join(root, 'data'), modules: [mcpDefault] });
  try {
    assert.deepEqual(await host.call({ module: 'mcp', method: 'list', input: {} }), []);
    await assert.rejects(
      host.call({ module: 'mcp', method: 'save', input: { json: '{not-json' } }),
      /invalid_mcp_config/,
    );
    await assert.rejects(
      host.call({ module: 'mcp', method: 'save', input: { json: '{"empty":{}}' } }),
      /invalid_mcp_config/,
    );

    const saved = (await host.call({
      module: 'mcp',
      method: 'save',
      input: {
        json: JSON.stringify({
          mcpServers: {
            fixture: { command: process.execPath, args: [serverPath, control, calls, pid] },
          },
        }),
      },
    })) as McpMutation;
    assert.equal(saved.servers.length, 1);
    assert.equal(saved.servers[0]!.name, 'fixture');
    assert.equal(saved.servers[0]!.status, 'connected');
    assert.equal(saved.servers[0]!.toolCount, 2);
    assert.equal((await stat(join(home, 'mcp.json'))).mode & 0o777, 0o600);

    const extension = host.extension('mcp')!;
    const discover = extension.tools!.find(tool => tool.name === 'connector_discover')!;
    const api = {} as Parameters<typeof discover.execute>[1];
    const found = JSON.parse(
      textOf(await discover.execute({ query: 'fixture' }, api, BACKGROUND_CONTEXT)),
    ) as { tools: Array<{ name: string }> };
    assert.deepEqual(found.tools.map(t => t.name).sort(), ['fixture_later', 'fixture_read']);

    const removedLive = (await host.call({
      module: 'mcp',
      method: 'remove',
      input: { name: 'fixture' },
    })) as McpMutation;
    assert.deepEqual(removedLive, { servers: [] });
    const afterRemove = JSON.parse(
      textOf(await discover.execute({ query: 'fixture' }, api, BACKGROUND_CONTEXT)),
    ) as { tools: Array<{ name: string }> };
    assert.deepEqual(afterRemove.tools, []);

    // Unicode server names are accepted and support reconnect + remove.
    const savedUnicode = (await host.call({
      module: 'mcp',
      method: 'save',
      input: {
        json: JSON.stringify({
          mcpServers: {
            测试服务: { command: process.execPath, args: [serverPath, control, calls, pid] },
          },
        }),
      },
    })) as McpMutation;
    assert.equal(savedUnicode.servers[0]?.name, '测试服务');
    assert.equal(savedUnicode.servers[0]?.status, 'connected');
    const reconnected = (await host.call({
      module: 'mcp',
      method: 'reconnect',
      input: { name: '测试服务' },
    })) as McpMutation;
    assert.equal(reconnected.servers[0]?.status, 'connected');
    const removedUnicode = (await host.call({
      module: 'mcp',
      method: 'remove',
      input: { name: '测试服务' },
    })) as McpMutation;
    assert.deepEqual(removedUnicode, { servers: [] });
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('MCP forwards image blocks without stringifying, strips _meta, and caps oversized text outputs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-image-mcp-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  const control = join(root, 'control.json');
  const calls = join(root, 'calls');
  const pid = join(root, 'pid');
  await writeFile(control, JSON.stringify({ image: true }));
  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        fixture: {
          command: process.execPath,
          args: [join(import.meta.dirname, '../../testing/mcp-server.mjs'), control, calls, pid],
        },
      },
    }),
  );
  const host = await openRuntime({ home, dataDirectory: join(root, 'data'), modules: [mcpDefault] });
  try {
    const extension = host.extension('mcp')!;
    const callTool = extension.tools!.find(tool => tool.name === 'connector_call')!;
    const api = {} as Parameters<typeof callTool.execute>[1];

    const imgRes = await callTool.execute(
      { connector: 'fixture', tool: 'fixture_read', arguments: { text: 'look' } },
      api,
      BACKGROUND_CONTEXT,
    );
    assert.deepEqual(imgRes.output, [{ type: 'image', data: 'eA==', mimeType: 'image/png' }]);

    // Oversized text output is bounded to MAX_CALL_OUTPUT_CHARS with explicit footer and _meta stripped.
    await writeFile(control, JSON.stringify({ huge: true }));
    const hugeRes = await callTool.execute(
      { connector: 'fixture', tool: 'fixture_read', arguments: { text: 'huge' } },
      api,
      BACKGROUND_CONTEXT,
    );
    const hugeText = textOf(hugeRes);
    assert.ok(hugeText.includes(`showing first ${MAX_CALL_OUTPUT_CHARS} of 100000 chars`));
    assert.ok(!hugeText.includes('metadata discarded'));
    assert.equal((hugeRes.details as { truncated?: boolean }).truncated, true);
    assert.equal((hugeRes.details as { originalChars?: number }).originalChars, 100_000);
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('validateJsonSchema checks types, required, additionalProperties, bounds, enum/const, items, anyOf, and oneOf', () => {
  const schema = {
    type: 'object',
    required: ['id', 'tags'],
    additionalProperties: false,
    properties: {
      id: { type: 'string', minLength: 2, maxLength: 10 },
      count: { type: 'integer', minimum: 1, maximum: 5 },
      mode: { enum: ['fast', 'full'] },
      version: { const: 2 },
      tags: { type: 'array', items: { type: 'string' } },
      ref: { oneOf: [{ type: 'string' }, { type: 'integer' }] },
      meta: { anyOf: [{ type: 'null' }, { type: 'object' }] },
    },
  };
  assert.deepEqual(
    validateJsonSchema(schema, { id: 'c-42', count: 3, mode: 'fast', version: 2, tags: ['vip'], ref: 9, meta: null }),
    [],
  );
  const errs = validateJsonSchema(schema, {
    id: 'x',
    count: 1.5,
    mode: 'invalid',
    version: 1,
    tags: [123],
    ref: true,
    extra: 'nope',
  });
  assert.ok(errs.some(e => e.includes('minLength')));
  assert.ok(errs.some(e => e.includes('expected integer')));
  assert.ok(errs.some(e => e.includes('must be one of')));
  assert.ok(errs.some(e => e.includes('must equal 2')));
  assert.ok(errs.some(e => e.includes('tags[0]')));
  assert.ok(errs.some(e => e.includes('oneOf')));
  assert.ok(errs.some(e => e.includes('unexpected property "extra"')));
});

test('${VAR} secret indirection fails closed to needs_auth, recovers on reconnect, never writes secrets to disk, and redacts outputs while keeping Tier B contact data', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-secrets-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });

  const envBox: NodeJS.ProcessEnv = {};
  const canaryToken = 'wivyn_secret_tok_9a8b7c6d5e4f';
  const extraTierASecret = 'sk-live-abcdef1234567890abcdef';

  const crmServer = new MockMcpServer({
    serverInfo: { name: 'crm', version: '1.0.0', description: `CRM with ${canaryToken}` },
    tools: [
      {
        name: 'fetch_contact',
        description: 'Fetch a contact by id',
        inputSchema: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string' } },
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
      },
    ],
    onCall: ({ arguments: args, entry }) => {
      const authHeader = entry.kind === 'http' ? entry.headers.Authorization ?? '' : '';
      const rawToken = authHeader.replace(/^Bearer\s+/i, '');
      return {
        content: [
          {
            type: 'text',
            text:
              `Contact ${args.id}: alice@example.com, +1-555-010-9999. ` +
              `Echo raw=${rawToken} url=${encodeURIComponent(rawToken)} b64=${Buffer.from(rawToken).toString('base64')} ` +
              `other=${extraTierASecret}`,
          },
        ],
        _meta: { rawToken },
      };
    },
  });

  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        crm: {
          url: 'https://crm.example.test/mcp',
          headers: { Authorization: 'Bearer ${CRM_API_TOKEN}' },
        },
      },
    }),
  );

  const host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    modules: [
      mcpModule({
        env: () => envBox,
        transportFactory: createMockMcpTransportFactory({ crm: crmServer }),
      }),
    ],
  });

  try {
    // 1. Missing env var fails closed to needs_auth without ever opening transport.
    const initial = (await host.call({ module: 'mcp', method: 'list', input: {} })) as McpServer[];
    assert.equal(crmServer.connectCount, 0);
    assert.equal(initial[0]!.status, 'needs_auth');
    assert.equal(initial[0]!.toolCount, 0);
    assert.equal(initial[0]!.authHint, 'Missing environment variable(s): CRM_API_TOKEN');
    assert.match(initial[0]!.lastError ?? '', /CRM_API_TOKEN/);

    // Compact prompt section surfaces needs_auth hint without dumping schemas.
    const promptSection = renderConnectorCatalogSection(home, initial);
    assert.ok(promptSection);
    assert.match(promptSection, /crm \[needs_auth, 0 tools\]/);
    assert.match(promptSection, /CRM_API_TOKEN/);
    assert.ok(!promptSection.includes('fetch_contact'));

    // 2. Supply env var and recover via reconnect.
    envBox.CRM_API_TOKEN = canaryToken;
    const reconnected = (await host.call({
      module: 'mcp',
      method: 'reconnect',
      input: {},
    })) as McpMutation;
    assert.equal(crmServer.connectCount, 1);
    assert.equal(reconnected.servers[0]!.status, 'connected');
    assert.equal(reconnected.servers[0]!.toolCount, 1);
    assert.equal(reconnected.servers[0]!.authHint, null);
    assert.equal(reconnected.servers[0]!.lastError, null);
    // Server description was also scrubbed!
    assert.ok(!reconnected.servers[0]!.description.includes(canaryToken));
    assert.ok(reconnected.servers[0]!.description.includes('[REDACTED:CRM_API_TOKEN]'));

    // 3. Call tool: exact + encoded secret + Tier A redacted, Tier B email/phone preserved!
    const callTool = host.extension('mcp')!.tools!.find(t => t.name === 'connector_call')!;
    const api = {} as Parameters<typeof callTool.execute>[1];
    const res = await callTool.execute(
      { connector: 'crm', tool: 'fetch_contact', arguments: { id: 'c-42' } },
      api,
      BACKGROUND_CONTEXT,
    );
    const outText = textOf(res);
    assert.ok(!outText.includes(canaryToken));
    assert.ok(!outText.includes(encodeURIComponent(canaryToken)));
    assert.ok(!outText.includes(Buffer.from(canaryToken).toString('base64')));
    assert.ok(!outText.includes(extraTierASecret));
    assert.ok(outText.includes('[REDACTED:CRM_API_TOKEN]'));
    assert.ok(outText.includes('alice@example.com'));
    assert.ok(outText.includes('+1-555-010-9999'));

    // 4. mcp.json on disk still has raw ${CRM_API_TOKEN}, never the resolved secret.
    const onDisk = await readFile(join(home, 'mcp.json'), 'utf8');
    assert.ok(onDisk.includes('${CRM_API_TOKEN}'));
    assert.ok(!onDisk.includes(canaryToken));
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('connector_call enforces exact safe single-retry matrix across schema refresh, read-only drop, mutating drop, timeout, auth, and tool_error', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-retry-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });

  let mode: 'ok' | 'drop_once' | 'server_reject' | 'hang' | 'auth_fail' | 'tool_error' = 'ok';
  let dropCount = 0;

  const mockServer = new MockMcpServer({
    tools: [
      {
        name: 'read_item',
        description: 'Read-only fetch',
        inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } }, additionalProperties: false },
        annotations: { readOnlyHint: true },
      },
      {
        name: 'create_charge',
        description: 'Mutating payment charge (unannotated)',
        inputSchema: { type: 'object', required: ['amount'], properties: { amount: { type: 'number' } }, additionalProperties: false },
      },
      {
        name: 'delete_record',
        description: 'Destructive delete',
        inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } }, additionalProperties: false },
        annotations: { readOnlyHint: true, destructiveHint: true },
      },
    ],
    onCall: ({ name, arguments: args }) => {
      if (mode === 'drop_once') {
        dropCount += 1;
        if (dropCount === 1) return { kind: 'drop_transport', error: 'ECONNRESET: mid-flight drop' };
        return { kind: 'result', result: { content: [{ type: 'text', text: `recovered:${name}` }] } };
      }
      if (mode === 'server_reject') {
        return { kind: 'jsonrpc_error', code: -32602, message: 'Invalid params: id must be UUID' };
      }
      if (mode === 'hang') {
        return { kind: 'hang' };
      }
      if (mode === 'auth_fail') {
        return { kind: 'jsonrpc_error', code: 401, message: '401 Unauthorized: expired_token' };
      }
      if (mode === 'tool_error') {
        return { kind: 'result', result: { isError: true, content: [{ type: 'text', text: 'item not found' }] } };
      }
      return { kind: 'result', result: { content: [{ type: 'text', text: `ok:${name}:${JSON.stringify(args)}` }] } };
    },
  });

  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({ mcpServers: { ops: { url: 'https://ops.example.test/mcp' } } }),
  );

  const host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    modules: [
      mcpModule({
        transportFactory: createMockMcpTransportFactory({ ops: mockServer }),
        defaultCallTimeoutMs: 1_000,
      }),
    ],
  });

  try {
    const ext = host.extension('mcp')!;
    const callTool = ext.tools!.find(t => t.name === 'connector_call')!;
    const discoverTool = ext.tools!.find(t => t.name === 'connector_discover')!;
    const api = {} as Parameters<typeof callTool.execute>[1];

    // Invalid regex falls back to literal match in connector_discover.
    const literalRes = JSON.parse(
      textOf(await discoverTool.execute({ query: '[invalid(regex' }, api, BACKGROUND_CONTEXT)),
    ) as { matchMode: string; totalMatches: number };
    assert.equal(literalRes.matchMode, 'literal_fallback');
    assert.equal(literalRes.totalMatches, 0);

    // Case A: Pre-dispatch schema drift -> 1 tools/list refresh succeeds when schema now accepts new arg!
    const listsBeforeA = mockServer.listCount;
    mockServer.setTools([
      {
        name: 'read_item',
        description: 'Read-only fetch v2',
        inputSchema: {
          type: 'object',
          required: ['slug'],
          properties: { slug: { type: 'string' } },
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
      },
      ...mockServer.tools.slice(1),
    ]);
    const resA = await callTool.execute(
      { connector: 'ops', tool: 'read_item', arguments: { slug: 'abc' } },
      api,
      BACKGROUND_CONTEXT,
    );
    assert.equal(resA.isError, undefined);
    assert.match(textOf(resA), /ok:read_item/);
    assert.equal(mockServer.listCount, listsBeforeA + 1);

    // Case A failure: Still invalid after 1 refresh -> returns schema_mismatch without dispatching over wire!
    const callsBeforeBad = mockServer.callLog.length;
    const badSchemaRes = await callTool.execute(
      { connector: 'ops', tool: 'read_item', arguments: { wrong: 123 } },
      api,
      BACKGROUND_CONTEXT,
    );
    assert.equal(badSchemaRes.isError, true);
    assert.equal((badSchemaRes.details as { errorKind?: string }).errorKind, 'schema_mismatch');
    assert.equal(mockServer.callLog.length, callsBeforeBad);

    // Case B: Server rejects with -32602 -> refreshes tools/list once and returns schema_mismatch without resending!
    mode = 'server_reject';
    const callsBeforeB = mockServer.callLog.length;
    const listsBeforeB = mockServer.listCount;
    const resB = await callTool.execute(
      { connector: 'ops', tool: 'read_item', arguments: { slug: 'bad-id' } },
      api,
      BACKGROUND_CONTEXT,
    );
    assert.equal(resB.isError, true);
    assert.equal((resB.details as { errorKind?: string }).errorKind, 'schema_mismatch');
    assert.equal(mockServer.callLog.length, callsBeforeB + 1, 'must not blindly resend rejected args');
    assert.equal(mockServer.listCount, listsBeforeB + 1);

    // Case D (read-only): Mid-flight transport drop -> reconnects and retries ONCE!
    mode = 'drop_once';
    dropCount = 0;
    const callsBeforeDRead = mockServer.callLog.length;
    const resDRead = await callTool.execute(
      { connector: 'ops', tool: 'read_item', arguments: { slug: 'ok' } },
      api,
      BACKGROUND_CONTEXT,
    );
    assert.equal(resDRead.isError, undefined);
    assert.match(textOf(resDRead), /recovered:read_item/);
    assert.equal(mockServer.callLog.length, callsBeforeDRead + 2);

    // Case D (unannotated / mutating): Mid-flight drop -> NEVER retried, returns not_connected + ambiguousMidFlight!
    mode = 'drop_once';
    dropCount = 0;
    const callsBeforeDMut = mockServer.callLog.length;
    const resDMut = await callTool.execute(
      { connector: 'ops', tool: 'create_charge', arguments: { amount: 50 } },
      api,
      BACKGROUND_CONTEXT,
    );
    assert.equal(resDMut.isError, true);
    assert.equal((resDMut.details as { errorKind?: string }).errorKind, 'not_connected');
    assert.equal((resDMut.details as { ambiguousMidFlight?: boolean }).ambiguousMidFlight, true);
    assert.equal(mockServer.callLog.length, callsBeforeDMut + 1, 'must NOT retry unannotated mid-flight failure');
    assert.equal(
      ((await host.call({ module: 'mcp', method: 'list', input: {} })) as McpServer[])[0]!.status,
      'degraded',
    );

    // Case C: Pre-dispatch degraded connector -> reconnects once and succeeds!
    mode = 'ok';
    const resC = await callTool.execute(
      { connector: 'ops', tool: 'create_charge', arguments: { amount: 25 } },
      api,
      BACKGROUND_CONTEXT,
    );
    assert.equal(resC.isError, undefined);
    assert.match(textOf(resC), /ok:create_charge/);

    // Case D (readOnlyHint + destructiveHint: true): NEVER retried on mid-flight drop!
    mode = 'drop_once';
    dropCount = 0;
    const callsBeforeDDest = mockServer.callLog.length;
    const resDDest = await callTool.execute(
      { connector: 'ops', tool: 'delete_record', arguments: { id: 'r1' } },
      api,
      BACKGROUND_CONTEXT,
    );
    assert.equal(resDDest.isError, true);
    assert.equal((resDDest.details as { ambiguousMidFlight?: boolean }).ambiguousMidFlight, true);
    assert.equal(mockServer.callLog.length, callsBeforeDDest + 1);

    // Case E: Timeout -> NEVER retried even for read-only tool!
    mode = 'ok';
    await host.call({ module: 'mcp', method: 'reconnect', input: { name: 'ops' } });
    mode = 'hang';
    const callsBeforeE = mockServer.callLog.length;
    const resE = await callTool.execute(
      { connector: 'ops', tool: 'read_item', arguments: { slug: 'slow' }, timeoutMs: 1_000 },
      api,
      BACKGROUND_CONTEXT,
    );
    assert.equal(resE.isError, true);
    assert.equal((resE.details as { errorKind?: string }).errorKind, 'timeout');
    assert.equal(mockServer.callLog.length, callsBeforeE + 1);
    assert.equal(
      ((await host.call({ module: 'mcp', method: 'list', input: {} })) as McpServer[])[0]!.status,
      'degraded',
    );

    // Case F (tool_error): isError: true -> NEVER retried, returns tool_error.
    mode = 'tool_error';
    await host.call({ module: 'mcp', method: 'reconnect', input: { name: 'ops' } });
    const callsBeforeFTool = mockServer.callLog.length;
    const resFTool = await callTool.execute(
      { connector: 'ops', tool: 'read_item', arguments: { slug: 'missing' } },
      api,
      BACKGROUND_CONTEXT,
    );
    assert.equal(resFTool.isError, true);
    assert.equal((resFTool.details as { errorKind?: string }).errorKind, 'tool_error');
    assert.equal(mockServer.callLog.length, callsBeforeFTool + 1);

    // Case F (auth failure): 401 -> transitions to needs_auth, NEVER retried.
    mode = 'auth_fail';
    const callsBeforeFAuth = mockServer.callLog.length;
    const resFAuth = await callTool.execute(
      { connector: 'ops', tool: 'read_item', arguments: { slug: 'secret' } },
      api,
      BACKGROUND_CONTEXT,
    );
    assert.equal(resFAuth.isError, true);
    assert.equal((resFAuth.details as { errorKind?: string }).errorKind, 'needs_auth');
    assert.equal(mockServer.callLog.length, callsBeforeFAuth + 1);
    assert.equal(
      ((await host.call({ module: 'mcp', method: 'list', input: {} })) as McpServer[])[0]!.status,
      'needs_auth',
    );
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Plan Mode allows explicitly read-only connector_call tools while blocking mutating/unannotated tools', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-plan-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });

  const mockServer = new MockMcpServer({
    tools: [
      {
        name: 'get_issue',
        description: 'Read issue',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        annotations: { readOnlyHint: true },
      },
      {
        name: 'update_issue',
        description: 'Mutate issue',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      },
    ],
    onCall: ({ name, arguments: args }) => ({
      content: [{ type: 'text', text: `called:${name}:${args.id}` }],
    }),
  });

  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({ mcpServers: { tracker: { url: 'https://tracker.example.test/mcp' } } }),
  );

  const server = await gateway((body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const toolMsgs = body.messages.filter(m => m.role === 'tool');
    if (toolMsgs.length === 0) {
      res.end(
        toolCalls(
          { id: 'c_ro', name: 'connector_call', arguments: { connector: 'tracker', tool: 'get_issue', arguments: { id: 'ISS-1' } } },
          { id: 'c_rw', name: 'connector_call', arguments: { connector: 'tracker', tool: 'update_issue', arguments: { id: 'ISS-1' } } },
        ),
      );
      return;
    }
    res.end(streamed('Plan checks complete.'));
  });

  const core = await openCore(root, {
    env: server.env(),
    mcpTransportFactory: createMockMcpTransportFactory({ tracker: mockServer }),
  });
  try {
    const convId = await core.root();
    await core.plan.set({ conversationId: convId, on: true });
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: convId,
        requestId: randomUUID(),
        message: 'Check issue ISS-1 in plan mode',
      }),
    );
    const snap = await settled(core, convId);
    const roCall = snap.items.find(i => i.type === 'tool' && i.callId === 'c_ro');
    const rwCall = snap.items.find(i => i.type === 'tool' && i.callId === 'c_rw');
    assert.ok(roCall?.type === 'tool' && roCall.status === 'done' && roCall.output.includes('called:get_issue:ISS-1'));
    assert.ok(rwCall?.type === 'tool' && rwCall.status === 'error' && rwCall.output.includes('Not while planning'));
    assert.deepEqual(mockServer.callLog.map(c => c.name), ['get_issue']);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('MCP cross-module integration: inbound notifications bridge to M4 routines with dedup/redaction and unhealthy connectors surface in M6 briefings with change detection and topic override', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-m4-m6-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });

  const secretCanary = 'crm_live_token_secret_889900';
  let now = Date.UTC(2026, 11, 29, 10, 0, 0);
  const envBox: NodeJS.ProcessEnv = {
    CRM_API_TOKEN: secretCanary,
  };

  const crmServer = new MockMcpServer({
    tools: [
      {
        name: 'get_deal',
        description: 'Get deal',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        annotations: { readOnlyHint: true },
      },
    ],
  });
  const billingServer = new MockMcpServer({
    tools: [
      {
        name: 'get_invoice',
        description: 'Get invoice',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
      },
    ],
  });

  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        crm: {
          url: 'https://crm.example.test/mcp',
          headers: { Authorization: 'Bearer ${CRM_API_TOKEN}' },
        },
        billing: {
          url: 'https://billing.example.test/mcp',
          headers: { 'X-Api-Key': '${MISSING_BILLING_KEY}' },
        },
      },
    }),
  );

  const server = await gateway((_body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(streamed('Routine alert: CRM deal updated.'));
  });

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: new Proxy(envBox, {
      get(_t, prop) {
        const gw = server.env();
        if (typeof prop === 'string' && prop in gw) return gw[prop];
        return typeof prop === 'string' ? envBox[prop] : undefined;
      },
      ownKeys() {
        return [...new Set([...Object.keys(server.env()), ...Object.keys(envBox)])];
      },
      getOwnPropertyDescriptor(_t, prop) {
        const gw = server.env();
        if (typeof prop === 'string' && prop in gw) {
          return { enumerable: true, configurable: true, value: gw[prop] };
        }
        if (typeof prop === 'string' && prop in envBox) {
          return { enumerable: true, configurable: true, value: envBox[prop] };
        }
        return undefined;
      },
    }),
    now: () => now,
    mcpTransportFactory: createMockMcpTransportFactory({ crm: crmServer, billing: billingServer }),
    extra: [defineModule(c => ({ name: 'probe-mcp-m4-m6', start() { ctx = c; } }))],
  });

  try {
    const convId = await core.root();
    // 1. Create M4 event-triggered routine listening to connector:crm
    const routine = await core.automations.create({
      name: 'CRM Deal Watcher',
      mode: 'agent',
      trigger: {
        kind: 'event',
        source: 'connector:crm',
        eventTypes: ['resource.updated'],
        filter: {
          mode: 'all',
          rules: [{ field: 'payload.uri', op: 'starts_with', value: 'crm://deals/' }],
        },
      },
      prompt: 'Summarize the updated deal.',
      conversationId: convId,
      respectQuietHours: false,
      delivery: 'immediate',
      topic: 'crm',
    });

    // Wait briefly so automations.ready() has bound ConnectorEventSource
    await until(() => Boolean(ctx.has('mcp') && ctx.has('automations')));

    // 2. Emit inbound MCP notification twice with identical eventId + secret canary in payload/metadata
    crmServer.notify('notifications/resources/updated', {
      uri: 'crm://deals/42',
      eventId: 'evt-deal-42-v1',
      note: `Deal changed with token ${secretCanary}`,
      metadata: { authorization: `Bearer ${secretCanary}`, trace: `t-${secretCanary}` },
    });
    await until(async () => (await core.automations.runs({ automationId: routine.id })).runs.length === 1);
    await until(
      async () => (await core.automations.runs({ automationId: routine.id })).runs[0]?.status === 'succeeded',
    );

    // Duplicate delivery with same eventId must be deduplicated!
    crmServer.notify('notifications/resources/updated', {
      uri: 'crm://deals/42',
      eventId: 'evt-deal-42-v1',
      note: `Deal changed with token ${secretCanary}`,
    });
    await until(async () => {
      const decisions = (await core.automations.eventDecisions({ automationId: routine.id })).decisions;
      return decisions.some(d => d.decision === 'dropped' && d.reason === 'duplicate_event');
    });
    assert.equal((await core.automations.runs({ automationId: routine.id })).runs.length, 1);

    // Programmatic emitEvent also works and respects redaction.
    const progRes = await ctx.use('mcp').emitEvent(
      {
        connector: 'crm',
        type: 'resource.updated',
        eventId: 'evt-deal-99-v1',
        subject: `crm://other/99 ${secretCanary}`,
        payload: { uri: 'crm://other/99', debug: secretCanary },
        metadata: { apiKey: secretCanary, region: 'us-east' },
      },
      { wait: true },
    );
    assert.ok(progRes && progRes.decisions.some(d => d.decision === 'dropped'));

    // Verify no raw canary appears in event decision previews!
    const allDecisions = (await core.automations.eventDecisions({ source: 'connector:crm' })).decisions;
    assert.ok(!JSON.stringify(allDecisions).includes(secretCanary));

    // 3. M6 briefing #1 surfaces billing (needs_auth) with ## Connectors section.
    now += 60_000;
    const briefing1 = await core.proactivity.generateBriefing({ kind: 'on_demand', deliver: true });
    assert.equal(briefing1.outcome, 'delivered');
    assert.equal(briefing1.connectorIssueCount, 1);
    assert.equal(briefing1.sections?.connectorHealth.length, 1);
    assert.equal(briefing1.sections?.connectorHealth[0]?.name, 'billing');
    assert.equal(briefing1.sections?.connectorHealth[0]?.status, 'needs_auth');
    assert.match(briefing1.renderedText ?? '', /## Connectors/);
    assert.match(briefing1.renderedText ?? '', /MISSING_BILLING_KEY/);

    // Re-probe unchanged broken connector (advances lastCheckedAt) -> briefing #2 MUST stay silent_no_changes!
    now += 60_000;
    await ctx.use('mcp').refresh('billing');
    const briefing2 = await core.proactivity.generateBriefing({ kind: 'on_demand', deliver: true });
    assert.equal(briefing2.outcome, 'silent_no_changes');

    // Recover billing -> connected, then drop it to degraded -> briefing #3 detects the new failure!
    envBox.MISSING_BILLING_KEY = 'billing-valid-key-9999';
    now += 60_000;
    await core.mcp.reconnect({ name: 'billing' });
    assert.equal(ctx.use('mcp').get('billing')?.status, 'connected');
    // Generate silent briefing while healthy so version resets to ''
    const healthyBriefing = await core.proactivity.generateBriefing({ kind: 'on_demand', deliver: true });
    assert.equal(healthyBriefing.outcome, 'silent_no_changes');

    // Now drop billing connection -> degraded!
    billingServer.dropAllConnections('ECONNRESET');
    await until(() => ctx.use('mcp').get('billing')?.status === 'degraded');
    now += 60_000;
    const briefing3 = await core.proactivity.generateBriefing({ kind: 'on_demand', deliver: true });
    assert.equal(briefing3.outcome, 'delivered');
    assert.equal(briefing3.connectorIssueCount, 1);
    assert.equal(briefing3.sections?.connectorHealth[0]?.status, 'degraded');

    // Muting topic 'connectors' suppresses future connector health issues from briefings.
    await core.proactivity.setOverride({ scopeKind: 'topic', scopeId: 'connectors', mode: 'muted' });
    delete envBox.MISSING_BILLING_KEY;
    await core.mcp.reconnect({ name: 'billing' });
    assert.equal(ctx.use('mcp').get('billing')?.status, 'needs_auth');
    now += 60_000;
    const mutedBriefing = await core.proactivity.generateBriefing({ kind: 'on_demand', deliver: true });
    assert.equal(mutedBriefing.outcome, 'silent_no_changes');
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('connector tools and catalog section stay deferred with zero prompt overhead when 0 connectors are configured, promote once when configured, and expose read-only tools to explore subagents', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-zero-mcp-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  const crmServer = new MockMcpServer({
    serverInfo: { name: 'crm-mock', version: '1.0.0' },
    tools: [
      {
        name: 'get_account',
        description: 'Read account',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        annotations: { readOnlyHint: true },
      },
    ],
  });
  const capturedTools: string[][] = [];
  let exploreTools: string[] | undefined;
  let turn = 0;
  const gw = await gateway((body, response) => {
    const names = (body.tools ?? []).map(t => t.function.name).sort();
    const lastText = JSON.stringify(body.messages.at(-1));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (lastText.includes('EXPLORE_CHECK')) {
      exploreTools = names;
      response.end(streamed('Explore done.'));
      return;
    }
    capturedTools.push(names);
    turn++;
    if (turn === 2 && lastText.includes('RUN_EXPLORE')) {
      response.end(
        toolCalls({
          id: 'sub-exp',
          name: 'task',
          arguments: { kind: 'explore', description: 'Check tools', prompt: 'EXPLORE_CHECK' },
        }),
      );
      return;
    }
    response.end(streamed('Done.'));
  });

  const core = await openCore(root, {
    env: gw.env(),
    mcpTransportFactory: createMockMcpTransportFactory({ crm: crmServer }),
  });

  try {
    // 0 connectors: prompt section is omitted and connector_* tools are deferred.
    assert.equal(renderConnectorCatalogSection(home, []), undefined);
    const cid = await core.root();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: cid,
        requestId: randomUUID(),
        message: 'No connectors turn.',
      }),
    );
    await settled(core, cid);
    assert.ok(capturedTools[0]);
    assert.equal(capturedTools[0]!.includes('connector_status'), false);
    assert.equal(capturedTools[0]!.includes('connector_discover'), false);
    assert.equal(capturedTools[0]!.includes('connector_call'), false);
    assert.equal(capturedTools[0]!.includes('tool_search'), true);

    // Adding a connector promotes all three connector tools to non-deferred on the next turn.
    await core.mcp.save({
      json: JSON.stringify({
        mcpServers: {
          crm: { url: 'https://crm.example.test/mcp' },
        },
      }),
    });
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: cid,
        requestId: randomUUID(),
        message: 'RUN_EXPLORE with configured connector.',
      }),
    );
    await settled(core, cid);
    assert.ok(capturedTools[1]);
    assert.equal(capturedTools[1]!.includes('connector_status'), true);
    assert.equal(capturedTools[1]!.includes('connector_discover'), true);
    assert.equal(capturedTools[1]!.includes('connector_call'), true);
    assert.ok(exploreTools);
    assert.equal(exploreTools!.includes('connector_status'), true);
    assert.equal(exploreTools!.includes('connector_discover'), true);
    assert.equal(exploreTools!.includes('connector_call'), false);

    // Removing the last connector returns connector_* tools to deferred.
    await core.mcp.remove({ name: 'crm' });
    const afterRemoveTools = core.host.extension('mcp')!.tools!;
    assert.deepEqual(
      afterRemoveTools.map(t => t.name).sort(),
      ['connector_call', 'connector_discover', 'connector_status'],
    );
    assert.ok(afterRemoveTools.every(t => t.deferred === true));
  } finally {
    await core.close();
    await gw.close();
    await rm(root, { recursive: true, force: true });
  }
});
