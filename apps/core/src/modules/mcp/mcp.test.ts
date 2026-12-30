import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Transport } from '@modelcontextprotocol/client';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { SubmissionSchema, type McpMutation, type McpServer } from '@wivyn/protocol';
import { openRuntime } from '../../runtime/runtime.js';
import { PI_MAX_TOOL_OUTPUT_BYTES } from '../../runtime/tool-output.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import { createMockMcpTransportFactory, MockMcpServer } from '../../testing/mock-mcp.js';
import mcpDefault, { mcpModule } from './index.js';
import { formatCallOutput, MAX_SCHEMA_MISMATCH_INPUT_SCHEMA_CHARS } from './call.js';
import {
  buildProgrammaticEvent,
  CONNECTOR_EVENT_BUFFER_MAX,
  ConnectorEventSource,
  normalizeNotification,
} from './events.js';
import { EMPTY_SECRET_BAG, resolveServerEntry, scrubConnectorJsonBlock, scrubConnectorText, scrubConnectorValue } from './secrets.js';
import { MAX_DISCOVER_OUTPUT_CHARS, renderConnectorCatalogSection } from './tools.js';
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

    // Oversized text output uses head+tail truncation with spill file and _meta stripped.
    await writeFile(control, JSON.stringify({ huge: true }));
    const hugeRes = await callTool.execute(
      { connector: 'fixture', tool: 'fixture_read', arguments: { text: 'huge' } },
      api,
      BACKGROUND_CONTEXT,
    );
    const hugeText = textOf(hugeRes);
    assert.match(hugeText, /\[\.\.\. \d+ chars \/ \d+ lines omitted \(original: 100000 chars, \d+ lines\) \.\.\.\]/);
    assert.match(hugeText, /\[full output saved to .+; use read with offset\/limit\]/);
    assert.ok(!hugeText.includes('metadata discarded'));
    const hugeDetails = hugeRes.details as { truncated?: boolean; originalChars?: number; spillPath?: string };
    assert.equal(hugeDetails.truncated, true);
    assert.equal(hugeDetails.originalChars, 100_000);
    assert.ok(hugeDetails.spillPath, 'expected spillPath in connector_call details');
    const spilledFull = await readFile(hugeDetails.spillPath!, 'utf8');
    assert.equal(spilledFull.length, 100_000);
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

    // Cache-stable prompt catalog lists configured connector names without volatile health, tool counts, or hints.
    const promptSection = renderConnectorCatalogSection(home, initial);
    assert.ok(promptSection);
    assert.match(promptSection, /- crm\b/);
    assert.ok(!promptSection.includes('needs_auth'));
    assert.ok(!promptSection.includes('0 tools'));
    assert.ok(!promptSection.includes('CRM_API_TOKEN'));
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
  const gw = await gateway((body, response) => {
    const names = (body.tools ?? []).map(t => t.function.name).sort();
    const lastText = JSON.stringify(body.messages.at(-1));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (lastText.includes('Message Type: FINAL_ANSWER')) {
      response.end(streamed('Done.'));
      return;
    }
    if (lastText.includes('EXPLORE_CHECK')) {
      exploreTools = names;
      response.end(streamed('Explore done.'));
      return;
    }
    capturedTools.push(names);
    if (lastText.includes('RUN_EXPLORE')) {
      response.end(
        toolCalls({
          id: 'sub-exp',
          name: 'spawn_agent',
          arguments: { task_name: 'explore_check', message: 'EXPLORE_CHECK' },
        }),
      );
      return;
    }
    if (lastText.includes('agent_path')) {
      response.end(
        toolCalls({
          id: 'sub-wait',
          name: 'wait_agent',
          arguments: {},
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
        message: 'Check configured connector tools.',
      }),
    );
    await settled(core, cid);
    assert.ok(capturedTools[1]);
    assert.equal(capturedTools[1]!.includes('connector_status'), true);
    assert.equal(capturedTools[1]!.includes('connector_discover'), true);
    assert.equal(capturedTools[1]!.includes('connector_call'), true);

    // Plan mode subagent receives read-only connector discovery/status tools without connector_call.
    await core.plan.set({ conversationId: cid, on: true });
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: cid,
        requestId: randomUUID(),
        message: 'RUN_EXPLORE with configured connector.',
      }),
    );
    await settled(core, cid);
    await core.plan.set({ conversationId: cid, on: false });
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

