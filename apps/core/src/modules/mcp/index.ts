import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { Client, StreamableHTTPClientTransport, specTypeSchemas, type Tool } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { mcp, McpMutationSchema, serve, ModuleError, type McpMutation, type McpServer } from '@wivyn/protocol';
import { defineTool, defineModule, section, Type, type ModuleTool } from '../../runtime/module.js';

const serverNameSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const serverSchema = z.union([
  z.strictObject({ command: z.string().min(1), args: z.array(z.string()).default([]), env: z.record(z.string(), z.string()).default({}), cwd: z.string().optional() }),
  z.strictObject({ url: z.url(), headers: z.record(z.string(), z.string()).default({}) }),
]);
const serversMapSchema = z.record(serverNameSchema, serverSchema);
const configSchema = z.strictObject({ mcpServers: serversMapSchema.default({}) });
type ServerEntry = z.infer<typeof serverSchema>;

const TIMEOUT_MS = { connect: 10_000, call: 300_000 };

type McpToolOutput = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
type CallToolResult = {
  content?: ReadonlyArray<{ type: string; text?: string; data?: string; mimeType?: string }>;
  structuredContent?: unknown;
  isError?: boolean;
};

function toToolResult(raw: unknown) {
  const result = (raw && typeof raw === 'object' ? raw : {}) as CallToolResult;
  const output: McpToolOutput[] = [];
  for (const item of result.content ?? []) {
    if (item.type === 'text' && typeof item.text === 'string') {
      output.push({ type: 'text', text: item.text });
    } else if (item.type === 'image' && typeof item.data === 'string' && typeof item.mimeType === 'string') {
      output.push({ type: 'image', data: item.data, mimeType: item.mimeType });
    } else {
      output.push({ type: 'text', text: JSON.stringify(item) });
    }
  }
  if (result.structuredContent !== undefined) {
    output.push({ type: 'text', text: JSON.stringify(result.structuredContent) });
  }
  if (output.length === 0) {
    output.push({ type: 'text', text: JSON.stringify(raw) });
  }
  return { output, ...(result.isError ? { isError: true } : {}) };
}

async function readConfig(home: string) {
  try { return configSchema.parse(JSON.parse(await readFile(join(home, 'mcp.json'), 'utf8'))); }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return configSchema.parse({});
    throw new ModuleError('invalid_mcp_config');
  }
}

