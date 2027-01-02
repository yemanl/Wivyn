import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import * as protocol from '@wivyn/protocol';
import {
  createClient,
  type Client,
  type Contract,
  type Snapshot,
  type ModuleEvent,
  type Transport,
} from '@wivyn/protocol';
import { openRuntime } from '../runtime/runtime.js';
import type { ModuleFactory } from '../runtime/module.js';
import { builtInModules } from '../modules/index.js';
import type { ConnectorTransportFactory } from '../modules/mcp/index.js';
import type { ChannelsModuleOptions } from '../modules/channels/index.js';
import type { TaskModuleOptions } from '../modules/task/index.js';

type Protocol = typeof protocol;
/** A client for every contract the protocol exports, under its export name. */
type Clients = {
  [K in keyof Protocol as Protocol[K] extends Contract ? K : never]: Protocol[K] extends Contract
    ? Client<Protocol[K]>
    : never;
};

const isContract = (value: unknown): value is Contract =>
  typeof value === 'object' && value !== null && 'name' in value && 'methods' in value && 'events' in value;

/** Typed clients for every Module contract, so a new contract is callable in tests without a line here. */
function clientsOver(transport: () => Transport): Clients {
  return Object.fromEntries(
    Object.entries(protocol).flatMap(([key, value]) =>
      isContract(value) ? [[key, createClient(value, transport)]] : [],
    ),
  ) as Clients;
}

/**
 * Test-only: a core with the built-in modules on `root/home` and `root/data`, called through Runtime with the typed
 * clients the app uses, so every call crosses the real method schemas. The modules in `off` are left out; title is
 * left out unless a test names conversations. `now` fakes the clock the modules read.
 */
export async function openCore(
  root: string,
  {
    env = {},
    off = ['title'],
    now,
    extra = [],
    mcpTransportFactory,
    channelOptions,
    taskOptions,
  }: {
    env?: NodeJS.ProcessEnv;
    off?: readonly string[];
    now?: () => number;
    /** Test-only modules installed after the built-in ones, for a test that observes the harness from inside. */
    extra?: readonly ModuleFactory[];
    /** Optional in-process MCP transport factory for deterministic offline tests and evaluations. */
    mcpTransportFactory?: ConnectorTransportFactory;
    /** Optional test-only configuration overrides for the subagent module. */
    channelOptions?: ChannelsModuleOptions;
    taskOptions?: TaskModuleOptions;
  } = {},
) {
  const events: ModuleEvent[] = [];
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  const host = await openRuntime({
    home,
    dataDirectory: join(root, 'data'),
    modules: [
      ...builtInModules({
        ...(channelOptions ? { channelOptions } : {}),
        env,
        ...(mcpTransportFactory ? { mcpTransportFactory } : {}),
        ...(taskOptions ? { taskOptions } : {}),
      }),
      ...extra,
    ],
    off,
    ...(now ? { now } : {}),
    onEvent: event => events.push(event),
  });
  const clients = clientsOver(() => ({
    call: (module, method, input) => host.call({ module, method, input }),
    on: () => () => {},
  }));
  return {
    ...clients,
    host,
    events,
    /** The root conversation: the first one registered. */
    async root() {
      return (await clients.conversations.list({})).conversations[0]!.conversationId;
    },
    close: () => host.close(),
  };
}
export type TestCore = Awaited<ReturnType<typeof openCore>>;

/** The environment that points Models at an OpenAI-compatible gateway on loopback. */
export function gatewayEnv(port: number, key = 'offline-test-key'): NodeJS.ProcessEnv {
  return {
    WIVYN_MODEL_ENABLED: '1',
    WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${port}/v1`,
    WIVYN_MODEL_ID: 'offline',
    WIVYN_MODEL_API_KEY: key,
  };
}

/** One streamed chat completion chunk. */
export const chunk = (delta: object, finish: string | null = null, model = 'offline') =>
  `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

/** A whole streamed text answer. */
export const streamed = (text: string) =>
  chunk({ role: 'assistant', content: text }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n';

/** A whole streamed turn of tool calls. */
export const toolCalls = (...calls: { id: string; name: string; arguments: object }[]) =>
  chunk({
    role: 'assistant',
    tool_calls: calls.map((call, index) => ({
      index,
      id: call.id,
      type: 'function',
      function: { name: call.name, arguments: JSON.stringify(call.arguments) },
    })),
  }) +
  chunk({}, 'tool_calls') +
  'data: [DONE]\n\n';

/** A loopback model gateway whose `handle` answers each request; the body is parsed for it. */
export async function gateway(
  handle: (
    body: {
      model: string;
      messages: { role: string; content: unknown }[];
      tools?: { function: { name: string } }[];
    },
    response: ServerResponse,
    request: IncomingMessage,
  ) => void | Promise<void>,
) {
  const server = createServer(async (request, response) => {
    if (request.method === 'GET') {
      response.writeHead(404);
      response.end();
      return;
    }
    let body = '';
    for await (const part of request) body += part;
    await handle(body ? JSON.parse(body) : {}, response, request);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    port: address.port,
    env: (key?: string) => gatewayEnv(address.port, key),
    async close() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

export async function until(
  check: () => Promise<boolean> | boolean,
  message = 'Timed out waiting for the Harness.',
) {
  for (let i = 0; i < 400; i++) {
    if (await check()) return;
    await pause(25);
  }
  assert.fail(message);
}

/** The snapshot once no turn is pending. */
export async function settled(core: TestCore, conversationId: string): Promise<Snapshot> {
  let snapshot!: Snapshot;
  await until(async () => {
    snapshot = await core.conversations.snapshot({ conversationId });
    return snapshot.turns.every(turn => turn.status !== 'pending');
  }, 'Submission did not settle.');
  return snapshot;
}
