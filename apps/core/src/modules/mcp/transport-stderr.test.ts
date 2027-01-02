import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { openRuntime } from '../../runtime/runtime.js';
import { createMockMcpTransportFactory, MockMcpServer } from '../../testing/mock-mcp.js';
import { mcpModule } from './index.js';
import type { ConnectorSecretBag } from './secrets.js';
import { appendRedactedStderr, StderrTailBuffer } from './transport.js';

test('StderrTailBuffer bounds lines and UTF-8 bytes while preserving tail diagnostics', () => {
  const buf = new StderrTailBuffer({ maxBytes: 90, maxLines: 4 });
  for (let i = 1; i <= 10; i++) {
    buf.append(`line-${i}: 🚀 payload\n`);
  }
  const tail = buf.tail();
  assert.ok(Buffer.byteLength(tail, 'utf8') <= 90, `tail exceeded byte bound: ${tail}`);
  assert.ok(tail.includes('line-10: 🚀 payload'), `most recent line must be kept: ${tail}`);
  assert.ok(!tail.includes('line-1:'), 'oldest lines must be evicted');
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(tail), false);

  buf.clear();
  assert.equal(buf.tail(), '');
});

test('appendRedactedStderr redacts connector and Tier A secrets and stays within maxLen', () => {
  const buf = new StderrTailBuffer();
  const canary = 'mcp_stderr_canary_9988776655';
  const tierA = 'sk-ant-api03-StderrLeakTest123456789012345678901234567890';
  buf.append(`booting connector...\nfatal: auth failed using ${canary} key=${tierA}\n`);
  const secrets: ConnectorSecretBag = {
    entries: [{ label: 'MY_MCP_TOKEN', value: canary }],
  };

  const formatted = appendRedactedStderr('Connection closed.', buf, secrets, 500);
  assert.ok(formatted.length <= 500);
  assert.ok(formatted.includes('Connection closed. (stderr: '));
  assert.ok(formatted.includes('fatal: auth failed'));
  assert.ok(formatted.includes('[REDACTED:MY_MCP_TOKEN]'));
  assert.ok(!formatted.includes(canary), 'connector secret must never appear in lastError');
  assert.ok(!formatted.includes(tierA), 'Tier A secret must never appear in lastError');

  buf.clear();
  assert.equal(appendRedactedStderr('Connection closed.', buf, secrets, 500), 'Connection closed.');
});

test('stdio MCP server crash surfaces redacted stderr tail in lastError, unhealthyConnectors, and connector_status', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-stdio-stderr-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const dataDirectory = join(root, 'data');
  await mkdir(home, { recursive: true });
  await mkdir(dataDirectory, { recursive: true });

  const secret = 'wivyn_stdio_stderr_secret_11223344';
  const script = [
    'process.stderr.write("starting broken mcp server\\n");',
    'process.stderr.write("ECONNREFUSED upstream using " + process.env.BROKEN_TOKEN + "\\n");',
    'process.exit(1);',
  ].join(' ');

  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify(
      {
        mcpServers: {
          broken: {
            command: process.execPath,
            args: ['-e', script],
            env: { BROKEN_TOKEN: '${BROKEN_MCP_SECRET}' },
            description: 'Broken stdio test connector',
          },
        },
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );

  let statusToolExecute: ((args: unknown) => Promise<unknown>) | undefined;
  let capturedUnhealthy: () => readonly { lastError: string | null }[] = () => [];

  const runtime = await openRuntime({
    home,
    dataDirectory,
    modules: [
      mcpModule({
        env: { ...process.env, BROKEN_MCP_SECRET: secret },
        connectTimeoutMs: 5_000,
      }),
      ctx => ({
        name: 'probe',
        start() {
          const tool = ctx.tool('connector_status');
          if (tool) {
            statusToolExecute = args => tool.execute(args, {} as never, BACKGROUND_CONTEXT);
          }
          capturedUnhealthy = () => ctx.use('mcp').unhealthyConnectors();
        },
      }),
    ],
  });

  try {
    const servers = (await runtime.call({ module: 'mcp', method: 'list', input: {} })) as Array<{
      name: string;
      status: string;
      lastError: string | null;
    }>;
    assert.equal(servers.length, 1);
    const broken = servers[0]!;
    assert.equal(broken.status, 'error');
    assert.ok(broken.lastError, 'lastError must be populated');
    assert.match(broken.lastError, /stderr:/);
    assert.match(broken.lastError, /ECONNREFUSED upstream/);
    assert.ok(broken.lastError.includes('[REDACTED:BROKEN_MCP_SECRET]'));
    assert.ok(!broken.lastError.includes(secret), 'raw secret must not leak in lastError');

    const unhealthy = capturedUnhealthy();
    assert.equal(unhealthy.length, 1);
    assert.match(unhealthy[0]!.lastError ?? '', /ECONNREFUSED upstream/);
    assert.ok(!(unhealthy[0]!.lastError ?? '').includes(secret));

    assert.ok(statusToolExecute, 'connector_status tool must be registered');
    const statusRes = (await statusToolExecute({ connector: 'broken' })) as {
      output?: Array<{ type: string; text?: string }>;
    };
    const parsed = JSON.parse(statusRes.output?.[0]?.text ?? '{}') as {
      connector?: { lastError?: string; stderrTail?: string };
    };
    assert.ok(parsed.connector?.stderrTail, 'connector_status must include stderrTail for failed stdio connector');
    assert.match(parsed.connector.stderrTail, /starting broken mcp server/);
    assert.match(parsed.connector.stderrTail, /ECONNREFUSED upstream/);
    assert.ok(parsed.connector.stderrTail.includes('[REDACTED:BROKEN_MCP_SECRET]'));
    assert.ok(!parsed.connector.stderrTail.includes(secret), 'raw secret must not leak in stderrTail');
  } finally {
    await runtime.close();
  }
});