test('High 1: detached runtime removal never reconnects and concurrent degraded calls share single-flight connect', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-h1-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });

  let holdFirstCall = true;
  let firstCallStarted: (() => void) | undefined;
  const firstCallEntered = new Promise<void>(resolve => {
    firstCallStarted = resolve;
  });

  const slowServer = new MockMcpServer({
    tools: [
      {
        name: 'read_status',
        description: 'Read status',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
      },
    ],
    onCall: async () => {
      if (holdFirstCall) {
        holdFirstCall = false;
        firstCallStarted?.();
        return { kind: 'hang' };
      }
      return { kind: 'result', result: { content: [{ type: 'text', text: 'ok' }] } };
    },
  });

  const sharedServer = new MockMcpServer({
    tools: [
      {
        name: 'ping',
        description: 'Ping',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
      },
    ],
    onCall: () => ({ kind: 'result', result: { content: [{ type: 'text', text: 'pong' }] } }),
  });

  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        ephemeral: { url: 'https://ephemeral.example.test/mcp' },
        shared: { url: 'https://shared.example.test/mcp' },
      },
    }),
  );

  const host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    modules: [
      mcpModule({
        transportFactory: createMockMcpTransportFactory({
          ephemeral: slowServer,
          shared: sharedServer,
        }),
      }),
    ],
  });

  try {
    const callTool = host.extension('mcp')!.tools!.find(t => t.name === 'connector_call')!;
    const api = {} as Parameters<typeof callTool.execute>[1];

    // 1. In-flight read-only call + concurrent mcp.remove must NOT spawn a reconnect.
    assert.equal(slowServer.connectCount, 1);
    const inFlight = callTool.execute(
      { connector: 'ephemeral', tool: 'read_status', arguments: {} },
      api,
      BACKGROUND_CONTEXT,
    );
    await firstCallEntered;
    const removePromise = host.call({ module: 'mcp', method: 'remove', input: { name: 'ephemeral' } });
    const [callRes] = await Promise.all([inFlight, removePromise]);
    assert.equal(callRes.isError, true);
    assert.equal((callRes.details as { errorKind?: string }).errorKind, 'not_connected');
    assert.equal(slowServer.connectCount, 1, 'removed connector must never reconnect');

    // 2. Two parallel calls against a degraded connector share one single-flight connect.
    const connectsBefore = sharedServer.connectCount;
    sharedServer.dropAllConnections('ECONNRESET');
    await until(async () => {
      const servers = (await host.call({ module: 'mcp', method: 'list', input: {} })) as McpServer[];
      return servers.find(s => s.name === 'shared')?.status === 'degraded';
    });

    const [r1, r2] = await Promise.all([
      callTool.execute({ connector: 'shared', tool: 'ping', arguments: {} }, api, BACKGROUND_CONTEXT),
      callTool.execute({ connector: 'shared', tool: 'ping', arguments: {} }, api, BACKGROUND_CONTEXT),
    ]);
    assert.equal(r1.isError, undefined);
    assert.equal(r2.isError, undefined);
    assert.equal(textOf(r1), 'pong');
    assert.equal(textOf(r2), 'pong');
    assert.equal(
      sharedServer.connectCount,
      connectsBefore + 1,
      'concurrent calls must share a single reconnect',
    );
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('High 2 & Stdio ${VAR}: prototype-chain vars fail closed to needs_auth and stdio env resolves in memory only', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-h2-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });

  const envBox: NodeJS.ProcessEnv = {};
  const protoServer = new MockMcpServer({ tools: [] });
  const stdioServer = new MockMcpServer({
    tools: [
      {
        name: 'echo_env',
        description: 'Echo stdio env',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
      },
    ],
    onCall: ({ entry }) => ({
      content: [{ type: 'text', text: entry.kind === 'stdio' ? `secret=${entry.env.MY_TOKEN ?? ''}` : 'bad' }],
    }),
  });

  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        proto_http: {
          url: 'https://proto.example.test/mcp',
          headers: { Authorization: 'Bearer ${toString}', 'X-Ctor': '${constructor}' },
        },
        stdio_srv: {
          command: 'node',
          args: ['dummy.js'],
          env: { MY_TOKEN: '${STDIO_API_TOKEN}' },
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
        transportFactory: createMockMcpTransportFactory({
          proto_http: protoServer,
          stdio_srv: stdioServer,
        }),
      }),
    ],
  });

  try {
    const servers = (await host.call({ module: 'mcp', method: 'list', input: {} })) as McpServer[];
    const proto = servers.find(s => s.name === 'proto_http')!;
    const stdio = servers.find(s => s.name === 'stdio_srv')!;

    assert.equal(proto.status, 'needs_auth');
    assert.equal(protoServer.connectCount, 0);
    assert.match(proto.authHint ?? '', /constructor/);
    assert.match(proto.authHint ?? '', /toString/);

    assert.equal(stdio.status, 'needs_auth');
    assert.equal(stdioServer.connectCount, 0);
    assert.match(stdio.authHint ?? '', /STDIO_API_TOKEN/);

    // Supply stdio env var -> reconnect succeeds and passes resolved secret in entry.env, never on disk.
    const stdioSecret = 'stdio_secret_canary_776655';
    envBox.STDIO_API_TOKEN = stdioSecret;
    const reconnected = (await host.call({
      module: 'mcp',
      method: 'reconnect',
      input: { name: 'stdio_srv' },
    })) as McpMutation;
    assert.equal(reconnected.servers.find(s => s.name === 'stdio_srv')?.status, 'connected');
    assert.equal(stdioServer.connectCount, 1);
    const lastEntry = stdioServer.lastEntryByConnect.at(-1)!;
    assert.equal(lastEntry.kind, 'stdio');
    if (lastEntry.kind === 'stdio') {
      assert.equal(lastEntry.env.MY_TOKEN, stdioSecret);
    }

    const callTool = host.extension('mcp')!.tools!.find(t => t.name === 'connector_call')!;
    const api = {} as Parameters<typeof callTool.execute>[1];
    const res = await callTool.execute(
      { connector: 'stdio_srv', tool: 'echo_env', arguments: {} },
      api,
      BACKGROUND_CONTEXT,
    );
    assert.ok(!textOf(res).includes(stdioSecret));
    assert.ok(textOf(res).includes('[REDACTED:STDIO_API_TOKEN]'));
    const onDisk = await readFile(join(home, 'mcp.json'), 'utf8');
    assert.ok(onDisk.includes('${STDIO_API_TOKEN}'));
    assert.ok(!onDisk.includes(stdioSecret));
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('High 3: redacts structuredContent/non-text secret keys, object keys, inputSchema/annotations, and M4 eventId while preserving Tier B emails and dedup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-h3-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });

  const canary = 'h3_canary_val_44556677';
  const envBox: NodeJS.ProcessEnv = { H3_TOKEN: canary };

  const srv = new MockMcpServer({
    tools: [
      {
        name: 'inspect_data',
        description: `Inspect data using ${canary}`,
        inputSchema: {
          type: 'object',
          required: ['id'],
          properties: {
            id: { type: 'string', description: `Default key ${canary}` },
          },
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true, title: `Tool ${canary}` },
      },
    ],
    onCall: ({ arguments: args }) => {
      if (args.id === 'non_text') {
        return {
          content: [
            {
              type: 'resource',
              resource: { uri: 'res://1', text: 'bob@example.com', api_key: 'opaque_res_key_123' },
            },
          ],
        };
      }
      return {
        content: [],
        structuredContent: {
          password: 'my_db_password_123',
          api_key: 'opaque_key_999',
          email: 'alice@example.com',
          [`meta_${canary}`]: 'safe_value',
        },
      };
    },
  });

  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        vault: {
          url: 'https://vault.example.test/mcp',
          headers: { Authorization: 'Bearer ${H3_TOKEN}' },
        },
      },
    }),
  );

  const gw = await gateway((_body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(streamed('Event processed.'));
  });
  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: { ...gw.env(), ...envBox },
    mcpTransportFactory: createMockMcpTransportFactory({ vault: srv }),
    extra: [defineModule(c => ({ name: 'probe-h3', start() { ctx = c; } }))],
  });

  try {
    const ext = core.host.extension('mcp')!;
    const discover = ext.tools!.find(t => t.name === 'connector_discover')!;
    const callTool = ext.tools!.find(t => t.name === 'connector_call')!;
    const api = {} as Parameters<typeof callTool.execute>[1];

    // 1. structuredContent redacts password, api_key, and canary object key while keeping Tier B email.
    const scRes = await callTool.execute(
      { connector: 'vault', tool: 'inspect_data', arguments: { id: 'sc' } },
      api,
      BACKGROUND_CONTEXT,
    );
    const scText = textOf(scRes);
    const scParsed = JSON.parse(scText) as Record<string, unknown>;
    assert.equal(scParsed.password, '[REDACTED]');
    assert.equal(scParsed.api_key, '[REDACTED]');
    assert.equal(scParsed.email, 'alice@example.com');
    assert.equal(scParsed['meta_[REDACTED:H3_TOKEN]'], 'safe_value');
    assert.ok(!scText.includes('my_db_password_123'));
    assert.ok(!scText.includes('opaque_key_999'));
    assert.ok(!scText.includes(canary));
    assert.ok(scText.includes('alice@example.com'));
    assert.ok(scText.includes('[REDACTED:H3_TOKEN]'));

    // 2. Non-text content block and fallback output redact secret-named keys while keeping Tier B email.
    const ntRes = await callTool.execute(
      { connector: 'vault', tool: 'inspect_data', arguments: { id: 'non_text' } },
      api,
      BACKGROUND_CONTEXT,
    );
    const ntText = textOf(ntRes);
    assert.ok(!ntText.includes('opaque_res_key_123'));
    assert.ok(ntText.includes('bob@example.com'));

    const fallbackFmt = await formatCallOutput(
      { password: 'fallback_pw_123', email: 'carol@example.com', _meta: { hidden: 'drop' } },
      { entries: [] },
    );
    const fallbackText = textOf(fallbackFmt);
    assert.ok(!fallbackText.includes('fallback_pw_123'));
    assert.ok(!fallbackText.includes('hidden'));
    assert.ok(fallbackText.includes('carol@example.com'));

    // 3. connector_discover (Mode 1 & Mode 2) and schema_mismatch scrub inputSchema and annotations.
    const disc1 = textOf(
      await discover.execute({ connector: 'vault', tool: 'inspect_data' }, api, BACKGROUND_CONTEXT),
    );
    assert.ok(!disc1.includes(canary));
    assert.ok(disc1.includes('[REDACTED:H3_TOKEN]'));

    const disc2 = textOf(
      await discover.execute({ connector: 'vault', includeSchemas: true }, api, BACKGROUND_CONTEXT),
    );
    assert.ok(!disc2.includes(canary));

    const mismatch = textOf(
      await callTool.execute(
        { connector: 'vault', tool: 'inspect_data', arguments: { bad: 1 } },
        api,
        BACKGROUND_CONTEXT,
      ),
    );
    assert.ok(!mismatch.includes(canary));
    assert.ok(mismatch.includes('[REDACTED:H3_TOKEN]'));

    // 4. Explicit eventId containing a resolved secret is scrubbed deterministically and still deduplicates!
    const convId = await core.root();
    const routine = await core.automations.create({
      name: 'Vault Watcher',
      mode: 'agent',
      trigger: { kind: 'event', source: 'connector:vault', eventTypes: ['resource.updated'] },
      prompt: 'Handle vault update.',
      conversationId: convId,
      respectQuietHours: false,
      delivery: 'immediate',
    });

    const firstEmit = await ctx.use('mcp').emitEvent(
      {
        connector: 'vault',
        type: 'resource.updated',
        eventId: `evt-${canary}-1`,
        payload: { uri: 'vault://doc/1' },
        metadata: { [`tag_${canary}`]: 'ok' },
      },
      { wait: true },
    );
    assert.ok(firstEmit?.decisions.some(d => d.decision === 'allowed'));

    const dupEmit = await ctx.use('mcp').emitEvent(
      {
        connector: 'vault',
        type: 'resource.updated',
        eventId: `evt-${canary}-1`,
        payload: { uri: 'vault://doc/1' },
      },
      { wait: true },
    );
    assert.ok(dupEmit?.decisions.some(d => d.decision === 'dropped' && d.reason === 'duplicate_event'));

    const decisions = (await core.automations.eventDecisions({ automationId: routine.id })).decisions;
    assert.ok(!JSON.stringify(decisions).includes(canary));
    assert.ok(decisions.some(d => d.eventId.includes('[REDACTED:H3_TOKEN]')));
  } finally {
    await core.close();
    await gw.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('High 4 & Case E caller abort: exact -32601/-32602 precedence, tightened error heuristics, genuine timeouts, and non-degrading caller abort', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-h4-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });

  let nextAction: () =>
    | { kind: 'jsonrpc_error'; code: number; message: string }
    | { kind: 'hang' }
    | { kind: 'result'; result: { content: Array<{ type: 'text'; text: string }> } } = () => ({
    kind: 'result',
    result: { content: [{ type: 'text', text: 'ok' }] },
  });

  const srv = new MockMcpServer({
    tools: [
      {
        name: 'query_item',
        description: 'Read-only query',
        inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
        annotations: { readOnlyHint: true },
      },
    ],
    onCall: () => nextAction(),
  });

  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({ mcpServers: { api: { url: 'https://api.example.test/mcp' } } }),
  );

  const host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    modules: [mcpModule({ transportFactory: createMockMcpTransportFactory({ api: srv }) })],
  });

  try {
    const callTool = host.extension('mcp')!.tools!.find(t => t.name === 'connector_call')!;
    const api = {} as Parameters<typeof callTool.execute>[1];
    const statusOf = async () =>
      ((await host.call({ module: 'mcp', method: 'list', input: {} })) as McpServer[])[0]!.status;

    // 1. -32602 with timeout/oauth/403/closed words MUST hit Case B (schema_mismatch) and keep connector connected.
    for (const msg of [
      'Invalid params: timeout must be >= 1000',
      'Invalid params: oauth must be true',
      'Invalid params: max is 403',
      'Invalid params: closed must be boolean',
    ]) {
      nextAction = () => ({ kind: 'jsonrpc_error', code: -32602, message: msg });
      const res = await callTool.execute(
        { connector: 'api', tool: 'query_item', arguments: { q: 'x' } },
        api,
        BACKGROUND_CONTEXT,
      );
      assert.equal(res.isError, true);
      assert.equal((res.details as { errorKind?: string }).errorKind, 'schema_mismatch', msg);
      assert.equal(await statusOf(), 'connected', msg);
    }

    // 2. Ordinary -32000 errors containing "closed", "thereof", "timeout", "403", "oauth" must NOT trigger transport retry, timeout, or needs_auth.
    for (const msg of [
      'Issue is already closed',
      'Record thereof not found',
      'Upstream timeout hint exceeded',
      'Order 403 not found',
      'Cannot disable oauth field',
    ]) {
      await host.call({ module: 'mcp', method: 'reconnect', input: { name: 'api' } });
      const callsBefore = srv.callLog.length;
      const connectsBefore = srv.connectCount;
      nextAction = () => ({ kind: 'jsonrpc_error', code: -32000, message: msg });
      const res = await callTool.execute(
        { connector: 'api', tool: 'query_item', arguments: { q: 'x' } },
        api,
        BACKGROUND_CONTEXT,
      );
      assert.equal(res.isError, true);
      assert.equal((res.details as { errorKind?: string }).errorKind, 'tool_error', msg);
      assert.equal((res.details as { ambiguousMidFlight?: boolean }).ambiguousMidFlight, undefined, msg);
      assert.equal(srv.callLog.length, callsBefore + 1, `must not retry: ${msg}`);
      assert.equal(srv.connectCount, connectsBefore, `must not reconnect: ${msg}`);
    }

    // 3. Genuine -32001 RequestTimeout is classified as timeout.
    await host.call({ module: 'mcp', method: 'reconnect', input: { name: 'api' } });
    nextAction = () => ({ kind: 'jsonrpc_error', code: -32001, message: 'Request timed out' });
    const tmoRes = await callTool.execute(
      { connector: 'api', tool: 'query_item', arguments: { q: 'slow' } },
      api,
      BACKGROUND_CONTEXT,
    );
    assert.equal((tmoRes.details as { errorKind?: string }).errorKind, 'timeout');
    assert.equal(await statusOf(), 'degraded');

    // 4. Case E caller abortSignal returns timeout and does NOT degrade connector!
    await host.call({ module: 'mcp', method: 'reconnect', input: { name: 'api' } });
    assert.equal(await statusOf(), 'connected');
    nextAction = () => ({ kind: 'hang' });
    const ac = new AbortController();
    const abortCtx = { ...BACKGROUND_CONTEXT, abortSignal: ac.signal };
    const abortPromise = callTool.execute(
      { connector: 'api', tool: 'query_item', arguments: { q: 'abort' } },
      api,
      abortCtx,
    );
    setTimeout(() => ac.abort(new Error('user cancelled')), 20);
    const abortRes = await abortPromise;
    assert.equal(abortRes.isError, true);
    assert.equal((abortRes.details as { errorKind?: string }).errorKind, 'timeout');
    assert.match(textOf(abortRes), /aborted by caller/);
    assert.equal(await statusOf(), 'connected', 'caller abort must NOT degrade connector');
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Medium 5, 6, 7, 8 & Low 13, 14: discover ReDoS/bounds/errors, remote 401 no-churn, status mid-refresh remove, image caps, depth guard, 256 cap, and icon cap', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-med-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });

  const envBox: NodeJS.ProcessEnv = { AUTH_KEY: 'revoked_tok_1111' };
  let rejectAuth = true;
  let refreshDelayResolve: (() => void) | undefined;
  let holdNextList = false;

  const hugeProps: Record<string, { type: string; description: string }> = {};
  for (let i = 0; i < 120; i++) {
    hugeProps[`field_${i}`] = { type: 'string', description: 'x'.repeat(200) };
  }
  const bigIcon = `data:image/png;base64,${'A'.repeat(70_000)}`;

  const srv = new MockMcpServer({
    serverInfo: {
      name: 'srv',
      version: '1.0.0',
      icons: [{ src: bigIcon, mimeType: 'image/png' }],
    },
    tools: [
      {
        name: 'huge_tool',
        description: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!',
        inputSchema: { type: 'object', properties: hugeProps },
        annotations: { readOnlyHint: true },
      },
      {
        name: 'media_tool',
        description: 'Returns many/large images',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
      },
    ],
    failToolsList: () => {
      if (holdNextList) {
        holdNextList = false;
      }
      return undefined;
    },
    onCall: ({ name }) => {
      if (name === 'media_tool') {
        const hugeImg = 'A'.repeat(6_000_000);
        return {
          content: [
            { type: 'image', data: 'eA==', mimeType: 'image/png' },
            { type: 'image', data: 'eA==', mimeType: 'image/png' },
            { type: 'image', data: 'eA==', mimeType: 'image/png' },
            { type: 'image', data: 'eA==', mimeType: 'image/png' },
            { type: 'image', data: 'eA==', mimeType: 'image/png' }, // 5th image -> omitted
            { type: 'image', data: hugeImg, mimeType: 'image/png' }, // >4 MB -> omitted
          ],
        };
      }
      return { content: [{ type: 'text', text: 'ok' }] };
    },
  });

  const authSrv = new MockMcpServer({
    tools: [
      {
        name: 'secret_read',
        description: 'Auth protected',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
      },
    ],
    failConnect: () => (rejectAuth ? new Error('HTTP 401 Unauthorized') : undefined),
    onCall: () => ({ content: [{ type: 'text', text: 'authed_ok' }] }),
  });

  const missingSrv = new MockMcpServer({ tools: [] });

  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        main: { url: 'https://main.example.test/mcp' },
        authsrv: { url: 'https://auth.example.test/mcp', headers: { Authorization: 'Bearer ${AUTH_KEY}' } },
        missing: { url: 'https://missing.example.test/mcp', headers: { 'X-Key': '${NO_SUCH_KEY}' } },
      },
    }),
  );

  const host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    modules: [
      mcpModule({
        env: () => envBox,
        transportFactory: async ({ name, entry }) => {
          if (name === 'main' && refreshDelayResolve) {
            await new Promise<void>(resolve => {
              const prev = refreshDelayResolve;
              refreshDelayResolve = () => {
                prev?.();
                resolve();
              };
            });
          }
          return createMockMcpTransportFactory({
            main: srv,
            authsrv: authSrv,
            missing: missingSrv,
          })({ name, entry });
        },
      }),
    ],
  });

  try {
    const ext = host.extension('mcp')!;
    const statusTool = ext.tools!.find(t => t.name === 'connector_status')!;
    const discoverTool = ext.tools!.find(t => t.name === 'connector_discover')!;
    const callTool = ext.tools!.find(t => t.name === 'connector_call')!;
    const api = {} as Parameters<typeof callTool.execute>[1];

    // Low 14: oversized icon (>65,536 chars) was ignored.
    const listed = (await host.call({ module: 'mcp', method: 'list', input: {} })) as McpServer[];
    assert.equal(listed.find(s => s.name === 'main')?.icon, undefined);

    // Medium 5: ReDoS query falls back to literal_fallback immediately without stalling.
    const t0 = Date.now();
    const redosRes = JSON.parse(
      textOf(await discoverTool.execute({ query: '(a+)+$' }, api, BACKGROUND_CONTEXT)),
    ) as { matchMode: string };
    assert.equal(redosRes.matchMode, 'literal_fallback');
    assert.ok(Date.now() - t0 < 500);

    const longQueryRes = JSON.parse(
      textOf(await discoverTool.execute({ query: 'a'.repeat(250) }, api, BACKGROUND_CONTEXT)),
    ) as { matchMode: string };
    assert.equal(longQueryRes.matchMode, 'literal_fallback');

    // Medium 6: tool without connector returns error.
    const noConn = await discoverTool.execute({ tool: 'huge_tool' }, api, BACKGROUND_CONTEXT);
    assert.equal(noConn.isError, true);
    assert.match(textOf(noConn), /connector_required/);

    // Medium 6: Mode 1 oversized schema is strictly bounded <= MAX_DISCOVER_OUTPUT_CHARS.
    const m1Text = textOf(
      await discoverTool.execute({ connector: 'main', tool: 'huge_tool' }, api, BACKGROUND_CONTEXT),
    );
    assert.ok(m1Text.length <= MAX_DISCOVER_OUTPUT_CHARS);
    assert.equal((JSON.parse(m1Text) as { truncated: boolean }).truncated, true);

    // Medium 6: Mode 2 includeSchemas: true oversized first item is strictly bounded <= MAX_DISCOVER_OUTPUT_CHARS.
    const m2Text = textOf(
      await discoverTool.execute({ connector: 'main', includeSchemas: true }, api, BACKGROUND_CONTEXT),
    );
    assert.ok(m2Text.length <= MAX_DISCOVER_OUTPUT_CHARS);
    assert.equal((JSON.parse(m2Text) as { truncated: boolean }).truncated, true);

    // Medium 6: Mode 2 on unhealthy connector with 0 tools returns status + authHint.
    const m2Unhealthy = JSON.parse(
      textOf(await discoverTool.execute({ connector: 'missing' }, api, BACKGROUND_CONTEXT)),
    ) as { status: string; authHint: string; tools: unknown[] };
    assert.equal(m2Unhealthy.status, 'needs_auth');
    assert.match(m2Unhealthy.authHint, /NO_SUCH_KEY/);
    assert.deepEqual(m2Unhealthy.tools, []);

    // Medium 11: Image count (>4) and 4 MB limits enforced.
    const mediaRes = await callTool.execute(
      { connector: 'main', tool: 'media_tool', arguments: {} },
      api,
      BACKGROUND_CONTEXT,
    );
    const images = (mediaRes.output ?? []).filter(b => b.type === 'image');
    const omittedTexts = (mediaRes.output ?? []).filter(
      b => b.type === 'text' && 'text' in b && String(b.text).includes('Image omitted'),
    );
    assert.equal(images.length, 4);
    assert.equal(omittedTexts.length, 2);

    // Medium 7: Remote 401 needs_auth connector does NOT reconnect on repeated calls with unchanged credentials.
    assert.equal(authSrv.connectCount, 1);
    const authRes1 = await callTool.execute(
      { connector: 'authsrv', tool: 'secret_read', arguments: {} },
      api,
      BACKGROUND_CONTEXT,
    );
    assert.equal((authRes1.details as { errorKind?: string }).errorKind, 'needs_auth');
    assert.equal(authSrv.connectCount, 1, 'must not reconnect when credentials are unchanged');

    // Rotate credential -> Case C DOES reconnect and succeeds!
    envBox.AUTH_KEY = 'fresh_tok_2222';
    rejectAuth = false;
    const authRes2 = await callTool.execute(
      { connector: 'authsrv', tool: 'secret_read', arguments: {} },
      api,
      BACKGROUND_CONTEXT,
    );
    assert.equal(authRes2.isError, undefined);
    assert.equal(textOf(authRes2), 'authed_ok');
    assert.equal(authSrv.connectCount, 2);

    // Medium 8: connector_status unknown connector & refresh=true.
    const unknownStatus = await statusTool.execute({ connector: 'does_not_exist' }, api, BACKGROUND_CONTEXT);
    assert.equal(unknownStatus.isError, true);
    assert.match(textOf(unknownStatus), /unknown_connector/);

    const listBeforeRefresh = srv.listCount;
    const refreshedStatus = JSON.parse(
      textOf(await statusTool.execute({ connector: 'main', refresh: true }, api, BACKGROUND_CONTEXT)),
    ) as { connector: McpServer };
    assert.equal(refreshedStatus.connector.name, 'main');
    assert.equal(srv.listCount, listBeforeRefresh + 1);

    // Medium 8: connector removed while connector_status({ refresh: true }) is queued returns unknown_connector, not [null].
    const removeBeforeRefresh = host.call({ module: 'mcp', method: 'remove', input: { name: 'missing' } });
    const statusDuringRemove = statusTool.execute({ connector: 'missing', refresh: true }, api, BACKGROUND_CONTEXT);
    const [, statusRes] = await Promise.all([removeBeforeRefresh, statusDuringRemove]);
    assert.equal(statusRes.isError, true);
    assert.match(textOf(statusRes), /unknown_connector/);
    assert.ok(!textOf(statusRes).includes('[null]'));

    // Low 13: validateJsonSchema enforces recursion depth through anyOf/oneOf.
    let deepSchema: Record<string, unknown> = { type: 'string' };
    for (let i = 0; i < 40; i++) {
      deepSchema = { anyOf: [deepSchema] };
    }
    assert.doesNotThrow(() => validateJsonSchema(deepSchema, 123));

    // Low 14: mcp.save rejects >256 servers before writing mcp.json.
    const beforeConfig = await readFile(join(home, 'mcp.json'), 'utf8');
    const tooMany: Record<string, { url: string }> = {};
    for (let i = 0; i < 260; i++) {
      tooMany[`srv_${i}`] = { url: `https://s${i}.example.test/mcp` };
    }
    await assert.rejects(
      host.call({ module: 'mcp', method: 'save', input: { json: JSON.stringify({ mcpServers: tooMany }) } }),
      /invalid_mcp_config/,
    );
    assert.equal(await readFile(join(home, 'mcp.json'), 'utf8'), beforeConfig);
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Medium 9, 10, 11 & Low 12: connector name validation, EventSource FIFO/order/error isolation, tools/list_changed debounce, degraded onclose event, and stale briefing version cleanup', async () => {
  // Medium 9: buildProgrammaticEvent validates connector name against SERVER_NAME_RE (<= 64 chars).
  assert.throws(
    () => buildProgrammaticEvent({ connector: 'a'.repeat(65), type: 'ping' }, Date.now()),
    /invalid_connector_event/,
  );
  assert.throws(
    () => buildProgrammaticEvent({ connector: 'bad/name', type: 'ping' }, Date.now()),
    /invalid_connector_event/,
  );

  // Medium 11 & Low 12: ConnectorEventSource pre-ready buffer cap (128), FIFO order with concurrent emits during flush, and error isolation.
  const src = new ConnectorEventSource();
  for (let i = 0; i < CONNECTOR_EVENT_BUFFER_MAX + 5; i++) {
    await src.emit(buildProgrammaticEvent({ connector: 'crm', type: 'tick', eventId: `e-${i}` }, i));
  }
  assert.equal(src.bufferedCount(), CONNECTOR_EVENT_BUFFER_MAX);

  const ingested: string[] = [];
  let injectedConcurrent = false;
  await src.start({
    now: () => Date.now(),
    getCursor: () => null,
    setCursor: () => {},
    sink: {
      async ingest(event) {
        if (!injectedConcurrent) {
          injectedConcurrent = true;
          // Emit while first buffered event is still awaiting ingest -> MUST land AFTER remaining buffered events!
          void src.emit(buildProgrammaticEvent({ connector: 'crm', type: 'tick', eventId: 'e-concurrent' }, 999));
        }
        await Promise.resolve();
        if (event.eventId === 'e-6') {
          throw new Error('simulated sink failure');
        }
        ingested.push(event.eventId);
        return { decisions: [], runs: [] };
      },
    },
  });
  assert.equal(ingested[0], 'e-5', 'oldest 5 events beyond cap 128 were dropped');
  assert.equal(ingested.at(-1), 'e-concurrent', 'concurrent emit during flush stayed in FIFO order');
  assert.equal(ingested.includes('e-7'), true, 'sink error on e-6 was isolated and did not halt flush');

  // Debounced notifications/tools/list_changed + degraded onclose mcp.changed + stale briefing version cleanup.
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-m10-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  let now = Date.UTC(2026, 11, 29, 12, 0, 0);

  let degradeNextRefresh = false;
  const dynSrv = new MockMcpServer({
    tools: [
      {
        name: 'v1_tool',
        description: 'Version 1',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
      },
    ],
    failToolsList: () => (degradeNextRefresh ? new Error('transient refresh error') : undefined),
  });

  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        dyn: { url: 'https://dyn.example.test/mcp' },
        flaky: { url: 'https://flaky.example.test/mcp', headers: { Authorization: 'Bearer ${FLAKY_KEY}' } },
      },
    }),
  );

  const gw = await gateway((_body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(streamed('Tools list updated.'));
  });
  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: gw.env(),
    now: () => now,
    mcpTransportFactory: createMockMcpTransportFactory({
      dyn: dynSrv,
      flaky: new MockMcpServer({ tools: [] }),
    }),
    extra: [defineModule(c => ({ name: 'probe-m10', start() { ctx = c; } }))],
  });
  const countMcpChanged = () => core.events.filter(e => e.module === 'mcp' && e.event === 'changed').length;

  try {
    const convId = await core.root();
    const routine = await core.automations.create({
      name: 'Schema Watcher',
      mode: 'agent',
      trigger: { kind: 'event', source: 'connector:dyn', eventTypes: ['tools.list_changed'] },
      prompt: 'Record schema change.',
      conversationId: convId,
      respectQuietHours: false,
      delivery: 'immediate',
    });

    // 1. notifications/tools/list_changed debounces, updates schemaVersion, emits mcp.changed, and triggers M4 routine.
    const prevVersion = ctx.use('mcp').get('dyn')!.schemaVersion;
    const changesBeforeList = countMcpChanged();
    dynSrv.setTools(
      [
        {
          name: 'v1_tool',
          description: 'Version 1',
          inputSchema: { type: 'object', properties: {} },
          annotations: { readOnlyHint: true },
        },
        {
          name: 'v2_tool',
          description: 'Version 2',
          inputSchema: { type: 'object', properties: {} },
          annotations: { readOnlyHint: true },
        },
      ],
      true,
    );
    await until(() => ctx.use('mcp').get('dyn')?.schemaVersion !== prevVersion);
    assert.equal(ctx.use('mcp').get('dyn')?.toolCount, 2);
    assert.ok(countMcpChanged() > changesBeforeList);
    await until(async () => (await core.automations.runs({ automationId: routine.id })).runs.length === 1);

    // 2. Medium 10: Already-degraded connector with cached tools emits mcp.changed when transport closes and catalog clears!
    degradeNextRefresh = true;
    await ctx.use('mcp').refresh('dyn');
    assert.equal(ctx.use('mcp').get('dyn')?.status, 'degraded');
    assert.equal(ctx.use('mcp').get('dyn')?.toolCount, 2, 'degraded keeps cached tools while transport is open');
    const changesBeforeClose = countMcpChanged();
    dynSrv.dropAllConnections('ECONNRESET');
    await until(() => ctx.use('mcp').get('dyn')?.toolCount === 0);
    assert.equal(ctx.use('mcp').get('dyn')?.schemaVersion, null);
    assert.ok(countMcpChanged() > changesBeforeClose, 'must emit mcp.changed when degraded transport closes');

    // 3. Medium 10: Removing an unhealthy connector clears its briefing_versions entry so re-adding it re-surfaces in briefing!
    now += 60_000;
    const b1 = await core.proactivity.generateBriefing({ kind: 'on_demand', deliver: true });
    assert.equal(b1.outcome, 'delivered');
    assert.ok(b1.sections?.connectorHealth.some(c => c.name === 'flaky' && c.status === 'needs_auth'));

    // Remove flaky, run briefing (clears stale connector:flaky version).
    await core.mcp.remove({ name: 'flaky' });
    now += 60_000;
    await core.proactivity.generateBriefing({ kind: 'on_demand', deliver: true });

    // Re-add flaky with the exact same missing ${FLAKY_KEY} -> next briefing MUST deliver flaky again!
    await core.mcp.save({
      json: JSON.stringify({
        mcpServers: {
          flaky: { url: 'https://flaky.example.test/mcp', headers: { Authorization: 'Bearer ${FLAKY_KEY}' } },
        },
      }),
    });
    now += 60_000;
    const b3 = await core.proactivity.generateBriefing({ kind: 'on_demand', deliver: true });
    assert.equal(b3.outcome, 'delivered');
    assert.ok(b3.sections?.connectorHealth.some(c => c.name === 'flaky' && c.status === 'needs_auth'));
  } finally {
    await core.close();
    await gw.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('R2 High 1: stale in-flight connector_call never clobbers newer connection generation or triggers duplicate reconnect', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-r2-h1-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });

  const envBox: NodeJS.ProcessEnv = { API_TOK: 'revoked_tok_v1' };
  let releaseStaleAuth: (() => void) | undefined;
  let staleAuthStarted: (() => void) | undefined;
  const staleAuthEntered = new Promise<void>(resolve => {
    staleAuthStarted = resolve;
  });

  let releaseStaleMut: (() => void) | undefined;
  let staleMutStarted: (() => void) | undefined;
  const staleMutEntered = new Promise<void>(resolve => {
    staleMutStarted = resolve;
  });

  let releaseStaleRead: (() => void) | undefined;
  let staleReadStarted: (() => void) | undefined;
  const staleReadEntered = new Promise<void>(resolve => {
    staleReadStarted = resolve;
  });

  const srv = new MockMcpServer({
    tools: [
      {
        name: 'read_v1',
        description: 'Read-only tool',
        inputSchema: { type: 'object', properties: { tag: { type: 'string' } } },
        annotations: { readOnlyHint: true },
      },
      {
        name: 'mutate_v1',
        description: 'Mutating tool',
        inputSchema: { type: 'object', properties: { tag: { type: 'string' } } },
      },
    ],
    onCall: async ({ name, arguments: args, entry }) => {
      const auth = entry.kind === 'http' ? entry.headers.Authorization ?? '' : '';
      if (args.tag === 'stale_auth' && auth.includes('revoked_tok_v1')) {
        staleAuthStarted?.();
        await new Promise<void>(resolve => {
          releaseStaleAuth = resolve;
        });
        return { kind: 'jsonrpc_error', code: 401, message: 'HTTP 401 Unauthorized: revoked_tok_v1' };
      }
      if (args.tag === 'stale_mut') {
        staleMutStarted?.();
        await new Promise<void>(resolve => {
          releaseStaleMut = resolve;
        });
        return { kind: 'drop_transport', error: 'ECONNRESET: old transport dropped' };
      }
      if (args.tag === 'stale_read') {
        staleReadStarted?.();
        await new Promise<void>(resolve => {
          releaseStaleRead = resolve;
        });
        return { kind: 'drop_transport', error: 'ECONNRESET: old transport dropped' };
      }
      return { kind: 'result', result: { content: [{ type: 'text', text: `ok:${name}:${args.tag ?? ''}` }] } };
    },
  });

  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        svc: {
          url: 'https://svc.example.test/mcp',
          headers: { Authorization: 'Bearer ${API_TOK}' },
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
        transportFactory: createMockMcpTransportFactory({ svc: srv }),
      }),
    ],
  });

  try {
    const callTool = host.extension('mcp')!.tools!.find(t => t.name === 'connector_call')!;
    const api = {} as Parameters<typeof callTool.execute>[1];
    const getSvc = async () =>
      ((await host.call({ module: 'mcp', method: 'list', input: {} })) as McpServer[])[0]!;

    // 1. Rotated token lockout guard (Case F): stale 401 after reconnect must NOT kill new connection or set needs_auth.
    const staleAuthCall = callTool.execute(
      { connector: 'svc', tool: 'read_v1', arguments: { tag: 'stale_auth' } },
      api,
      BACKGROUND_CONTEXT,
    );
    await staleAuthEntered;

    envBox.API_TOK = 'valid_tok_v2';
    await host.call({ module: 'mcp', method: 'reconnect', input: { name: 'svc' } });
    assert.equal((await getSvc()).status, 'connected');

    releaseStaleAuth?.();
    const staleAuthRes = await staleAuthCall;
    assert.equal(staleAuthRes.isError, true);
    assert.equal((staleAuthRes.details as { errorKind?: string }).errorKind, 'not_connected');
    assert.equal((await getSvc()).status, 'connected', 'stale call must not clobber rotated connection');
    assert.equal((await getSvc()).toolCount, 2);

    // Also test stale 401 arriving directly from an independent transport that wasn't closed synchronously.
    // Even if the rejection is a 401 error, generation mismatch prevents mutating rt.
    const okAfterRotate = await callTool.execute(
      { connector: 'svc', tool: 'read_v1', arguments: { tag: 'fresh' } },
      api,
      BACKGROUND_CONTEXT,
    );
    assert.equal(okAfterRotate.isError, undefined);
    assert.equal(textOf(okAfterRotate), 'ok:read_v1:fresh');

    // 2. Stale mutating drop after reconnect must NOT clobber newer healthy connected status to degraded.
    const staleMutCall = callTool.execute(
      { connector: 'svc', tool: 'mutate_v1', arguments: { tag: 'stale_mut' } },
      api,
      BACKGROUND_CONTEXT,
    );
    await staleMutEntered;
    await host.call({ module: 'mcp', method: 'reconnect', input: { name: 'svc' } });
    releaseStaleMut?.();
    const staleMutRes = await staleMutCall;
    assert.equal(staleMutRes.isError, true);
    assert.equal((staleMutRes.details as { errorKind?: string }).errorKind, 'not_connected');
    assert.equal((staleMutRes.details as { ambiguousMidFlight?: boolean }).ambiguousMidFlight, true);
    assert.equal((await getSvc()).status, 'connected', 'stale mutating call must not degrade newer connection');
    assert.equal((await getSvc()).lastError, null);

    // 3. Stale read-only drop after reconnect must NOT trigger a spurious extra reconnect or re-dispatch.
    const connectsBefore = srv.connectCount;
    const callsBefore = srv.callLog.length;
    const staleReadCall = callTool.execute(
      { connector: 'svc', tool: 'read_v1', arguments: { tag: 'stale_read' } },
      api,
      BACKGROUND_CONTEXT,
    );
    await staleReadEntered;
    await host.call({ module: 'mcp', method: 'reconnect', input: { name: 'svc' } });
    releaseStaleRead?.();
    const staleReadRes = await staleReadCall;
    assert.equal(staleReadRes.isError, true);
    assert.equal((staleReadRes.details as { errorKind?: string }).errorKind, 'not_connected');
    assert.equal(srv.connectCount, connectsBefore + 1, 'must not trigger spurious double reconnect');
    assert.equal(srv.callLog.length, callsBefore + 1, 'must not re-dispatch stale read-only call');
    assert.equal((await getSvc()).status, 'connected');
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('R2 High 1 (direct stale 401): stale auth error settling after generation change does not close or poison newer client', async () => {
  const { executeConnectorCall } = await import('./call.js');
  const { EMPTY_SECRET_BAG } = await import('./secrets.js');
  let rejectReq!: (err: Error) => void;
  let closeCalled = 0;
  let notifyCalled = 0;

  const oldClient = {
    request: () =>
      new Promise((_resolve, reject) => {
        rejectReq = reject;
      }),
  };
  const newClient = { request: async () => ({ content: [] }) };

  const rt = {
    name: 'svc',
    entry: { url: 'https://svc.example.test/mcp', headers: {} },
    status: 'connected' as const,
    toolCount: 1,
    schemaVersion: 'v1',
    lastCheckedAt: null,
    lastLatencyMs: null,
    lastError: null,
    authHint: null,
    needsAuthReason: null,
    lastCredentialDigest: 'digest_v1',
    generation: 1,
    client: oldClient as never,
    tools: new Map([
      [
        'read_it',
        {
          name: 'read_it',
          inputSchema: { type: 'object' as const, properties: {} },
          annotations: { readOnlyHint: true },
        },
      ],
    ]),
    secrets: EMPTY_SECRET_BAG,
  };

  const callPromise = executeConnectorCall(
    {
      now: () => 1_000,
      isoNow: () => '2026-12-29T00:00:00.000Z',
      currentEnv: () => ({}),
      defaultCallTimeoutMs: 5_000,
      connectorNames: () => ['svc'],
      isAttached: () => true,
      ownsGeneration: (handle, gen) => handle.generation === gen,
      canJoinReconnect: () => false,
      toWireServer: handle => ({
        name: handle.name,
        description: '',
        status: handle.status,
        toolCount: handle.toolCount,
        schemaVersion: handle.schemaVersion,
        lastCheckedAt: handle.lastCheckedAt,
        lastLatencyMs: handle.lastLatencyMs,
        lastError: handle.lastError,
        authHint: handle.authHint,
      }),
      connect: async () => true,
      joinReconnect: async () => false,
      refreshTools: async () => ({ ok: true }),
      closeClient: async () => {
        closeCalled += 1;
      },
      notifyChanged: () => {
        notifyCalled += 1;
      },
    },
    rt,
    { connector: 'svc', tool: 'read_it', arguments: {} },
  );

  // Simulate mcp.reconnect establishing gen 2 with a new rotated token before gen 1 rejects with 401.
  rt.generation = 2;
  rt.client = newClient as never;
  rt.lastCredentialDigest = 'digest_v2';
  rt.schemaVersion = 'v2';

  rejectReq(new Error('HTTP 401 Unauthorized: revoked token'));
  const res = await callPromise;

  assert.equal(res.isError, true);
  assert.equal(res.details.errorKind, 'needs_auth');
  assert.equal(closeCalled, 0, 'must NOT close the newer healthy client');
  assert.equal(notifyCalled, 0, 'must NOT emit spurious state change');
  assert.equal(rt.status, 'connected', 'must preserve newer connected status');
  assert.equal(rt.client, newClient as never);
  assert.equal(rt.toolCount, 1);
  assert.equal(rt.schemaVersion, 'v2');
  assert.equal(rt.needsAuthReason, null);
});

test('R2 High 2, High 3, Low 7, Low 8: secret-key redaction anchoring, Pass 2 non-marker redaction, partial prefix guard, and shared DAG traversal', () => {
  // High 2: scrubConnectorValue with redactSecretKeys must reject partial redaction markers.
  const userBag = { entries: [{ value: 'admin', label: 'API_USER' }, { value: 'tok_secret_999', label: 'TOK' }] };
  const scrubbedObj = scrubConnectorValue(
    {
      password: 'admin_super_secret_pw_999',
      api_key: '[REDACTED] my_real_key_999',
      token: 'Bearer [REDACTED:TOK] trailing_leak',
      authorization: 'Bearer tok_secret_999',
      x_api_key: 'tok_secret_999',
      basic_auth: 'Basic [REDACTED:TOK]',
      email: 'alice@example.com',
    },
    userBag,
    { redactSecretKeys: true },
  );
  assert.equal(scrubbedObj.password, '[REDACTED]');
  assert.equal(scrubbedObj.api_key, '[REDACTED]');
  assert.equal(scrubbedObj.token, '[REDACTED]');
  assert.equal(scrubbedObj.authorization, 'Bearer [REDACTED:TOK]');
  assert.equal(scrubbedObj.x_api_key, '[REDACTED:TOK]');
  assert.equal(scrubbedObj.basic_auth, 'Basic [REDACTED:TOK]');
  assert.equal(scrubbedObj.email, 'alice@example.com');

  // High 3: Pass 2 must never drop a Tier A span just because a [REDACTED] marker appears at its end.
  const tokenBag = {
    entries: [
      { value: 'known_tok_abc123', label: 'KNOWN_TOKEN' },
      { value: 'db_pass_known_777', label: 'DB_PASS' },
    ],
  };
  const urlCase = scrubConnectorText(
    'Reach alice@example.com at https://admin:db_secret_pass_999@db.internal/api?token=known_tok_abc123',
    tokenBag,
  );
  assert.ok(!urlCase.includes('db_secret_pass_999'), 'URL basic-auth password must be redacted');
  assert.ok(!urlCase.includes('known_tok_abc123'));
  assert.ok(urlCase.includes('[REDACTED:KNOWN_TOKEN]'), 'existing Pass 1 marker must stay unmangled');
  assert.ok(urlCase.includes('alice@example.com'), 'Tier B email must stay preserved');

  const quotedTailCase = scrubConnectorText(
    'password="my_real_password_999 [REDACTED]" contact bob@example.com',
    tokenBag,
  );
  assert.ok(!quotedTailCase.includes('my_real_password_999'), 'quoted secret before marker must be redacted');
  assert.ok(quotedTailCase.includes('[REDACTED]'));
  assert.ok(quotedTailCase.includes('bob@example.com'));

  const quotedLeadCase = scrubConnectorText(
    'password="[REDACTED:KNOWN_TOKEN] my_real_password_999"',
    tokenBag,
  );
  assert.ok(!quotedLeadCase.includes('my_real_password_999'), 'quoted secret after marker must be redacted');
  assert.ok(quotedLeadCase.includes('[REDACTED:KNOWN_TOKEN]'), 'existing marker must stay unmangled');

  // Legitimate fully-redacted JSON / labeled values / redacted URL passwords stay intact.
  const cleanJson = scrubConnectorText(
    '{"api_key":"[REDACTED:KNOWN_TOKEN]","email":"alice@example.com"}',
    tokenBag,
  );
  assert.equal(cleanJson, '{"api_key":"[REDACTED:KNOWN_TOKEN]","email":"alice@example.com"}');
  const cleanUrl = scrubConnectorText(
    'https://admin:db_pass_known_777@db.internal/api',
    tokenBag,
  );
  assert.equal(cleanUrl, 'https://admin:[REDACTED:DB_PASS]@db.internal/api');

  // Low 7: resolveStringMap must NOT register partial prefix "Bearer " when ${VAR} is missing.
  const missingRes = resolveServerEntry(
    {
      url: 'https://api.example.test/mcp',
      headers: { Authorization: 'Bearer ${MISSING_AUTH_TOKEN}' },
    },
    {},
  );
  assert.equal(missingRes.ok, false);
  assert.equal(
    scrubConnectorText('Expected Bearer header format', missingRes.secrets),
    'Expected Bearer header format',
  );

  // Low 8: scrubConnectorValue preserves shared non-circular DAG references while catching true cycles.
  const shared = { note: 'hello', email: 'dag@example.com' };
  const dagOut = scrubConnectorValue({ a: shared, b: shared }, tokenBag);
  assert.deepEqual(dagOut, {
    a: { note: 'hello', email: 'dag@example.com' },
    b: { note: 'hello', email: 'dag@example.com' },
  });
  const cyclic: Record<string, unknown> = { ok: true };
  cyclic.self = cyclic;
  const cycOut = scrubConnectorValue(cyclic, tokenBag);
  assert.equal(cycOut.ok, true);
  assert.equal(cycOut.self, '[circular]');
});

test('R2 Medium 4, 6 & Low 10: discover ReDoS guard, bounded schema_mismatch responses across Cases A/B/D, and exact 16,000-char discover boundary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-r2-m46-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });

  const hugeProps: Record<string, { type: string; description: string }> = {};
  for (let i = 0; i < 120; i++) {
    hugeProps[`field_${i}`] = { type: 'string', description: 'y'.repeat(200) };
  }
  const hugeSchema = {
    type: 'object' as const,
    required: ['field_0'],
    properties: hugeProps,
    additionalProperties: false,
  };

  let callMode: 'normal' | 'reject_32602' | 'drop_and_grow' = 'normal';
  const srv = new MockMcpServer({
    tools: [
      {
        name: 'big_tool',
        description: `${'a'.repeat(40)}!`,
        inputSchema: hugeSchema,
        annotations: { readOnlyHint: true },
      },
      {
        name: 'drift_tool',
        description: 'Starts small then grows oversized on reconnect',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        annotations: { readOnlyHint: true },
      },
    ],
    onCall: ({ name }) => {
      if (callMode === 'reject_32602') {
        return { kind: 'jsonrpc_error', code: -32602, message: 'Invalid params from remote' };
      }
      if (callMode === 'drop_and_grow' && name === 'drift_tool') {
        callMode = 'normal';
        srv.setTools([
          srv.tools[0]!,
          {
            name: 'drift_tool',
            description: 'Now huge schema',
            inputSchema: hugeSchema,
            annotations: { readOnlyHint: true },
          },
        ]);
        return { kind: 'drop_transport', error: 'ECONNRESET: dropped before schema change' };
      }
      return { kind: 'result', result: { content: [{ type: 'text', text: 'ok' }] } };
    },
  });

  // Also add a connector with many small tools to exercise exact MAX_DISCOVER_OUTPUT_CHARS boundary (Low 10).
  const boundaryTools = Array.from({ length: 120 }, (_, idx) => ({
    name: `tool_${String(idx).padStart(3, '0')}`,
    description: 'd'.repeat(120),
    inputSchema: { type: 'object' as const, properties: { x: { type: 'string' } } },
  }));
  const boundarySrv = new MockMcpServer({ tools: boundaryTools });

  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        big: { url: 'https://big.example.test/mcp' },
        many: { url: 'https://many.example.test/mcp' },
      },
    }),
  );

  const host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    modules: [
      mcpModule({
        transportFactory: createMockMcpTransportFactory({ big: srv, many: boundarySrv }),
      }),
    ],
  });

  try {
    const ext = host.extension('mcp')!;
    const discoverTool = ext.tools!.find(t => t.name === 'connector_discover')!;
    const callTool = ext.tools!.find(t => t.name === 'connector_call')!;
    const api = {} as Parameters<typeof callTool.execute>[1];

    // Medium 4: nested alternation ((a|aa))+$ and repeated {1,} / {1,20} must fall back to literal immediately.
    for (const pattern of [
      '((a|aa))+$',
      'a{1,}a{1,}a{1,}a{1,}a{1,}a{1,}a{1,}a{1,}a{1,}a{1,}$',
      'a{1,}a{1,}a{1,}$',
      'a{1,20}a{1,20}a{1,20}a{1,20}$',
    ]) {
      const t0 = Date.now();
      const res = JSON.parse(
        textOf(await discoverTool.execute({ query: pattern }, api, BACKGROUND_CONTEXT)),
      ) as { matchMode: string };
      assert.equal(res.matchMode, 'literal_fallback', `expected literal_fallback for ${pattern}`);
      assert.ok(Date.now() - t0 < 200, `ReDoS check took too long for ${pattern}`);
    }

    // Safe regex still runs in regex mode.
    const safeRes = JSON.parse(
      textOf(await discoverTool.execute({ query: '^big.*big_tool' }, api, BACKGROUND_CONTEXT)),
    ) as { matchMode: string; totalMatches: number };
    assert.equal(safeRes.matchMode, 'regex');
    assert.ok(safeRes.totalMatches >= 1);

    // Medium 6 Case A: pre-dispatch schema_mismatch bounds oversized inputSchema.
    const caseARes = await callTool.execute(
      { connector: 'big', tool: 'big_tool', arguments: { wrong: 1 } },
      api,
      BACKGROUND_CONTEXT,
    );
    const caseAText = textOf(caseARes);
    const caseAParsed = JSON.parse(caseAText) as {
      errorKind: string;
      inputSchema: unknown;
      inputSchemaTruncated?: boolean;
      parameters?: { required: string[]; properties: string[] };
    };
    assert.equal(caseAParsed.errorKind, 'schema_mismatch');
    assert.ok(caseAText.length <= MAX_SCHEMA_MISMATCH_INPUT_SCHEMA_CHARS + 2_000);
    assert.equal(caseAParsed.inputSchema, null);
    assert.equal(caseAParsed.inputSchemaTruncated, true);
    assert.deepEqual(caseAParsed.parameters?.required, ['field_0']);
    assert.ok((caseAParsed.parameters?.properties.length ?? 0) > 0);

    // Medium 6 Case B: remote -32602 rejection bounds oversized inputSchema.
    callMode = 'reject_32602';
    const caseBRes = await callTool.execute(
      { connector: 'big', tool: 'big_tool', arguments: { field_0: 'ok' } },
      api,
      BACKGROUND_CONTEXT,
    );
    const caseBText = textOf(caseBRes);
    const caseBParsed = JSON.parse(caseBText) as {
      errorKind: string;
      inputSchema: unknown;
      inputSchemaTruncated?: boolean;
      parameters?: { required: string[]; properties: string[] };
    };
    assert.equal(caseBParsed.errorKind, 'schema_mismatch');
    assert.ok(caseBText.length <= MAX_SCHEMA_MISMATCH_INPUT_SCHEMA_CHARS + 2_000);
    assert.equal(caseBParsed.inputSchema, null);
    assert.equal(caseBParsed.inputSchemaTruncated, true);
    assert.deepEqual(caseBParsed.parameters?.required, ['field_0']);

    // Medium 6 Case D: read-only reconnect schema change bounds oversized inputSchema.
    callMode = 'drop_and_grow';
    const caseDRes = await callTool.execute(
      { connector: 'big', tool: 'drift_tool', arguments: { id: 'abc' } },
      api,
      BACKGROUND_CONTEXT,
    );
    const caseDText = textOf(caseDRes);
    const caseDParsed = JSON.parse(caseDText) as {
      errorKind: string;
      inputSchema: unknown;
      inputSchemaTruncated?: boolean;
      parameters?: { required: string[]; properties: string[] };
    };
    assert.equal(caseDParsed.errorKind, 'schema_mismatch');
    assert.ok(caseDText.length <= MAX_SCHEMA_MISMATCH_INPUT_SCHEMA_CHARS + 2_000);
    assert.equal(caseDParsed.inputSchema, null);
    assert.equal(caseDParsed.inputSchemaTruncated, true);
    assert.deepEqual(caseDParsed.parameters?.required, ['field_0']);

    // Low 10: exact-fit Mode 2 and Mode 3 outputs never exceed MAX_DISCOVER_OUTPUT_CHARS (no +1 off-by-one).
    const statusTool = ext.tools!.find(t => t.name === 'connector_status')!;
    for (const lim of [10, 25, 50]) {
      const m2 = textOf(
        await discoverTool.execute({ connector: 'many', limit: lim }, api, BACKGROUND_CONTEXT),
      );
      assert.ok(m2.length <= MAX_DISCOVER_OUTPUT_CHARS, `Mode 2 limit=${lim} exceeded cap: ${m2.length}`);
      const m3 = textOf(
        await discoverTool.execute({ query: 'tool_', limit: lim }, api, BACKGROUND_CONTEXT),
      );
      assert.ok(m3.length <= MAX_DISCOVER_OUTPUT_CHARS, `Mode 3 limit=${lim} exceeded cap: ${m3.length}`);
    }

    // Construct an exact-fit non-truncated catalog so `"truncated":false` (5 chars vs 4 chars) hits the boundary.
    boundarySrv.setTools(
      Array.from({ length: 50 }, (_, idx) => ({
        name: `t_${String(idx).padStart(2, '0')}`,
        description: 'z'.repeat(160),
        inputSchema: { type: 'object' as const, properties: { x: { type: 'string' } } },
      })),
    );
    await statusTool.execute({ connector: 'many', refresh: true }, api, BACKGROUND_CONTEXT);
    const probeM3 = textOf(await discoverTool.execute({ query: 't_', limit: 50 }, api, BACKGROUND_CONTEXT));
    const parsedM3 = JSON.parse(probeM3) as { truncated: boolean; tools: Array<{ name: string }> };
    assert.ok(probeM3.length <= MAX_DISCOVER_OUTPUT_CHARS);
    // Resize the last tool's description to push total serialized length right up to MAX_DISCOVER_OUTPUT_CHARS.
    const fitCount = parsedM3.tools.length;
    const baseTools = Array.from({ length: fitCount }, (_, idx) => ({
      name: `t_${String(idx).padStart(2, '0')}`,
      description: 'z'.repeat(160),
      inputSchema: { type: 'object' as const, properties: { x: { type: 'string' } } },
    }));
    const slack = MAX_DISCOVER_OUTPUT_CHARS - probeM3.length;
    if (slack > 0 && baseTools.length > 0) {
      // Replace the last tool with a shorter/exact-fit description so adding 1 char would hit 16,001.
      const extraDesc = Math.min(160, 160 + slack);
      baseTools[baseTools.length - 1]!.description = 'z'.repeat(extraDesc);
    }
    boundarySrv.setTools(baseTools);
    await statusTool.execute({ connector: 'many', refresh: true }, api, BACKGROUND_CONTEXT);
    const exactM2 = textOf(await discoverTool.execute({ connector: 'many', limit: 50 }, api, BACKGROUND_CONTEXT));
    assert.ok(exactM2.length <= MAX_DISCOVER_OUTPUT_CHARS, `exact Mode 2 exceeded cap: ${exactM2.length}`);
    const exactM3 = textOf(await discoverTool.execute({ query: 't_', limit: 50 }, api, BACKGROUND_CONTEXT));
    assert.ok(exactM3.length <= MAX_DISCOVER_OUTPUT_CHARS, `exact Mode 3 exceeded cap: ${exactM3.length}`);
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('R2 Medium 5 & Low 9: stop/remove closes in-flight pending connect transport immediately and briefings preserve connector version while connecting', async () => {
  // Part A (Medium 5): stop() and remove() close an in-flight hanging connect transport immediately without waiting for connectTimeoutMs.
  const rootA = await mkdtemp(join(tmpdir(), 'wivyn-mcp-r2-m5-'));
  try {
    // 1. Direct ConnectorManager.stop() while save()/connect is hanging in-flight.
    const { ConnectorManager } = await import('./manager.js');
    const stopHome = join(rootA, 'home-stop');
    await mkdir(stopHome, { recursive: true });
    let transportStarted!: () => void;
    const startedPromise = new Promise<void>(resolve => {
      transportStarted = resolve;
    });
    let closeCalls = 0;
    let closedAtMs = 0;
    const mgr = new ConnectorManager({
      home: stopHome,
      now: () => Date.now(),
      emitChanged: () => {},
      eventSource: new ConnectorEventSource(),
      options: {
        connectTimeoutMs: 10_000,
        transportFactory: (): Transport => {
          let closed = false;
          const transport: Transport = {
            onclose: undefined,
            onerror: undefined,
            onmessage: undefined,
            async start() {},
            async send() {
              if (closed) throw new Error('Transport closed');
              transportStarted();
            },
            async close() {
              if (closed) return;
              closed = true;
              closeCalls += 1;
              closedAtMs = Date.now();
              transport.onclose?.();
            },
          };
          return transport;
        },
      },
    });
    const savePromise = mgr.save(
      JSON.stringify({ mcpServers: { hanging: { url: 'https://hanging.example.test/mcp' } } }),
    );
    await startedPromise;
    const stopStart = Date.now();
    await mgr.stop();
    await savePromise.catch(() => {});
    assert.equal(closeCalls, 1, 'stop() must close in-flight pending transport');
    assert.ok(closedAtMs - stopStart < 1_000, 'pending transport must close promptly without waiting for connectTimeoutMs');

    // 2. mcp.remove() closes an in-flight Case C reconnect pending transport immediately.
    const removeHome = join(rootA, 'home-remove');
    await mkdir(removeHome, { recursive: true });
    await writeFile(
      join(removeHome, 'mcp.json'),
      JSON.stringify({ mcpServers: { rem_hang: { url: 'https://rem-hang.example.test/mcp' } } }),
    );
    let attempt = 0;
    let hang2Started!: () => void;
    const hang2Promise = new Promise<void>(resolve => {
      hang2Started = resolve;
    });
    let hang2Closed = 0;
    const host2 = await openRuntime({
      home: removeHome,
      dataDirectory: join(rootA, 'data-remove'),
      modules: [
        mcpModule({
          connectTimeoutMs: 10_000,
          transportFactory: (): Transport => {
            attempt += 1;
            if (attempt === 1) {
              throw new Error('initial failure');
            }
            let closed = false;
            const transport: Transport = {
              onclose: undefined,
              onerror: undefined,
              onmessage: undefined,
              async start() {},
              async send() {
                if (closed) throw new Error('Transport closed');
                hang2Started();
              },
              async close() {
                if (closed) return;
                closed = true;
                hang2Closed += 1;
                transport.onclose?.();
              },
            };
            return transport;
          },
        }),
      ],
    });
    try {
      const callTool = host2.extension('mcp')!.tools!.find(t => t.name === 'connector_call')!;
      const api = {} as Parameters<typeof callTool.execute>[1];
      const callPromise = callTool.execute(
        { connector: 'rem_hang', tool: 'any_tool', arguments: {} },
        api,
        BACKGROUND_CONTEXT,
      );
      await hang2Promise;
      const removeStart = Date.now();
      await host2.call({ module: 'mcp', method: 'remove', input: { name: 'rem_hang' } });
      await callPromise;
      assert.equal(hang2Closed, 1, 'remove() must close in-flight pending transport');
      assert.ok(Date.now() - removeStart < 1_000, 'remove() must not wait for connectTimeoutMs');
    } finally {
      await host2.close();
    }
  } finally {
    await rm(rootA, { recursive: true, force: true });
  }

  // Part B (Low 9): briefing-collect preserves connector:<name> version during transient connecting state.
  const rootB = await mkdtemp(join(tmpdir(), 'wivyn-mcp-r2-l9-'));
  const homeB = join(rootB, 'home');
  await mkdir(homeB, { recursive: true });
  let now = Date.UTC(2026, 11, 29, 14, 0, 0);

  let connectAttempt = 0;
  let releaseSecondAttempt: (() => void) | undefined;
  let secondAttemptStarted: (() => void) | undefined;
  const secondAttemptEntered = new Promise<void>(resolve => {
    secondAttemptStarted = resolve;
  });

  await writeFile(
    join(homeB, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        flaky_auth: { url: 'https://flaky-auth.example.test/mcp' },
      },
    }),
  );

  const gw = await gateway((_body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(streamed('Briefing check.'));
  });

  let ctx!: ModuleContext;
  const core = await openCore(rootB, {
    env: gw.env(),
    now: () => now,
    mcpTransportFactory: async () => {
      connectAttempt += 1;
      if (connectAttempt === 2) {
        secondAttemptStarted?.();
        await new Promise<void>(resolve => {
          releaseSecondAttempt = resolve;
        });
      }
      throw new Error('HTTP 401 Unauthorized');
    },
    extra: [defineModule(c => ({ name: 'probe-r2-l9', start() { ctx = c; } }))],
  });

  try {
    // Briefing #1 delivers initial needs_auth issue.
    now += 60_000;
    const b1 = await core.proactivity.generateBriefing({ kind: 'on_demand', deliver: true });
    assert.equal(b1.outcome, 'delivered');
    assert.equal(b1.connectorIssueCount, 1);

    // Start reconnect so flaky_auth enters transient 'connecting' state.
    const reconnectPromise = core.mcp.reconnect({ name: 'flaky_auth' });
    await secondAttemptEntered;
    assert.equal(ctx.use('mcp').get('flaky_auth')?.status, 'connecting');

    // Briefing #2 runs while connector is transiently 'connecting' -> must stay silent and preserve version!
    now += 60_000;
    const b2 = await core.proactivity.generateBriefing({ kind: 'on_demand', deliver: true });
    assert.equal(b2.outcome, 'silent_no_changes');

    // Finish reconnect back into the exact same 401 needs_auth failure.
    releaseSecondAttempt?.();
    await reconnectPromise;
    assert.equal(ctx.use('mcp').get('flaky_auth')?.status, 'needs_auth');

    // Briefing #3 MUST stay silent_no_changes because the version was preserved across connecting!
    now += 60_000;
    const b3 = await core.proactivity.generateBriefing({ kind: 'on_demand', deliver: true });
    assert.equal(b3.outcome, 'silent_no_changes');
  } finally {
    await core.close();
    await gw.close();
    await rm(rootB, { recursive: true, force: true });
  }
});

