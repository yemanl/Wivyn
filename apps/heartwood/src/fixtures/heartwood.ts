import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { activity, ask, conversations, createClient, graft, hiraeth, mcp, models, pins, plan, processes, review, rewind, tendril, todo, trellis, vesper, type Snapshot, type VineEvent } from '@wivyn/accord';
import { openTrellis } from '../trellis/trellis.js';
import { builtInVines } from '../vines/index.js';

/**
 * Test-only: a Heartwood with the built-in Vines on `root/home` and `root/data`, called through Trellis with the typed
 * clients Pergola uses, so every call crosses the real method schemas. The Vines in `off` start switched off, as the
 * owner's `vines.json` would have them; title is off unless a test names conversations.
 */
export async function openHeartwood(root: string, { env = {}, off = ['title'], userVines = true }: { env?: NodeJS.ProcessEnv; off?: readonly string[]; userVines?: boolean } = {}) {
  const events: VineEvent[] = [];
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'vines.json'), JSON.stringify({ off }));
  const host = await openTrellis({ home, dataDirectory: join(root, 'data'), vines: builtInVines({ env }), userVines, onEvent: event => events.push(event) });
  const bridge = () => ({ call: (vine: string, method: string, input?: unknown) => host.call({ vine, method, input }), on: () => () => {} });
  const clients = {
    activity: createClient(activity, bridge), ask: createClient(ask, bridge), conversations: createClient(conversations, bridge),
    graft: createClient(graft, bridge), hiraeth: createClient(hiraeth, bridge), mcp: createClient(mcp, bridge), models: createClient(models, bridge), pins: createClient(pins, bridge), plan: createClient(plan, bridge), processes: createClient(processes, bridge),
    review: createClient(review, bridge), rewind: createClient(rewind, bridge), tendril: createClient(tendril, bridge), todo: createClient(todo, bridge), trellis: createClient(trellis, bridge), vesper: createClient(vesper, bridge),
  };
  return {
    ...clients,
    host,
    events,
    /** The root conversation: the first one registered. */
    async root() { return (await clients.conversations.list({})).conversations[0]!.conversationId; },
    close: () => host.close(),
  };
}
export type TestHeartwood = Awaited<ReturnType<typeof openHeartwood>>;

/** The environment that points Models at an OpenAI-compatible gateway on loopback. */
export function gatewayEnv(port: number, key = 'offline-test-key'): NodeJS.ProcessEnv {
  return { WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: key };
}

/** One streamed chat completion chunk. */
export const chunk = (delta: object, finish: string | null = null, model = 'offline') =>
  `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

/** A whole streamed text answer. */
export const streamed = (text: string) => chunk({ role: 'assistant', content: text }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n';

/** A whole streamed turn of tool calls. */
export const toolCalls = (...calls: { id: string; name: string; arguments: object }[]) =>
  chunk({ role: 'assistant', tool_calls: calls.map((call, index) => ({ index, id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) })
  + chunk({}, 'tool_calls') + 'data: [DONE]\n\n';

/** A loopback model gateway whose `handle` answers each request; the body is parsed for it. */
export async function gateway(handle: (body: { model: string; messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] }, response: ServerResponse, request: IncomingMessage) => void | Promise<void>) {
  const server = createServer(async (request, response) => {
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
    async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); },
  };
}

export async function until(check: () => Promise<boolean> | boolean, message = 'Timed out waiting for the Harness.') {
  for (let i = 0; i < 400; i++) { if (await check()) return; await pause(25); }
  assert.fail(message);
}

/** The snapshot once no turn is pending. */
export async function settled(heartwood: TestHeartwood, conversationId: string): Promise<Snapshot> {
  let snapshot!: Snapshot;
  await until(async () => (snapshot = await heartwood.conversations.snapshot({ conversationId })).turns.every(turn => turn.status !== 'pending'), 'Submission did not settle.');
  return snapshot;
}
