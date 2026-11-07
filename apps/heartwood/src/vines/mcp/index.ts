import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { Client, StreamableHTTPClientTransport, specTypeSchemas, type Tool } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { Type } from '@earendil-works/pi-ai';
import { defineTool, section } from '@earendil-works/pi-durable';
import { mcp, serve, VineError, type McpServer } from '@wivyn/accord';
import { defineVine, type VineTool } from '../../trellis/vine.js';

const serverSchema = z.union([
  z.strictObject({ command: z.string().min(1), args: z.array(z.string()).default([]), env: z.record(z.string(), z.string()).default({}), cwd: z.string().optional() }),
  z.strictObject({ url: z.url(), headers: z.record(z.string(), z.string()).default({}) }),
]);
const configSchema = z.strictObject({ mcpServers: z.record(z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/), serverSchema).default({}) });
const text = (value: unknown) => ({ output: [{ type: 'text' as const, text: JSON.stringify(value) }] });
const TIMEOUT_MS = { connect: 10_000, call: 60_000 };

async function readConfig(home: string) {
  try { return configSchema.parse(JSON.parse(await readFile(join(home, 'mcp.json'), 'utf8'))); }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return configSchema.parse({});
    throw new VineError('invalid_mcp_config');
  }
}

/** Connect one server and list all of its tools, following cursors. */
async function connect(input: z.infer<typeof serverSchema>, onClose: () => void) {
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
export default defineVine(async ({ home }) => {
  const config = await readConfig(home);
  const clients = new Map<string, Client>();
  const catalog = new Map<string, { server: string; tool: Tool }>();
  const servers: McpServer[] = [];
  for (const [name, input] of Object.entries(config.mcpServers)) {
    const status: McpServer = { name: `MCP ${name}`, description: '', status: 'connected' };
    servers.push(status);
    try {
      const connected = await connect(input, () => { status.status = 'failed'; status.error = '连接已断开，请重启 Heartwood。'; });
      for (const tool of connected.tools) catalog.set(`mcp_${name}_${tool.name}`, { server: name, tool });
      clients.set(name, connected.client);
      status.description = `${connected.tools.length} 个工具`;
    } catch {
      status.status = 'failed';
      status.error = '连接失败，请检查 mcp.json。';
    }
  }

  async function call(server: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal) {
    const client = clients.get(server);
    if (!client) throw new Error('mcp_unavailable');
    return text(await client.request({ method: 'tools/call', params: { name: tool, arguments: args } }, specTypeSchemas.CallToolResult, { timeout: TIMEOUT_MS.call, ...(signal ? { signal } : {}) }));
  }

  const deferred: VineTool[] = [...catalog].map(([name, found]) => ({
    ...defineTool({
      name, description: found.tool.description ?? name, parameters: Type.Unsafe<Record<string, unknown>>(found.tool.inputSchema), deferred: true, replay: 'unsafe',
      execute: (args, _api, ctx) => call(found.server, found.tool.name, args, ctx.abortSignal),
    }) as VineTool,
    effect: 'unknown',
  }));
  const search: VineTool = { ...defineTool({
    name: 'tool_search', description: 'Find MCP tools by keywords. Returns names, descriptions and input schemas.', parameters: Type.Object({ query: Type.String() }), replay: 'safe',
    async execute(args) {
      const terms = args.query.toLowerCase().split(/\s+/).filter(Boolean);
      const matches = [...catalog].filter(([name, value]) => terms.every(term => `${name} ${value.tool.description ?? ''}`.toLowerCase().includes(term))).slice(0, 20);
      return { ...text(matches.map(([name, value]) => ({ name, description: value.tool.description, inputSchema: value.tool.inputSchema }))), control: { addTools: matches.map(([name]) => name) } };
    },
  }) as VineTool, effect: 'none' };
  const callTool: VineTool = { ...defineTool({
    name: 'tool_call', description: 'Call an MCP tool discovered through tool_search with its exact arguments.', parameters: Type.Object({ name: Type.String(), arguments: Type.Record(Type.String(), Type.Unknown()) }), replay: 'unsafe',
    async execute(args, _api, ctx) {
      const found = catalog.get(args.name);
      if (!found) throw new Error('unknown_tool');
      return call(found.server, found.tool.name, args.arguments, ctx.abortSignal);
    },
  }) as VineTool, effect: 'unknown' };

  return {
    name: 'mcp',
    description: 'MCP servers from ~/.wivyn/mcp.json.',
    sections: [section('plugins', () => `MCP servers auto-connect from ${home}/mcp.json {"mcpServers":{"name":{"command":"...","args":[],"env":{}}}} or {"url":"https://...","headers":{}}. Use tool_search with keywords to discover relevant tools and schemas, then tool_call with their exact name and arguments. Tools act directly without grants or approval.`, { tag: false })],
    tools: [...deferred, search, callTool],
    methods: serve(mcp, { list: async () => servers }),
    async stop() { await Promise.allSettled([...clients.values()].map(client => client.close())); },
  };
});