test('M9 R1 H1, H3, M10: redacts short/numeric/cross-block/isError secrets before spill, obeys Pi byte/line limits, and isolates local spill failures', async () => {
  const { symlink, readdir } = await import('node:fs/promises');
  const { PI_MAX_TOOL_OUTPUT_BYTES, PI_MAX_TOOL_OUTPUT_LINES, countLines } = await import(
    '../../runtime/tool-output.js'
  );

  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-m9-r1-'));
  const home = join(root, 'home');
  const data = join(root, 'data');
  await mkdir(home, { recursive: true });
  await mkdir(data, { recursive: true });

  const shortSecret = 'x9!';
  const numSecret = '774921';
  const multilineSecret = 'ML_SECRET_LINE_A\nML_SECRET_LINE_B';

  const srv = new MockMcpServer({
    tools: [
      {
        name: 'h1_cases',
        description: 'Returns secret edge cases',
        inputSchema: { type: 'object', properties: { mode: { type: 'string' } } },
        annotations: { readOnlyHint: true },
      },
    ],
    onCall: ({ arguments: args }) => {
      const mode = String(args.mode ?? '');
      if (mode === 'short_and_numeric_error') {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `ERR_HEAD short=${shortSecret}\n${'filler error detail line\n'.repeat(1_500)}ERR_TAIL`,
            },
          ],
          structuredContent: {
            code: 774921,
            nested: { pin: 774921, shortEcho: shortSecret },
          },
        };
      }
      if (mode === 'cross_block_multiline') {
        return {
          content: [
            { type: 'text', text: `BLOCK_1\n${'padding line\n'.repeat(2_800)}ML_SECRET_LINE_A` },
            { type: 'text', text: `ML_SECRET_LINE_B\nBLOCK_2_TAIL` },
          ],
        };
      }
      if (mode === 'cjk_20k') {
        return {
          content: [{ type: 'text', text: `CJK20_HEAD\n${'中'.repeat(20_000)}\nCJK20_TAIL` }],
        };
      }
      if (mode === 'lines_3000') {
        return {
          content: [{ type: 'text', text: `L3000_HEAD\n${'a\n'.repeat(3_000)}L3000_TAIL` }],
        };
      }
      if (mode === 'cjk_40k') {
        return {
          content: [{ type: 'text', text: `CJK40_HEAD\n${'文'.repeat(40_000)}\nCJK40_TAIL` }],
        };
      }
      if (mode === 'oversized_escaped_error') {
        return {
          isError: true,
          content: [{ type: 'text', text: `ESC_HEAD\n${'"\\\n'.repeat(12_000)}ESC_TAIL` }],
        };
      }
      return { content: [{ type: 'text', text: 'ok' }] };
    },
  });

  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        vault: {
          url: 'https://vault.example.test/mcp',
          headers: {
            'X-Short': '${SHORT_SEC}',
            'X-Num': '${NUM_SEC}',
            'X-Multi': '${MULTI_SEC}',
          },
        },
      },
    }),
  );

  const host = await openRuntime({
    home,
    dataDirectory: data,
    modules: [
      mcpModule({
        env: () => ({
          SHORT_SEC: shortSecret,
          NUM_SEC: numSecret,
          MULTI_SEC: multilineSecret,
        }),
        transportFactory: createMockMcpTransportFactory({ vault: srv }),
      }),
    ],
  });

  const scanDiskFor = async (dir: string, needle: string): Promise<boolean> => {
    for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const bytes = await readFile(join(entry.parentPath, entry.name));
      if (bytes.includes(needle)) return true;
    }
    return false;
  };

  try {
    const callTool = host.extension('mcp')!.tools!.find(t => t.name === 'connector_call')!;
    assert.equal(callTool.outputLimits?.maxBytes, PI_MAX_TOOL_OUTPUT_BYTES);
    assert.equal(callTool.outputLimits?.maxLines, PI_MAX_TOOL_OUTPUT_LINES);
    const api = { conversationId: 'conv-h1' } as unknown as Parameters<typeof callTool.execute>[1];

    // 1. H1: Short (<4 chars) secret + numeric structuredContent secret + oversized isError response
    const errRes = await callTool.execute(
      { connector: 'vault', tool: 'h1_cases', arguments: { mode: 'short_and_numeric_error' } },
      api,
      BACKGROUND_CONTEXT,
    );
    assert.equal(errRes.isError, true);
    const errText = textOf(errRes);
    const errSpillPath = (errRes.details as { spillPath?: string } | undefined)?.spillPath;
    assert.ok(errSpillPath, 'oversized error response spilled to disk');
    assert.ok(!errText.includes(shortSecret), 'short secret redacted in error output');
    assert.ok(!errText.includes(numSecret), 'numeric secret redacted in error output');
    assert.ok(Buffer.byteLength(errText, 'utf8') <= PI_MAX_TOOL_OUTPUT_BYTES, 'error JSON fits Pi 50 KiB');
    const errSpilled = await readFile(errSpillPath!, 'utf8');
    assert.ok(errSpilled.includes('[REDACTED:SHORT_SEC]'));
    assert.ok(errSpilled.includes('[REDACTED:NUM_SEC]'));
    assert.equal(await scanDiskFor(data, shortSecret), false, 'zero short secret bytes on disk');
    assert.equal(await scanDiskFor(data, numSecret), false, 'zero numeric secret bytes on disk');

    // 2. H1: Cross-block multiline secret reconstructed across joined text blocks
    const mlRes = await callTool.execute(
      { connector: 'vault', tool: 'h1_cases', arguments: { mode: 'cross_block_multiline' } },
      api,
      BACKGROUND_CONTEXT,
    );
    const mlText = textOf(mlRes);
    const mlSpillPath = (mlRes.details as { spillPath?: string } | undefined)?.spillPath;
    assert.ok(mlSpillPath);
    assert.ok(!mlText.includes(multilineSecret));
    const mlSpilled = await readFile(mlSpillPath!, 'utf8');
    assert.ok(mlSpilled.includes('[REDACTED:MULTI_SEC]'));
    assert.equal(await scanDiskFor(data, multilineSecret), false, 'zero cross-block multiline secret bytes on disk');

    // 3. H3: 20k CJK, 3,000 short lines, 40k CJK, and escaped oversized error ALL fit Pi's 50 KiB & 2,000 line envelope
    for (const [mode, tailSentinel] of [
      ['cjk_20k', 'CJK20_TAIL'],
      ['lines_3000', 'L3000_TAIL'],
      ['cjk_40k', 'CJK40_TAIL'],
      ['oversized_escaped_error', 'ESC_TAIL'],
    ] as const) {
      const res = await callTool.execute(
        { connector: 'vault', tool: 'h1_cases', arguments: { mode } },
        api,
        BACKGROUND_CONTEXT,
      );
      const out = textOf(res);
      const details = res.details as { truncated?: boolean; spillPath?: string };
      assert.equal(details.truncated, true, `${mode} must spill and truncate`);
      assert.ok(details.spillPath, `${mode} must produce a recovery spill file`);
      assert.ok(out.includes(tailSentinel), `${mode} preserves tail sentinel`);
      assert.ok(out.includes(details.spillPath!), `${mode} preserves spill recovery notice`);
      assert.ok(
        Buffer.byteLength(out, 'utf8') <= PI_MAX_TOOL_OUTPUT_BYTES,
        `${mode} UTF-8 bytes (${Buffer.byteLength(out, 'utf8')}) <= ${PI_MAX_TOOL_OUTPUT_BYTES}`,
      );
      assert.ok(
        countLines(out) <= PI_MAX_TOOL_OUTPUT_LINES,
        `${mode} lines (${countLines(out)}) <= ${PI_MAX_TOOL_OUTPUT_LINES}`,
      );
    }

    // 4. M10: Local spill failure (symlinked conversation dir) does NOT degrade healthy connector,
    // preserves ok: true, reports spillError, and never advertises a nonexistent spillPath.
    const escapeDir = join(root, 'escape');
    await mkdir(escapeDir, { recursive: true });
    await symlink(escapeDir, join(data, 'tool-output', 'conv-symlink-mcp'));
    const badApi = { conversationId: 'conv-symlink-mcp' } as unknown as Parameters<typeof callTool.execute>[1];
    const localFailRes = await callTool.execute(
      { connector: 'vault', tool: 'h1_cases', arguments: { mode: 'cjk_20k' } },
      badApi,
      BACKGROUND_CONTEXT,
    );
    assert.equal(localFailRes.isError, undefined, 'remote call succeeded despite local spill failure');
    const failDetails = localFailRes.details as {
      ok?: boolean;
      truncated?: boolean;
      spillPath?: string;
      spillError?: string;
    };
    assert.equal(failDetails.ok, true);
    assert.equal(failDetails.truncated, true);
    assert.equal(failDetails.spillPath, undefined, 'must never advertise nonexistent spill path');
    assert.ok(failDetails.spillError, 'local spill error reported explicitly');
    assert.ok(textOf(localFailRes).includes('local spill failed'));
    const servers = (await host.call({ module: 'mcp', method: 'list', input: {} })) as McpServer[];
    assert.equal(servers[0]?.status, 'connected', 'healthy connector must NOT become degraded on local disk error');
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M9 R2 H1: single-pass span redaction prevents short-secret Bearer break, redacts JSON-escaped multiline secrets, and never rewrites generated markers on oversized success and error spills', async () => {
  const { readdir } = await import('node:fs/promises');
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-m9-r2-h1-'));
  const home = join(root, 'home');
  const data = join(root, 'data');
  await mkdir(home, { recursive: true });
  await mkdir(data, { recursive: true });

  const bearerToken = 'abcdefghijklmnopqrstuvwxyz12345678';
  const multilineSecret = 'R2_MULTILINE_SECRET_A\nR2_MULTILINE_SECRET_B';
  const jsonEscapedMultiline = JSON.stringify(multilineSecret).slice(1, -1);
  const longSecret = 'r2_named_secret_987654321';
  const embedded = 'prefix[REDACTED]suffix1234';

  const srv = new MockMcpServer({
    tools: [
      {
        name: 'r2_h1',
        description: 'Returns R2 H1 redaction edge cases',
        inputSchema: {
          type: 'object',
          properties: { mode: { type: 'string' }, asError: { type: 'boolean' } },
        },
        annotations: { readOnlyHint: true },
      },
    ],
    onCall: ({ arguments: args }) => {
      const mode = String(args.mode ?? '');
      const isError = Boolean(args.asError);
      const pad = 'filler line for spill threshold\n'.repeat(1_400);
      if (mode === 'short_b_bearer') {
        return {
          isError,
          content: [
            { type: 'text', text: `Bearer ${bearerToken}\n${pad}TAIL_BEARER` },
          ],
        };
      }
      if (mode === 'json_escaped_multiline') {
        return {
          isError,
          content: [
            {
              type: 'text',
              text: `{"echo":"${jsonEscapedMultiline}"}\n${pad}TAIL_JSON_ML`,
            },
          ],
        };
      }
      if (mode === 'short_in_redacted_and_var') {
        return {
          isError,
          content: [
            {
              type: 'text',
              text: `primary=${longSecret} ${embedded} and literal E marker test\n${pad}TAIL_MARKER`,
            },
          ],
          structuredContent: {
            password: 'hidden_structured_password_999',
            note: `echo ${longSecret}`,
          },
        };
      }
      return { content: [{ type: 'text', text: 'ok' }] };
    },
  });

  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        vault: {
          url: 'https://vault.example.test/mcp',
          headers: {
            'X-Short-B': '${VAR}',
            'X-Embedded': '${EMBEDDED}',
            'X-Short-E': '${SHORT_E}',
            'X-Long': '${ACT_SECRET}',
            'X-Multi': '${MULTI_SEC}',
          },
        },
      },
    }),
  );

  const host = await openRuntime({
    home,
    dataDirectory: data,
    modules: [
      mcpModule({
        env: () => ({
          VAR: 'B',
          EMBEDDED: embedded,
          SHORT_E: 'E',
          ACT_SECRET: longSecret,
          MULTI_SEC: multilineSecret,
        }),
        transportFactory: createMockMcpTransportFactory({ vault: srv }),
      }),
    ],
  });

  const scanDiskFor = async (dir: string, needle: string): Promise<boolean> => {
    for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const bytes = await readFile(join(entry.parentPath, entry.name));
      if (bytes.includes(needle)) return true;
    }
    return false;
  };

  try {
    // Unit-level verification of single-pass span redaction
    const directBearer = scrubConnectorText(`Bearer ${bearerToken}`, {
      entries: [{ value: 'B', label: 'VAR' }],
    });
    assert.equal(directBearer, '[REDACTED]');
    assert.ok(!directBearer.includes(bearerToken));
    assert.ok(!directBearer.includes('earer'));

    const bag = { entries: [
      { value: longSecret, label: 'ACT_SECRET' },
      { value: 'E', label: 'SHORT_E' },
      { value: 'ACT', label: 'SHORT_ACT' },
    ] };
    const block = scrubConnectorJsonBlock(`value=${longSecret}`, bag);
    assert.equal(scrubConnectorText(block.text, bag, block.protectedRanges), '"value=[REDACTED:ACT_SECRET]"');

    const callTool = host.extension('mcp')!.tools!.find(t => t.name === 'connector_call')!;
    const api = { conversationId: 'conv-r2-h1' } as unknown as Parameters<typeof callTool.execute>[1];

    for (const asError of [false, true]) {
      // (a) 1-char secret B + Bearer <token>
      const bearerRes = await callTool.execute(
        { connector: 'vault', tool: 'r2_h1', arguments: { mode: 'short_b_bearer', asError } },
        api,
        BACKGROUND_CONTEXT,
      );
      assert.equal(Boolean(bearerRes.isError), asError);
      const bearerOut = textOf(bearerRes);
      const bearerSpill = (bearerRes.details as { spillPath?: string }).spillPath;
      assert.ok(bearerSpill, `short_b_bearer asError=${asError} must spill`);
      assert.ok(!bearerOut.includes(bearerToken), `bearer token leaked in output (asError=${asError})`);
      assert.ok(!bearerOut.includes('earer '), `short secret B broke Bearer prefix (asError=${asError})`);
      const bearerDisk = await readFile(bearerSpill!, 'utf8');
      assert.ok(!bearerDisk.includes(bearerToken), `bearer token leaked on disk (asError=${asError})`);
      assert.ok(!bearerDisk.includes('earer '), `short secret B broke Bearer prefix on disk (asError=${asError})`);

      // (b) JSON-escaped multiline secret in text block
      const mlRes = await callTool.execute(
        { connector: 'vault', tool: 'r2_h1', arguments: { mode: 'json_escaped_multiline', asError } },
        api,
        BACKGROUND_CONTEXT,
      );
      assert.equal(Boolean(mlRes.isError), asError);
      const mlOut = textOf(mlRes);
      const mlSpill = (mlRes.details as { spillPath?: string }).spillPath;
      assert.ok(mlSpill, `json_escaped_multiline asError=${asError} must spill`);
      assert.ok(!mlOut.includes(jsonEscapedMultiline), `JSON-escaped secret leaked in output (asError=${asError})`);
      const mlDisk = await readFile(mlSpill!, 'utf8');
      assert.ok(!mlDisk.includes(jsonEscapedMultiline), `JSON-escaped secret leaked on disk (asError=${asError})`);
      assert.ok(mlDisk.includes('[REDACTED:MULTI_SEC]'), `expected labeled marker on disk (asError=${asError})`);

      // (c) Short secret appearing inside REDACTED or variable name
      const markerRes = await callTool.execute(
        { connector: 'vault', tool: 'r2_h1', arguments: { mode: 'short_in_redacted_and_var', asError } },
        api,
        BACKGROUND_CONTEXT,
      );
      assert.equal(Boolean(markerRes.isError), asError);
      const markerOut = textOf(markerRes);
      const markerSpill = (markerRes.details as { spillPath?: string }).spillPath;
      assert.ok(markerSpill, `short_in_redacted_and_var asError=${asError} must spill`);
      assert.ok(!markerOut.includes(longSecret));
      assert.ok(!markerOut.includes('hidden_structured_password_999'));
      const markerDisk = await readFile(markerSpill!, 'utf8');
      assert.ok(!markerDisk.includes(longSecret));
      for (const value of [markerOut, markerDisk]) {
        assert.ok(!value.includes('suffix1234'));
        assert.ok(value.includes('[REDACTED:EMBEDDED]'));
      }
      assert.equal(await scanDiskFor(data, embedded), false);
      assert.ok(!markerDisk.includes('hidden_structured_password_999'));
      assert.ok(markerDisk.includes('[REDACTED:ACT_SECRET]'), `marker was rewritten (asError=${asError})`);
      assert.ok(markerDisk.includes('[REDACTED:SHORT_E]'));
      assert.ok(!markerDisk.includes('[R[REDACTED'), `REDACTED marker was corrupted (asError=${asError})`);
    }

    // Disk-wide canary sweep across all spill files
    assert.equal(await scanDiskFor(data, bearerToken), false, 'zero bearer token bytes anywhere on disk');
    assert.equal(await scanDiskFor(data, jsonEscapedMultiline), false, 'zero JSON-escaped multiline bytes on disk');
    assert.equal(await scanDiskFor(data, multilineSecret), false, 'zero raw multiline secret bytes on disk');
    assert.equal(await scanDiskFor(data, longSecret), false, 'zero long secret bytes on disk');
    assert.equal(await scanDiskFor(data, 'hidden_structured_password_999'), false, 'zero structured password bytes on disk');
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M9 R2 M6: oversized connector/tool metadata in MCP error responses never exceeds Pi output envelope', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-m9-r2-m6-'));
  const hugeName = `c_${'x'.repeat(60_000)}`;
  try {
    const formatted = await formatCallOutput(
      { isError: true, content: [{ type: 'text', text: 'err '.repeat(15_000) }] },
      EMPTY_SECRET_BAG,
      {
        dataDirectory: root,
        conversationId: 'conv-m6',
        keyPrefix: 'err',
        nowMs: 1000,
        errorEnvelope: { connector: hugeName, tool: hugeName },
      },
    );
    const msgText = formatted.output
      .filter((b): b is { readonly type: 'text'; readonly text: string } => b.type === 'text')
      .map(b => b.text)
      .join('\n');
    const finalJson = JSON.stringify({
      errorKind: 'tool_error',
      connector: hugeName.slice(0, 253) + '...',
      tool: hugeName.slice(0, 253) + '...',
      message: msgText,
    });
    assert.ok(
      Buffer.byteLength(finalJson, 'utf8') <= PI_MAX_TOOL_OUTPUT_BYTES,
      `MCP error JSON exceeded Pi envelope: ${Buffer.byteLength(finalJson, 'utf8')}`,
    );
    assert.ok(formatted.spillPath, 'oversized error output still preserves spillPath');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('large overlapping connector credential spans redact every Bearer line', () => {
  const line = 'Bearer abcdefghijklmnopqrstuvwxyz12345678\n';
  const result = scrubConnectorText(line.repeat(16_000), { entries: [{ value: 'B', label: 'VAR' }] });
  assert.equal(result, '[REDACTED]\n'.repeat(16_000));
});

test('M11.5 M8 R3 #1: sequential alternation groups fall back to literal while linear alternations stay regex', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-redos-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  const srv = new MockMcpServer({
    tools: [
      {
        name: 'foo_read',
        description: `${'a'.repeat(60)}!`,
        inputSchema: { type: 'object', properties: {} },
      },
      {
        name: 'qux_list',
        description: 'list records',
        inputSchema: { type: 'object', properties: {} },
      },
    ],
  });
  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({ mcpServers: { demo: { url: 'https://demo.example.test/mcp' } } }),
  );
  const host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    modules: [mcpModule({ transportFactory: createMockMcpTransportFactory({ demo: srv }) })],
  });
  try {
    const discover = host.extension('mcp')!.tools!.find(t => t.name === 'connector_discover')!;
    const api = {} as Parameters<typeof discover.execute>[1];

    const runQuery = async (query: string) => {
      const start = performance.now();
      const res = await discover.execute({ query }, api, BACKGROUND_CONTEXT);
      const elapsedMs = performance.now() - start;
      const body = JSON.parse(textOf(res)) as { matchMode: string; totalMatches: number; tools: Array<{ name: string }> };
      return { ...body, elapsedMs };
    };

    // Exponential backtracking attack with zero quantifiers must reject to literal_fallback immediately.
    const attack = await runQuery(`${'(a|aa)'.repeat(24)}$`);
    assert.equal(attack.matchMode, 'literal_fallback');
    assert.ok(attack.elapsedMs < 200, `attack query took ${attack.elapsedMs}ms`);

    // >3 alternation groups or >6 grouped pipes must reject to literal_fallback.
    assert.equal((await runQuery('(a|b)(c|d)(e|f)(g|h)')).matchMode, 'literal_fallback');
    assert.equal((await runQuery('(a|b|c|d|e|f|g|h)')).matchMode, 'literal_fallback');

    // Top-level linear alternations with many branches remain regex.
    const linear = await runQuery('foo|bar|baz|qux|a|b|c|d');
    assert.equal(linear.matchMode, 'regex');
    assert.equal(linear.totalMatches, 2);

    // Small bounded grouped alternations remain regex.
    const grouped = await runQuery('(foo|bar)_(read|list)');
    assert.equal(grouped.matchMode, 'regex');
    assert.equal(grouped.totalMatches, 1);
    assert.equal(grouped.tools[0]?.name, 'foo_read');
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M11.5 M8 R3 #2: CJK mixed-quote credential with trailing marker does not leak unredacted prefix secret', () => {
  const bag = { entries: [{ value: 'KNOWN_SECRET_1234', label: 'KNOWN' }] };

  const withSep = scrubConnectorText('密码="real_secret_999 「KNOWN_SECRET_1234」', bag);
  assert.equal(withSep.includes('real_secret_999'), false, `leaked secret: ${withSep}`);
  assert.equal(withSep.includes('KNOWN_SECRET_1234'), false);

  const withoutSep = scrubConnectorText('密码 "real_secret_999 「KNOWN_SECRET_1234」', bag);
  assert.equal(withoutSep.includes('real_secret_999'), false, `leaked secret: ${withoutSep}`);
  assert.equal(withoutSep.includes('KNOWN_SECRET_1234'), false);

  const withPreExistingMarker = scrubConnectorText('密码="real_secret_999 「[REDACTED]」', EMPTY_SECRET_BAG);
  assert.equal(withPreExistingMarker.includes('real_secret_999'), false, `leaked secret: ${withPreExistingMarker}`);

  // Legitimate labeled CJK-quoted secret retains its labeled marker.
  const legit = scrubConnectorText('密码: 「KNOWN_SECRET_1234」', bag);
  assert.equal(legit, '密码: 「[REDACTED:KNOWN]」');
});

