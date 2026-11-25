import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  Client,
  StreamableHTTPClientTransport,
  specTypeSchemas,
  type Tool,
} from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import {
  mcp,
  McpMutationSchema,
  serve,
  ModuleError,
  type McpMutation,
  type McpServer,
} from '@wivyn/protocol';
import { type McpProtocolIcon, resolveMcpOfficialIcon } from '../../runtime/brand-icons.js';
import { defineModule, defineTool, type ModuleTool, section, Type } from '../../runtime/module.js';
import { createSerialQueue } from '../../runtime/serial-queue.js';

const serverNameSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const serverSchema = z.union([
  z.strictObject({
    command: z.string().min(1),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).default({}),
    cwd: z.string().optional(),
  }),
  z.strictObject({ url: z.url(), headers: z.record(z.string(), z.string()).default({}) }),
]);
const serversMapSchema = z.record(serverNameSchema, serverSchema);
const configSchema = z.strictObject({ mcpServers: serversMapSchema.default({}) });
type ServerEntry = z.infer<typeof serverSchema>;

const TIMEOUT_MS = { connect: 10_000, call: 300_000 };

export type McpApi = {
  /** Reconcile running MCP connections with `~/.wivyn/mcp.json` and enabled plugins without restarting Core. */
  sync(): Promise<void>;
};

declare module '../../runtime/module.js' {
  interface ModuleApis {
    mcp: McpApi;
  }
}

type McpToolOutput = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
type CallToolResult = {
  content?: ReadonlyArray<{ type: string; text?: string; data?: string; mimeType?: string }>;
  structuredContent?: unknown;
  isError?: boolean;
};

type DesiredServer = {
  readonly name: string;
  readonly entry: ServerEntry;
  readonly serialized: string;
  readonly plugin?: string | undefined;
  readonly pluginIcon?: string | undefined;
};

type ServerInfoLike = {
  readonly name?: string;
  readonly title?: string;
  readonly description?: string;
  readonly websiteUrl?: string;
  readonly icons?: readonly McpProtocolIcon[];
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
  try {
    return configSchema.parse(JSON.parse(await readFile(join(home, 'mcp.json'), 'utf8')));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return configSchema.parse({});
    throw new ModuleError('invalid_mcp_config');
  }
}