test('MCP degraded disconnect surfaces redacted stderr tail and reconnect clears stale stderr', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mcp-degraded-stderr-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const dataDirectory = join(root, 'data');
  await mkdir(home, { recursive: true });
  await mkdir(dataDirectory, { recursive: true });

  const secret = 'wivyn_degraded_stderr_secret_55667788';
  await writeFile(
    join(home, 'mcp.json'),
    JSON.stringify(
      {
        mcpServers: {
          flaky: {
            command: 'mock-stdio',
            args: [],
            env: { FLAKY_TOKEN: '${FLAKY_MCP_SECRET}' },
          },
        },
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );

  const mockSrv = new MockMcpServer({
    serverInfo: { name: 'flaky', version: '1.0.0' },
    tools: [{ name: 'ping', description: 'ping', inputSchema: { type: 'object', properties: {} } }],
  });
  const baseFactory = createMockMcpTransportFactory({ flaky: mockSrv });

  let emitStderr: ((chunk: string) => void) | undefined;
  let activeTransport: { onclose?: (() => void) | undefined } | undefined;
  let statusToolExecute: ((args: unknown) => Promise<unknown>) | undefined;

  const runtime = await openRuntime({
    home,
    dataDirectory,
    modules: [
      mcpModule({
        env: { FLAKY_MCP_SECRET: secret },
        transportFactory: async params => {
          emitStderr = params.onStderr;
          const transport = await baseFactory(params);
          activeTransport = transport;
          return transport;
        },
      }),
      ctx => ({
        name: 'probe',
        start() {
          const tool = ctx.tool('connector_status');
          if (tool) {
            statusToolExecute = args => tool.execute(args, {} as never, BACKGROUND_CONTEXT);
          }
        },
      }),
    ],
  });

  try {
    // Emit runtime stderr before unexpected transport close.
    emitStderr?.(`worker crashed: OOM while using ${secret}\n`);
    activeTransport?.onclose?.();

    const afterDrop = (await runtime.call({ module: 'mcp', method: 'list', input: {} })) as Array<{
      status: string;
      lastError: string | null;
    }>;
    assert.equal(afterDrop[0]!.status, 'degraded');
    assert.match(afterDrop[0]!.lastError ?? '', /Connection closed unexpectedly/);
    assert.match(afterDrop[0]!.lastError ?? '', /worker crashed: OOM/);
    assert.ok((afterDrop[0]!.lastError ?? '').includes('[REDACTED:FLAKY_MCP_SECRET]'));
    assert.ok(!(afterDrop[0]!.lastError ?? '').includes(secret));

    const degradedStatus = (await statusToolExecute!({ connector: 'flaky' })) as {
      output?: Array<{ type: string; text?: string }>;
    };
    const degradedParsed = JSON.parse(degradedStatus.output?.[0]?.text ?? '{}') as {
      connector?: { stderrTail?: string };
    };
    assert.match(degradedParsed.connector?.stderrTail ?? '', /worker crashed: OOM/);
    assert.ok(!(degradedParsed.connector?.stderrTail ?? '').includes(secret));

    // Reconnecting clears stale stderr and returns clean connected state without stderrTail.
    await runtime.call({ module: 'mcp', method: 'reconnect', input: { name: 'flaky' } });
    const reconnectedStatus = (await statusToolExecute!({ connector: 'flaky' })) as {
      output?: Array<{ type: string; text?: string }>;
    };
    const reconnectedParsed = JSON.parse(reconnectedStatus.output?.[0]?.text ?? '{}') as {
      connector?: { status?: string; lastError?: string | null; stderrTail?: string };
    };
    assert.equal(reconnectedParsed.connector?.status, 'connected');
    assert.equal(reconnectedParsed.connector?.lastError, null);
    assert.equal(reconnectedParsed.connector?.stderrTail, undefined);
  } finally {
    await runtime.close();
  }
});