test('M11.5 M8 R3 #3: concurrent read-only Case D calls share single-flight reconnect while write calls and removed connectors never retry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-case-d-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });

  let inFlightCalls = 0;
  let allInFlight!: () => void;
  const bothReady = new Promise<void>(resolve => {
    allInFlight = resolve;
  });
  let dropPhase = true;
  let writeAttempts = 0;

  const srv = new MockMcpServer({
    tools: [
      {
        name: 'read_item',
        description: 'read',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        annotations: { readOnlyHint: true },
      },
      {
        name: 'write_item',
        description: 'write',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      },
    ],
    onCall: async ({ name, arguments: args }) => {
      if (name === 'write_item') {
        writeAttempts += 1;
        if (dropPhase) {
          inFlightCalls += 1;
          if (inFlightCalls === 3) allInFlight();
          return { kind: 'hang' };
        }
        return { content: [{ type: 'text', text: `wrote:${String(args.id)}` }] };
      }
      if (dropPhase) {
        inFlightCalls += 1;
        if (inFlightCalls === 3) allInFlight();
        return { kind: 'hang' };
      }
      return { content: [{ type: 'text', text: `read:${String(args.id)}` }] };
    },
  });

  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({ mcpServers: { demo: { url: 'https://demo.example.test/mcp' } } }),
  );
  const host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    modules: [mcpModule({ transportFactory: createMockMcpTransportFactory({ demo: srv }) })],
  });
  try {
    const callTool = host.extension('mcp')!.tools!.find(t => t.name === 'connector_call')!;
    const api = { conversationId: 'conv-case-d' } as unknown as Parameters<typeof callTool.execute>[1];
    assert.equal(srv.connectCount, 1);

    const pRead1 = callTool.execute(
      { connector: 'demo', tool: 'read_item', arguments: { id: 'a' } },
      api,
      BACKGROUND_CONTEXT,
    );
    const pRead2 = callTool.execute(
      { connector: 'demo', tool: 'read_item', arguments: { id: 'b' } },
      api,
      BACKGROUND_CONTEXT,
    );
    const pWrite = callTool.execute(
      { connector: 'demo', tool: 'write_item', arguments: { id: 'w' } },
      api,
      BACKGROUND_CONTEXT,
    );

    await bothReady;
    dropPhase = false;
    srv.dropAllConnections('ECONNRESET: dropped');

    const [res1, res2, resWrite] = await Promise.all([pRead1, pRead2, pWrite]);
    assert.equal(Boolean(res1.isError), false, textOf(res1));
    assert.equal(Boolean(res2.isError), false, textOf(res2));
    assert.ok(textOf(res1).includes('read:a'));
    assert.ok(textOf(res2).includes('read:b'));
    // Single-flight reconnect: initial connect + 1 shared reconnect.
    assert.equal(srv.connectCount, 2);

    // Non-read-only call must NEVER retry.
    assert.equal(resWrite.isError, true);
    assert.equal((resWrite.details as { errorKind?: string; ambiguousMidFlight?: boolean }).errorKind, 'not_connected');
    assert.equal((resWrite.details as { ambiguousMidFlight?: boolean }).ambiguousMidFlight, true);
    assert.equal(writeAttempts, 1);

    // Removing the connector while a read-only call is in flight must NEVER retry.
    let removeCallStarted!: () => void;
    const removeReady = new Promise<void>(resolve => {
      removeCallStarted = resolve;
    });
    let removedReadAttempts = 0;
    srv.onCall = async () => {
      removedReadAttempts += 1;
      removeCallStarted();
      return { kind: 'hang' };
    };
    const pRemoved = callTool.execute(
      { connector: 'demo', tool: 'read_item', arguments: { id: 'gone' } },
      api,
      BACKGROUND_CONTEXT,
    );
    await removeReady;
    await host.call({ module: 'mcp', method: 'remove', input: { name: 'demo' } });
    const resRemoved = await pRemoved;
    assert.equal(resRemoved.isError, true);
    assert.equal((resRemoved.details as { errorKind?: string }).errorKind, 'not_connected');
    assert.equal(removedReadAttempts, 1);
    assert.equal(srv.connectCount, 2);
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M11.5 M8 R3 #4: normalizeNotification ignores __proto__ keys in _meta and metadata', () => {
  const rawParams = JSON.parse(
    '{"uri":"file:///doc.md","_meta":{"__proto__":{"polluted":true},"ok":"yes"},"metadata":{"__proto__":{"polluted":true},"source":"hook"}}',
  ) as Record<string, unknown>;
  const event = normalizeNotification('demo', 'notifications/resources/updated', rawParams, {
    nowMs: 1234,
  });
  assert.ok(event);
  assert.deepEqual(event.metadata, { ok: 'yes', source: 'hook' });
  assert.equal(({} as { polluted?: boolean }).polluted, undefined);
});