function parsePastedServers(json: string): Record<string, ServerEntry> {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ModuleError('invalid_mcp_config');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ModuleError('invalid_mcp_config');
  if ('mcpServers' in raw) {
    const parsed = configSchema.safeParse(raw);
    if (!parsed.success || Object.keys(parsed.data.mcpServers).length === 0)
      throw new ModuleError('invalid_mcp_config');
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
  const client = new Client(
    { name: 'wivyn', version: '2.0.0' },
    { inputRequired: { autoFulfill: false }, versionNegotiation: { mode: 'auto' } },
  );
  client.onerror = () => {};
  client.onclose = onClose;
  try {
    const transport =
      'url' in input
        ? new StreamableHTTPClientTransport(new URL(input.url), { requestInit: { headers: input.headers } })
        : new StdioClientTransport({
            command: input.command,
            args: input.args,
            env: { ...process.env, ...input.env } as Record<string, string>,
            ...(input.cwd ? { cwd: input.cwd } : {}),
            stderr: 'pipe',
          });
    if (transport instanceof StdioClientTransport) transport.stderr?.on('data', () => {});
    await client.connect(transport, { timeout: TIMEOUT_MS.connect });
    const tools = new Map<string, Tool>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const listed = await client.request(
        { method: 'tools/list', params: cursor === undefined ? {} : { cursor } },
        specTypeSchemas.ListToolsResult,
        { timeout: TIMEOUT_MS.connect },
      );
      for (const tool of listed.tools) tools.set(tool.name, tool);
      cursor = listed.nextCursor;
      if (cursor !== undefined) {
        if (cursors.has(cursor)) throw new Error('repeated_mcp_cursor');
        cursors.add(cursor);
      }
    } while (cursor !== undefined);
    const serverInfo = client.getServerVersion() as ServerInfoLike | undefined;
    return { client, tools: [...tools.values()], serverInfo };
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
}

/**
 * MCP: servers from `~/.wivyn/mcp.json` and enabled plugins, with hot-reload and official icon resolution.
 * Their tools are deferred: Wivyn finds them with `tool_search` and calls them with `tool_call` or by name once loaded.
 */
export default defineModule(async ctx => {
  const { home } = ctx;
  const clients = new Map<string, Client>();
  const catalog = new Map<string, { server: string; tool: Tool }>();
  const activeEntries = new Map<string, string>();
  const statuses = new Map<string, McpServer>();
  const serialize = createSerialQueue();
  let started = false;
  let stopped = false;

  async function call(server: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal) {
    const client = clients.get(server);
    if (!client) throw new Error('mcp_unavailable');
    return toToolResult(
      await client.request(
        { method: 'tools/call', params: { name: tool, arguments: args } },
        specTypeSchemas.CallToolResult,
        { timeout: TIMEOUT_MS.call, ...(signal ? { signal } : {}) },
      ),
    );
  }

  const search: ModuleTool = {
    ...defineTool({
      name: 'tool_search',
      description: 'Find deferred tools (MCP, schedule, automations, telegram) by keywords and load them for use.',
      parameters: Type.Object({ query: Type.String() }),
      replay: 'safe',
      async execute(args) {
        const terms = args.query.toLowerCase().split(/\s+/).filter(Boolean);
        const matches: Array<{ name: string; description: string; inputSchema: unknown }> = [];
        const seen = new Set<string>();
        for (const [name, value] of catalog) {
          if (terms.every(term => `${name} ${value.tool.description ?? ''}`.toLowerCase().includes(term))) {
            seen.add(name);
            matches.push({ name, description: value.tool.description ?? name, inputSchema: value.tool.inputSchema });
          }
        }
        for (const tool of ctx.tools()) {
          if (!tool.deferred || seen.has(tool.name)) continue;
          const owner = ctx.toolModule(tool.name);
          if (owner?.name === 'plan') continue;
          if (terms.every(term => `${tool.name} ${tool.description ?? ''}`.toLowerCase().includes(term))) {
            seen.add(tool.name);
            matches.push({ name: tool.name, description: tool.description ?? tool.name, inputSchema: tool.parameters });
          }
        }
        const limited = matches.slice(0, 20);
        return {
          output: [{ type: 'text' as const, text: JSON.stringify(limited) }],
          control: { addTools: limited.map(item => item.name) },
        };
      },
    }),
    effect: 'none',
  };

  const callTool: ModuleTool = {
    ...defineTool({
      name: 'tool_call',
      description:
        'Call an MCP tool discovered through tool_search with its exact arguments. Built-in deferred tools (schedule_*, automation_*, standing_order_set, telegram_send) are called directly by name after tool_search.',
      parameters: Type.Object({ name: Type.String(), arguments: Type.Record(Type.String(), Type.Unknown()) }),
      replay: 'unsafe',
      async execute(args, _api, ctxArg) {
        const found = catalog.get(args.name);
        if (!found) throw new Error('unknown_tool');
        return call(found.server, found.tool.name, args.arguments, ctxArg.abortSignal);
      },
    }),
    effect: 'unknown',
  };

  function buildTools(): ModuleTool[] {
    const deferred: ModuleTool[] = [...catalog].map(([name, found]) => ({
      ...defineTool({
        name,
        description: found.tool.description ?? name,
        parameters: Type.Unsafe<Record<string, unknown>>(found.tool.inputSchema),
        deferred: true,
        replay: 'unsafe',
        execute: (args, _api, ctxArg) => call(found.server, found.tool.name, args, ctxArg.abortSignal),
      }),
      effect: 'unknown',
    }));
    return [...deferred, search, callTool];
  }

  function removeServerTools(serverName: string) {
    for (const [toolKey, entry] of [...catalog.entries()]) {
      if (entry.server === serverName) catalog.delete(toolKey);
    }
  }

  async function disconnectOne(serverName: string) {
    const existing = clients.get(serverName);
    clients.delete(serverName);
    removeServerTools(serverName);
    activeEntries.delete(serverName);
    statuses.delete(serverName);
    if (existing) {
      existing.onclose = () => {};
      await existing.close().catch(() => {});
    }
  }

  function scheduleIconResolution(
    serverName: string,
    status: McpServer,
    options: {
      serverInfoIcons?: readonly McpProtocolIcon[] | undefined;
      websiteUrl?: string | undefined;
      serverUrl?: string | undefined;
      pluginIcon?: string | undefined;
    },
  ) {
    if (stopped) return;
    void resolveMcpOfficialIcon(home, options)
      .then(icon => {
        if (!icon || stopped) return;
        const current = statuses.get(serverName);
        if (current === status && current.icon !== icon) {
          current.icon = icon;
          if (started) ctx.emit('changed', {});
        }
      })
      .catch(() => {});
  }

  async function connectOne(target: DesiredServer) {
    const { name, entry, serialized, plugin, pluginIcon } = target;
    activeEntries.set(name, serialized);
    const status: McpServer = {
      name,
      description: '',
      status: 'connected',
      ...(plugin ? { plugin } : {}),
      ...(pluginIcon && !pluginIcon.startsWith('http') ? { icon: pluginIcon } : {}),
    };
    statuses.set(name, status);
    try {
      const connected = await connect(entry, () => {
        if (statuses.get(name) === status && !stopped) {
          status.status = 'failed';
          status.error = '连接已断开。';
          clients.delete(name);
          removeServerTools(name);
          if (started) {
            ctx.replaceTools(buildTools());
            ctx.emit('changed', {});
          }
        }
      });
      for (const tool of connected.tools) catalog.set(`mcp_${name}_${tool.name}`, { server: name, tool });
      clients.set(name, connected.client);
      status.tools = connected.tools.length;
      if (connected.serverInfo?.description) {
        status.description = connected.serverInfo.description.slice(0, 2000);
      }
      scheduleIconResolution(name, status, {
        serverInfoIcons: connected.serverInfo?.icons,
        websiteUrl: connected.serverInfo?.websiteUrl,
        serverUrl: 'url' in entry ? entry.url : undefined,
        pluginIcon,
      });
    } catch (error) {
      status.status = 'failed';
      const detail =
        error instanceof Error && error.message
          ? error.message.replace(/\s+/g, ' ').trim().slice(0, 440)
          : '';
      status.error = detail ? `连接失败：${detail}` : '连接失败，请检查配置。';
      scheduleIconResolution(name, status, {
        serverUrl: 'url' in entry ? entry.url : undefined,
        pluginIcon,
      });
    }
  }

  async function collectDesired(includePlugins: boolean): Promise<Map<string, DesiredServer>> {
    const desired = new Map<string, DesiredServer>();
    const config = await readConfig(home);
    for (const [name, entry] of Object.entries(config.mcpServers)) {
      desired.set(name, { name, entry, serialized: JSON.stringify({ entry }) });
    }
    if (includePlugins && ctx.has('plugins')) {
      const pluginServers = await ctx
        .use('plugins')
        .getEnabledMcpServers()
        .catch(() => []);
      for (const ps of pluginServers) {
        const candidateName = desired.has(ps.name) ? `${ps.plugin}__${ps.name}` : ps.name;
        const safeName = candidateName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
        if (desired.has(safeName)) continue;
        desired.set(safeName, {
          name: safeName,
          entry: ps.config as ServerEntry,
          serialized: JSON.stringify({ entry: ps.config, plugin: ps.plugin, icon: ps.icon }),
          plugin: ps.plugin,
          pluginIcon: ps.icon,
        });
      }
    }
    return desired;
  }

  async function reconcile(includePlugins: boolean): Promise<boolean> {
    const desired = await collectDesired(includePlugins);
    let changed = false;

    // 1. Disconnect removed or modified servers
    for (const [name, oldSerialized] of [...activeEntries.entries()]) {
      const next = desired.get(name);
      if (!next || next.serialized !== oldSerialized) {
        await disconnectOne(name);
        changed = true;
      }
    }

    // 2. Connect new or modified servers
    const toConnect = [...desired.values()].filter(
      target => activeEntries.get(target.name) !== target.serialized,
    );
    if (toConnect.length > 0) {
      await Promise.all(toConnect.map(target => connectOne(target)));
      changed = true;
    }

    if (changed && started) {
      ctx.replaceTools(buildTools());
      ctx.emit('changed', {});
    }
    return changed;
  }

  function mutationState(): McpMutation {
    return McpMutationSchema.parse({
      servers: [...statuses.values()],
      pending: [],
      stale: false,
    });
  }

  // Initial startup connection for standalone mcp.json servers
  await reconcile(false);

  const api: McpApi = {
    sync: () =>
      serialize(async () => {
        await reconcile(true);
      }),
  };

  return {
    name: 'mcp',
    description: `MCP servers from ${join(home, 'mcp.json')} and enabled plugins.`,
    api,
    sections: [
      section(
        'plugins',
        () =>
          `MCP servers auto-connect from ${home}/mcp.json {"mcpServers":{"name":{"command":"...","args":[],"env":{}}}} or {"url":"https://...","headers":{}}, and from enabled plugins under ${home}/plugins/. Use tool_search with keywords to discover and load deferred tools (both MCP tools and built-in schedule/automation/telegram tools). Call built-in deferred tools directly by name once loaded; call MCP tools directly or via tool_call with their exact name and arguments. Tools act directly without grants or approval.`,
        { tag: false },
      ),
    ],
    tools: buildTools(),
    async ready() {
      started = true;
      await serialize(async () => {
        await reconcile(true);
      });
    },
    methods: serve(mcp, {
      list: async () => [...statuses.values()],
      save: ({ json }) =>
        serialize(async () => {
          const added = parsePastedServers(json);
          const existing = (await readConfig(home)).mcpServers;
          const next = { ...existing, ...added };
          await writeConfig(home, next);
          await reconcile(true);
          return mutationState();
        }),
      remove: ({ name }) =>
        serialize(async () => {
          const existing = { ...(await readConfig(home)).mcpServers };
          delete existing[name];
          await writeConfig(home, existing);
          await reconcile(true);
          return mutationState();
        }),
    }),
    async stop() {
      stopped = true;
      await Promise.allSettled([...clients.values()].map(client => client.close()));
    },
  };
});
