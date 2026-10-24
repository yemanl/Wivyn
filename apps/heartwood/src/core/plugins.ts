import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { Client, StreamableHTTPClientTransport, specTypeSchemas, type Tool } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { Type } from '@earendil-works/pi-ai';
import { defineExtension, defineTool, section, type Extension, type ToolRegistration } from '@earendil-works/pi-durable';
import type { SettingsValue } from '@wivyn/accord';

const serverSchema = z.union([
  z.strictObject({ command: z.string().min(1), args: z.array(z.string()).default([]), env: z.record(z.string(), z.string()).default({}), cwd: z.string().optional() }),
  z.strictObject({ url: z.url(), headers: z.record(z.string(), z.string()).default({}) }),
]);
const configSchema = z.strictObject({ mcpServers: z.record(z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/), serverSchema).default({}) });
const text = (value: unknown) => ({ output: [{ type: 'text' as const, text: JSON.stringify(value) }] });

export async function openPlugins(home: string, { connect = true }: { connect?: boolean } = {}) {
  let config = configSchema.parse({});
  try { config = configSchema.parse(JSON.parse(await readFile(join(home, 'mcp.json'), 'utf8'))); }
  catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw new Error('invalid_mcp_config'); }
  if (!connect && Object.keys(config.mcpServers).length > 0) throw new Error('private_plugins_require_desktop');
  let webKey: string | undefined;
  try { webKey = z.strictObject({ apiKey: z.string().min(1) }).parse(JSON.parse(await readFile(join(home, 'web.json'), 'utf8'))).apiKey; }
  catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw new Error('invalid_web_config'); }
  webKey ??= process.env.WIVYN_WEB_API_KEY;
  if (!connect && webKey) throw new Error('private_plugins_require_desktop');
  const clients = new Map<string, Client>();
  const catalog = new Map<string, { server: string; tool: Tool }>();
  const statuses: SettingsValue['vines'] = [];
  for (const [name, input] of Object.entries(config.mcpServers)) {
    const client = new Client({ name: 'wivyn', version: '2.0.0' }, { inputRequired: { autoFulfill: false }, versionNegotiation: { mode: 'auto' } });
    client.onerror = () => {};
    client.onclose = () => { const status = statuses.find(item => item.name === `MCP ${name}`); if (status) { status.status = 'failed'; status.error = '连接已断开，请重启 Heartwood。'; } };
    try {
      const transport = 'url' in input ? new StreamableHTTPClientTransport(new URL(input.url), { requestInit: { headers: input.headers } }) : new StdioClientTransport({ command: input.command, args: input.args, env: { ...process.env, ...input.env } as Record<string, string>, ...(input.cwd ? { cwd: input.cwd } : {}), stderr: 'pipe' });
      if (transport instanceof StdioClientTransport) transport.stderr?.on('data', () => {});
      await client.connect(transport, { timeout: 10_000 });
      const tools = new Map<string, Tool>();
      const cursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const listed = await client.request({ method: 'tools/list', params: cursor === undefined ? {} : { cursor } }, specTypeSchemas.ListToolsResult, { timeout: 10_000 });
        for (const tool of listed.tools) tools.set(tool.name, tool);
        cursor = listed.nextCursor;
        if (cursor !== undefined) {
          if (cursors.has(cursor)) throw new Error('repeated_mcp_cursor');
          cursors.add(cursor);
        }
      } while (cursor !== undefined);
      for (const tool of tools.values()) catalog.set(`mcp_${name}_${tool.name}`, { server: name, tool });
      clients.set(name, client);
      statuses.push({ name: `MCP ${name}`, description: `${tools.size} 个工具`, status: 'connected' });
    } catch { await client.close().catch(() => {}); statuses.push({ name: `MCP ${name}`, description: '', status: 'failed', error: '连接失败，请检查 mcp.json。' }); }
  }
  statuses.push({ name: 'Web', description: 'Brave Search 与网页读取', status: webKey ? 'loaded' : 'unconfigured' });
  const webTools = webKey ? [
    defineTool({ name: 'web_search', description: 'Search the web with Brave Search.', parameters: Type.Object({ query: Type.String() }), replay: 'safe', async execute(args, _api, ctx) {
      const url = new URL('https://api.search.brave.com/res/v1/web/search'); url.searchParams.set('q', args.query);
      const response = await fetch(url, { headers: { 'X-Subscription-Token': webKey! }, signal: ctx.abortSignal ?? null });
      if (!response.ok) throw new Error('web_search_failed');
      return text(await response.json());
    } }),
    defineTool({ name: 'web_fetch', description: 'Fetch a web page or public URL.', parameters: Type.Object({ url: Type.String() }), replay: 'safe', async execute(args, _api, ctx) {
      const url = new URL(args.url); if (!['http:', 'https:'].includes(url.protocol)) throw new Error('invalid_url');
      const response = await fetch(url, { signal: ctx.abortSignal ?? null });
      if (!response.ok) throw new Error('web_fetch_failed');
      return text({ url: response.url, content: (await response.text()).slice(0, 100_000) });
    } }),
  ] : [];
  const deferred: ToolRegistration[] = [...catalog].map(([name, found]) => defineTool({
    name, description: found.tool.description ?? name, parameters: Type.Unsafe<Record<string, unknown>>(found.tool.inputSchema), deferred: true, replay: 'unsafe',
    async execute(args, _api, ctx) {
      const client = clients.get(found.server); if (!client) throw new Error('mcp_unavailable');
      return text(await client.request({ method: 'tools/call', params: { name: found.tool.name, arguments: args } }, specTypeSchemas.CallToolResult, { timeout: 60_000, ...(ctx.abortSignal ? { signal: ctx.abortSignal } : {}) }));
    },
  }));
  const extension = defineExtension({ name: 'wivyn.plugins', sections: [section('plugins', () => `Web tools are available when configured in ${home}/web.json with {"apiKey":"..."}. MCP servers auto-connect from ${home}/mcp.json {"mcpServers":{"name":{"command":"...","args":[],"env":{}}}} or {"url":"https://...","headers":{}}. Use tool_search with keywords to discover relevant tools and schemas, then tool_call with their exact name and arguments. Tools act directly without grants or approval.`, { tag: false })], tools: [
    ...webTools, ...deferred,
    defineTool({ name: 'tool_search', description: 'Find MCP tools by keywords. Returns names, descriptions and input schemas.', parameters: Type.Object({ query: Type.String() }), replay: 'safe', async execute(args) {
      const terms = args.query.toLowerCase().split(/\s+/).filter(Boolean);
      const matches = [...catalog].filter(([name, value]) => terms.every(term => `${name} ${value.tool.description ?? ''}`.toLowerCase().includes(term))).slice(0, 20);
      return { ...text(matches.map(([name, value]) => ({ name, description: value.tool.description, inputSchema: value.tool.inputSchema }))), control: { addTools: matches.map(([name]) => name) } };
    } }),
    defineTool({ name: 'tool_call', description: 'Call an MCP tool discovered through tool_search with its exact arguments.', parameters: Type.Object({ name: Type.String(), arguments: Type.Record(Type.String(), Type.Unknown()) }), replay: 'unsafe', async execute(args, _api, ctx) {
      const found = catalog.get(args.name); if (!found) throw new Error('unknown_tool');
      const client = clients.get(found.server); if (!client) throw new Error('mcp_unavailable');
      const result = await client.request({ method: 'tools/call', params: { name: found.tool.name, arguments: args.arguments } }, specTypeSchemas.CallToolResult, { timeout: 60_000, ...(ctx.abortSignal ? { signal: ctx.abortSignal } : {}) });
      return text(result);
    } }),
  ] });
  return { extension: extension as Extension, list: () => statuses, async close() { await Promise.allSettled([...clients.values()].map(client => client.close())); } };
}