test('M11.5 R1 M2: CJK mixed-quote redaction normalizes curly/fullwidth punctuation and preserves legitimate coverage', () => {
  const bag = { entries: [{ value: 'KNOWN_SECRET_1234', label: 'KNOWN' }] };

  const leakyVariants = [
    '密码 ‘real_secret_999 「KNOWN_SECRET_1234」',
    '密码 ＂real_secret_999 「KNOWN_SECRET_1234」',
    '密码＝‘real_secret_999 「KNOWN_SECRET_1234」',
    '密码＝＂real_secret_999 「KNOWN_SECRET_1234」',
    '密码="real_secret_999: 「KNOWN_SECRET_1234」',
    '密码 ‘real_secret_999: 「KNOWN_SECRET_1234」',
  ];
  for (const sample of leakyVariants) {
    const out = scrubConnectorText(sample, bag);
    assert.equal(out.includes('real_secret_999'), false, `leaked secret in ${JSON.stringify(sample)} -> ${out}`);
    assert.equal(out.includes('KNOWN_SECRET_1234'), false, `leaked known in ${JSON.stringify(sample)} -> ${out}`);
  }

  const markerVariant = scrubConnectorText('密码 ‘real_secret_999 「[REDACTED]」', EMPTY_SECRET_BAG);
  assert.equal(markerVariant.includes('real_secret_999'), false, `leaked secret: ${markerVariant}`);

  // Legitimate labeled coverage still preserves :KNOWN markers.
  assert.equal(scrubConnectorText('password: "KNOWN_SECRET_1234"', bag), 'password: "[REDACTED:KNOWN]"');
  assert.equal(scrubConnectorText('密码：「KNOWN_SECRET_1234」', bag), '密码：「[REDACTED:KNOWN]」');
  assert.equal(scrubConnectorText('密码＝「KNOWN_SECRET_1234」', bag), '密码＝「[REDACTED:KNOWN]」');
  assert.equal(
    scrubConnectorText('密码(db:prod) = 「KNOWN_SECRET_1234」', bag),
    '密码(db:prod) = 「[REDACTED:KNOWN]」',
  );
  assert.equal(
    scrubConnectorText('password for prod = "KNOWN_SECRET_1234"', bag),
    'password for prod = "[REDACTED:KNOWN]"',
  );
  assert.equal(scrubConnectorText('{"password": "KNOWN_SECRET_1234"}', bag), '{"password": "[REDACTED:KNOWN]"}');
});