function parsePastedServers(json: string): Record<string, ServerEntry> {
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { throw new ModuleError('invalid_mcp_config'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ModuleError('invalid_mcp_config');
  if ('mcpServers' in raw) {
    const parsed = configSchema.safeParse(raw);
    if (!parsed.success || Object.keys(parsed.data.mcpServers).length === 0) throw new ModuleError('invalid_mcp_config');
    return parsed.data.mcpServers;
  }
  const parsed = serversMapSchema.safeParse(raw);
  if (!parsed.success || Object.keys(parsed.data).length === 0) throw new ModuleError('invalid_mcp_config');
  return parsed.data;
}

async function writeConfig(home: string, mcpServers: Record<string, ServerEntry>) {
  const path = join(home, 'mcp.json');
  const temporary = `${path}.${randomUUID()}`;
  await writeFile(temporary, JSON.stringify({ mcpServers }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  await rename(temporary, path);
}

/** Connect one server and list all of its tools, following cursors. */
async function connect(input: ServerEntry, onClose: () => void) {
  const client = new Client({ name: 'wivyn', version: '2.0.0' }, { inputRequired: { autoFulfill: false }, versionNegotiation: { mode: 'auto' } });
  client.onerror = () => {};
  client.onclose = onClose;
  try {
    const transport = 'url' in input
      ? new StreamableHTTPClientTransport(new URL(input.url), { requestInit: { headers: input.headers } })
      : new StdioClientTransport({ command: input.command, args: input.args, env: { ...process.env, ...input.env } as Record<string, string>, ...(input.cwd ? { cwd: input.cwd } : {}), stderr: 'pipe' });
    if (transport instanceof StdioClientTransport) transport.stderr?.on('data', () => {});
    await client.connect(transport, { timeout: TIMEOUT_MS.connect });
    const tools = new Map<string, Tool>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const listed = await client.request({ method: 'tools/list', params: cursor === undefined ? {} : { cursor } }, specTypeSchemas.ListToolsResult, { timeout: TIMEOUT_MS.connect });
      for (const tool of listed.tools) tools.set(tool.name, tool);
      cursor = listed.nextCursor;
      if (cursor !== undefined) {
        if (cursors.has(cursor)) throw new Error('repeated_mcp_cursor');
        cursors.add(cursor);
      }
    } while (cursor !== undefined);
    return { client, tools: [...tools.values()] };
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
}

/**
 * MCP: the servers in `~/.wivyn/mcp.json`, connected at start-up. Their tools are deferred: Wivyn finds them with
 * `tool_search` and calls them with `tool_call` or by name once loaded. Tools act directly, without grants.
 */
export default defineModule(async ({ home }) => {
  const config = await readConfig(home);
  const clients = new Map<string, Client>();
  const catalog = new Map<string, { server: string; tool: Tool }>();
  const startupEntries = new Map<string, string>();
  const startupStatuses = new Map<string, McpServer>();
  const currentEntries = new Map<string, string>();
  let queue = Promise.resolve();

  for (const [name, input] of Object.entries(config.mcpServers)) {
    const serialized = JSON.stringify(input);
    startupEntries.set(name, serialized);
    currentEntries.set(name, serialized);
    const status: McpServer = { name, description: '', status: 'connected' };
    startupStatuses.set(name, status);
    try {
      const connected = await connect(input, () => { status.status = 'failed'; status.error = '连接已断开，请重启核心服务。'; });
      for (const tool of connected.tools) catalog.set(`mcp_${name}_${tool.name}`, { server: name, tool });
      clients.set(name, connected.client);
      status.tools = connected.tools.length;
    } catch (error) {
      status.status = 'failed';
      const detail = error instanceof Error && error.message ? error.message.replace(/\s+/g, ' ').trim().slice(0, 440) : '';
      status.error = detail ? `连接失败：${detail}` : '连接失败，请检查 mcp.json。';
    }
  }

  function mutationState(): McpMutation {
    const servers: McpServer[] = [];
    const pending: string[] = [];
    for (const [name, serialized] of currentEntries) {
      if (startupEntries.get(name) === serialized) {
        const status = startupStatuses.get(name);
        if (status) servers.push(status);
      } else {
        pending.push(name);
      }
    }
    const removedAny = [...startupEntries.keys()].some(name => !currentEntries.has(name));
    return McpMutationSchema.parse({ servers, pending, stale: pending.length > 0 || removedAny });
  }

  function serializeWrite<T>(fn: () => Promise<T>): Promise<T> {
    const op = queue.then(fn);
    queue = op.then(() => {}, () => {});
    return op;
  }

  async function call(server: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal) {
    const client = clients.get(server);
    if (!client) throw new Error('mcp_unavailable');
    return toToolResult(await client.request({ method: 'tools/call', params: { name: tool, arguments: args } }, specTypeSchemas.CallToolResult, { timeout: TIMEOUT_MS.call, ...(signal ? { signal } : {}) }));
  }

  const deferred: ModuleTool[] = [...catalog].map(([name, found]) => ({
    ...defineTool({
      name, description: found.tool.description ?? name, parameters: Type.Unsafe<Record<string, unknown>>(found.tool.inputSchema), deferred: true, replay: 'unsafe',
      execute: (args, _api, ctx) => call(found.server, found.tool.name, args, ctx.abortSignal),
    }),
    effect: 'unknown',
  }));
  const search: ModuleTool = { ...defineTool({
    name: 'tool_search', description: 'Find MCP tools by keywords. Returns names, descriptions and input schemas.', parameters: Type.Object({ query: Type.String() }), replay: 'safe',
    async execute(args) {
      const terms = args.query.toLowerCase().split(/\s+/).filter(Boolean);
      const matches = [...catalog].filter(([name, value]) => terms.every(term => `${name} ${value.tool.description ?? ''}`.toLowerCase().includes(term))).slice(0, 20);
      return { output: [{ type: 'text' as const, text: JSON.stringify(matches.map(([name, value]) => ({ name, description: value.tool.description, inputSchema: value.tool.inputSchema }))) }], control: { addTools: matches.map(([name]) => name) } };
    },
  }), effect: 'none' };
  const callTool: ModuleTool = { ...defineTool({
    name: 'tool_call', description: 'Call an MCP tool discovered through tool_search with its exact arguments.', parameters: Type.Object({ name: Type.String(), arguments: Type.Record(Type.String(), Type.Unknown()) }), replay: 'unsafe',
    async execute(args, _api, ctx) {
      const found = catalog.get(args.name);
      if (!found) throw new Error('unknown_tool');
      return call(found.server, found.tool.name, args.arguments, ctx.abortSignal);
    },
  }), effect: 'unknown' };

  return {
    name: 'mcp',
    description: `MCP servers from ${join(home, 'mcp.json')}.`,
    sections: [section('plugins', () => `MCP servers auto-connect from ${home}/mcp.json {"mcpServers":{"name":{"command":"...","args":[],"env":{}}}} or {"url":"https://...","headers":{}}. Use tool_search with keywords to discover relevant tools and schemas, then tool_call with their exact name and arguments. Tools act directly without grants or approval.`, { tag: false })],
    tools: [...deferred, search, callTool],
    methods: serve(mcp, {
      list: async () => mutationState().servers,
      save: ({ json }) => serializeWrite(async () => {
        const added = parsePastedServers(json);
        const existing = (await readConfig(home)).mcpServers;
        const next = { ...existing, ...added };
        await writeConfig(home, next);
        currentEntries.clear();
        for (const [name, entry] of Object.entries(next)) currentEntries.set(name, JSON.stringify(entry));
        return mutationState();
      }),
      remove: ({ name }) => serializeWrite(async () => {
        const existing = { ...(await readConfig(home)).mcpServers };
        delete existing[name];
        await writeConfig(home, existing);
        currentEntries.clear();
        for (const [key, entry] of Object.entries(existing)) currentEntries.set(key, JSON.stringify(entry));
        return mutationState();
      }),
    }),
    async stop() { await Promise.allSettled([...clients.values()].map(client => client.close())); },
  };
});