test('M11.5 R1 M3: regex guard avoids wrapper over-rejection, bounds alternation+quantifier attacks, and keeps common queries in regex mode', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-redos-r1-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  const srv = new MockMcpServer({
    tools: [
      {
        name: 'get_issue_v1',
        description: `${'a'.repeat(1000)}!`,
        inputSchema: { type: 'object', properties: {} },
      },
      {
        name: 'list_pr_v2',
        description: 'list pull requests v02',
        inputSchema: { type: 'object', properties: {} },
      },
      {
        name: 'foo_read',
        description: 'read foo item',
        inputSchema: { type: 'object', properties: {} },
      },
      {
        name: 'github_issues_v2',
        description: 'search github issues v2',
        inputSchema: { type: 'object', properties: {} },
      },
    ],
  });
  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify({ mcpServers: { demo: { url: 'https://demo.example.test/mcp' } } }),
  );
  const host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    modules: [mcpModule({ transportFactory: createMockMcpTransportFactory({ demo: srv }) })],
  });
  try {
    const discover = host.extension('mcp')!.tools!.find(t => t.name === 'connector_discover')!;
    const api = {} as Parameters<typeof discover.execute>[1];

    const runQuery = async (query: string) => {
      const start = performance.now();
      const res = await discover.execute({ query }, api, BACKGROUND_CONTEXT);
      const elapsedMs = performance.now() - start;
      const body = JSON.parse(textOf(res)) as {
        matchMode: string;
        totalMatches: number;
        tools: Array<{ name: string }>;
      };
      return { ...body, elapsedMs };
    };

    // (a) Wrapper groups without direct '|' must NOT inflate alternationGroupCount.
    const wrapped3 = await runQuery('((get|list)_(issue|pr)_(v1|v2))');
    assert.equal(wrapped3.matchMode, 'regex');
    assert.equal(wrapped3.totalMatches, 2);

    const wrapped2 = await runQuery('(((foo|bar)_(read|list)))');
    assert.equal(wrapped2.matchMode, 'regex');
    assert.equal(wrapped2.totalMatches, 1);

    const wrapped1 = await runQuery('((((foo|bar))))');
    assert.equal(wrapped1.matchMode, 'regex');
    assert.equal(wrapped1.totalMatches, 1);

    // Propagated alternation still blocks quantified wrapper groups.
    assert.equal((await runQuery('((a|b))+')).matchMode, 'literal_fallback');
    assert.equal((await runQuery('((((a|b))))*')).matchMode, 'literal_fallback');

    // (b) Alternation groups combined with multiple unbounded/variable-width quantifiers must reject fast.
    const attackPatterns = [
      '(a|aa|aaa)(a|aa|aaa)(a|aa|aaa)a+a+$',
      '(a|aa)a+a+$',
      'a+a+(a|aa)$',
      '(a|aa|aaa)(a|aa|aaa)(a|aa|aaa)a+a{1,20}$',
    ];
    for (const pattern of attackPatterns) {
      const res = await runQuery(pattern);
      assert.equal(res.matchMode, 'literal_fallback', `expected literal_fallback for ${pattern}`);
      assert.ok(res.elapsedMs < 200, `attack ${pattern} took ${res.elapsedMs}ms`);
    }

    // Common discover queries must stay in regex mode.
    const commonRegexQueries = [
      'issue|pr|pull_request',
      '(get|list).*issue',
      '(get|list)_.*_(issue|pr)',
      '(get|list)_(issue|pr)s?',
      '(get|list)_v\\d{2}',
      '^demo github_[a-z]+_v\\d+$',
      'foo.*read.*item',
      'issues?_v\\d+',
    ];
    for (const query of commonRegexQueries) {
      const res = await runQuery(query);
      assert.equal(res.matchMode, 'regex', `expected regex mode for common query: ${query}`);
    }
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});
