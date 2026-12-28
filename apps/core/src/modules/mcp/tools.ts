import { join } from 'node:path';
import type { Tool } from '@modelcontextprotocol/client';
import type { McpServer } from '@wivyn/protocol';
import { defineTool, Type, type ModuleTool } from '../../runtime/module.js';
import type { ConnectorManager } from './manager.js';
import { type ConnectorSecretBag, scrubConnectorText } from './secrets.js';

export const MAX_PROMPT_CONNECTORS = 32;
export const MAX_PROMPT_DESCRIPTION_CHARS = 120;
export const MAX_DISCOVER_OUTPUT_CHARS = 16_000;
export const MAX_DISCOVER_SUMMARY_DESC_CHARS = 160;
export const MAX_DISCOVER_FULL_DESC_CHARS = 2_000;

function truncateText(text: string, maxChars: number): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxChars) return compact;
  return `${compact.slice(0, Math.max(0, maxChars - 3))}...`;
}

function summarizeParameters(inputSchema: unknown): {
  required: string[];
  properties: string[];
} {
  if (!inputSchema || typeof inputSchema !== 'object' || Array.isArray(inputSchema)) {
    return { required: [], properties: [] };
  }
  const obj = inputSchema as { required?: unknown; properties?: unknown };
  const required = Array.isArray(obj.required)
    ? obj.required.filter((item): item is string => typeof item === 'string')
    : [];
  const properties =
    obj.properties && typeof obj.properties === 'object' && !Array.isArray(obj.properties)
      ? Object.keys(obj.properties as Record<string, unknown>)
      : [];
  return { required, properties };
}

function compileMatcher(query: string): {
  readonly match: (haystack: string) => boolean;
  readonly matchMode: 'regex' | 'literal_fallback';
} {
  try {
    const re = new RegExp(query, 'i');
    return { match: haystack => re.test(haystack), matchMode: 'regex' };
  } catch {
    const lower = query.toLowerCase();
    return {
      match: haystack => haystack.toLowerCase().includes(lower),
      matchMode: 'literal_fallback',
    };
  }
}

function formatToolSummary(
  connector: string,
  tool: Tool,
  secrets: ConnectorSecretBag,
  includeSchema: boolean,
) {
  const scrubbedDesc = scrubConnectorText(tool.description ?? '', secrets);
  return {
    connector,
    name: tool.name,
    description: truncateText(scrubbedDesc, MAX_DISCOVER_SUMMARY_DESC_CHARS),
    parameters: summarizeParameters(tool.inputSchema),
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
    ...(includeSchema ? { inputSchema: tool.inputSchema ?? null } : {}),
  };
}

/**
 * Renders the compact connector catalog prompt section without dumping any tool names
 * or JSON Schemas into the system prompt. Returns `undefined` when zero connectors are
 * configured so unused setups add zero prompt overhead.
 */
export function renderConnectorCatalogSection(
  home: string,
  servers: readonly McpServer[],
): string | undefined {
  if (servers.length === 0) return undefined;
  const configPath = join(home, 'mcp.json');

  const lines: string[] = [`Configured MCP connectors (${configPath}):`];
  const shown = servers.slice(0, MAX_PROMPT_CONNECTORS);
  for (const server of shown) {
    const toolLabel = `${server.toolCount} tool${server.toolCount === 1 ? '' : 's'}`;
    let line = `- ${server.name} [${server.status}, ${toolLabel}]`;
    if (server.description) {
      line += `: ${truncateText(server.description, MAX_PROMPT_DESCRIPTION_CHARS)}`;
    }
    if (server.authHint) {
      line += ` (hint: ${truncateText(server.authHint, 120)})`;
    } else if (server.lastError && server.status !== 'connected') {
      line += ` (error: ${truncateText(server.lastError, 120)})`;
    }
    lines.push(line);
  }
  if (servers.length > MAX_PROMPT_CONNECTORS) {
    lines.push(`- ... and ${servers.length - MAX_PROMPT_CONNECTORS} more (use connector_status to list all)`);
  }
  lines.push(
    'Use `connector_status` to check or refresh connector health, `connector_discover` to search or inspect tool schemas on demand, and `connector_call` to invoke a connector tool. Connectors act directly without approval gates.',
  );
  return lines.join('\n');
}

/**
 * Creates the fixed three-tool Personal-Agent connector surface.
 * When `deferred` is true (zero connectors configured), all three tools stay registered
 * for `tool_search` without adding schema tokens to every turn's prompt baseline.
 */
export function createConnectorTools(
  manager: ConnectorManager,
  options: { readonly deferred?: boolean } = {},
): ModuleTool[] {
  const deferredFlag = options.deferred ? { deferred: true as const } : {};
  const connectorStatus: ModuleTool = {
    ...defineTool({
      name: 'connector_status',
      description:
        'Check live health, tool counts, schema versions, latency, and auth hints for configured MCP connectors. Pass refresh=true to refresh tool catalogs or reconnect unhealthy connectors.',
      parameters: Type.Object({
        connector: Type.Optional(Type.String({ description: 'Optional specific connector name.' })),
        refresh: Type.Optional(
          Type.Boolean({
            description: 'Refresh tools/list on connected connectors and attempt reconnect on unhealthy ones.',
          }),
        ),
      }),
      ...deferredFlag,
      replay: 'safe',
      async execute(args) {
        if (args.connector) {
          if (!manager.get(args.connector)) {
            return {
              isError: true,
              output: [
                {
                  type: 'text' as const,
                  text: JSON.stringify({
                    error: 'unknown_connector',
                    connector: args.connector,
                    availableConnectors: manager.connectorNames(),
                  }),
                },
              ],
            };
          }
          if (args.refresh) {
            await manager.refresh(args.connector);
          }
          const server = manager.get(args.connector)!;
          return {
            output: [
              {
                type: 'text' as const,
                text: JSON.stringify({ connector: server, connectors: [server] }),
              },
            ],
          };
        }

        const servers = args.refresh ? await manager.refresh() : manager.list();
        return {
          output: [{ type: 'text' as const, text: JSON.stringify({ connectors: servers }) }],
        };
      },
    }),
    effect: 'none',
    mutatesState: false,
  };

  const connectorDiscover: ModuleTool = {
    ...defineTool({
      name: 'connector_discover',
      description:
        'Search MCP connector tools or inspect one tool\'s full JSON Schema on demand. Use connector+tool for exact inputSchema; use query or connector alone for bounded summaries.',
      parameters: Type.Object({
        connector: Type.Optional(Type.String({ description: 'Restrict discovery to one connector.' })),
        tool: Type.Optional(Type.String({ description: 'Exact tool name (requires connector) to fetch full inputSchema.' })),
        query: Type.Optional(Type.String({ description: 'Case-insensitive regex (or literal fallback) filter across connector, tool name, and description.' })),
        includeSchemas: Type.Optional(
          Type.Boolean({
            description: 'Include full inputSchema when listing a single connector (default false; reduces default limit to 10).',
          }),
        ),
        limit: Type.Optional(
          Type.Integer({
            minimum: 1,
            maximum: 50,
            description: 'Maximum tools to return (1-50).',
          }),
        ),
      }),
      ...deferredFlag,
      replay: 'safe',
      async execute(args) {
        const connectorName = args.connector?.trim() || undefined;
        const toolName = args.tool?.trim() || undefined;
        const query = args.query?.trim() || undefined;

        // Mode 1: Targeted single-tool lookup (connector + tool)
        if (connectorName && toolName) {
          const found = manager.getConnectorTools(connectorName);
          if (!found) {
            return {
              isError: true,
              output: [
                {
                  type: 'text' as const,
                  text: JSON.stringify({
                    error: 'unknown_connector',
                    connector: connectorName,
                    availableConnectors: manager.connectorNames(),
                  }),
                },
              ],
            };
          }
          const tool = found.tools.find(t => t.name === toolName);
          if (!tool) {
            return {
              isError: true,
              output: [
                {
                  type: 'text' as const,
                  text: JSON.stringify({
                    error: 'unknown_tool',
                    connector: connectorName,
                    tool: toolName,
                    status: found.server.status,
                    authHint: found.server.authHint,
                    lastError: found.server.lastError,
                    availableTools: found.tools.map(t => t.name).sort().slice(0, 20),
                  }),
                },
              ],
            };
          }
          const description = truncateText(
            scrubConnectorText(tool.description ?? '', found.secrets),
            MAX_DISCOVER_FULL_DESC_CHARS,
          );
          return {
            output: [
              {
                type: 'text' as const,
                text: JSON.stringify({
                  mode: 'tool',
                  connector: connectorName,
                  status: found.server.status,
                  schemaVersion: found.server.schemaVersion,
                  tool: {
                    name: tool.name,
                    description,
                    inputSchema: tool.inputSchema ?? null,
                    ...(tool.annotations ? { annotations: tool.annotations } : {}),
                  },
                }),
              },
            ],
          };
        }

        // Mode 2: Single-connector listing
        if (connectorName) {
          const found = manager.getConnectorTools(connectorName);
          if (!found) {
            return {
              isError: true,
              output: [
                {
                  type: 'text' as const,
                  text: JSON.stringify({
                    error: 'unknown_connector',
                    connector: connectorName,
                    availableConnectors: manager.connectorNames(),
                  }),
                },
              ],
            };
          }
          if (found.tools.length === 0 && found.server.status !== 'connected') {
            return {
              output: [
                {
                  type: 'text' as const,
                  text: JSON.stringify({
                    mode: 'connector',
                    connector: connectorName,
                    status: found.server.status,
                    authHint: found.server.authHint,
                    lastError: found.server.lastError,
                    schemaVersion: found.server.schemaVersion,
                    totalMatches: 0,
                    truncated: false,
                    tools: [],
                  }),
                },
              ],
            };
          }

          const includeSchemas = Boolean(args.includeSchemas);
          const limit = Math.min(Math.max(args.limit ?? (includeSchemas ? 10 : 20), 1), 50);
          const matcher = query ? compileMatcher(query) : undefined;

          const matched = found.tools.filter(tool => {
            if (!matcher) return true;
            const desc = scrubConnectorText(tool.description ?? '', found.secrets);
            return matcher.match(`${connectorName} ${tool.name} ${desc}`);
          });

          const packed: ReturnType<typeof formatToolSummary>[] = [];
          let usedChars = 256;
          let truncated = false;
          for (const tool of matched) {
            if (packed.length >= limit) {
              truncated = true;
              break;
            }
            const item = formatToolSummary(connectorName, tool, found.secrets, includeSchemas);
            const itemChars = JSON.stringify(item).length + 1;
            if (packed.length > 0 && usedChars + itemChars > MAX_DISCOVER_OUTPUT_CHARS) {
              truncated = true;
              break;
            }
            packed.push(item);
            usedChars += itemChars;
          }

          return {
            output: [
              {
                type: 'text' as const,
                text: JSON.stringify({
                  mode: 'connector',
                  connector: connectorName,
                  status: found.server.status,
                  schemaVersion: found.server.schemaVersion,
                  ...(matcher ? { matchMode: matcher.matchMode } : {}),
                  totalMatches: matched.length,
                  truncated,
                  tools: packed,
                }),
              },
            ],
          };
        }

        // Mode 3: Broad cross-connector search (never includes full inputSchemas)
        const limit = Math.min(Math.max(args.limit ?? 20, 1), 50);
        const matcher = query ? compileMatcher(query) : undefined;
        const allTools = manager.allConnectorTools();
        const matched = allTools.filter(rec => {
          if (!matcher) return true;
          const desc = scrubConnectorText(rec.tool.description ?? '', rec.secrets);
          return matcher.match(`${rec.connector} ${rec.tool.name} ${desc}`);
        });

        const packed: ReturnType<typeof formatToolSummary>[] = [];
        let usedChars = 256;
        let truncated = false;
        for (const rec of matched) {
          if (packed.length >= limit) {
            truncated = true;
            break;
          }
          const item = formatToolSummary(rec.connector, rec.tool, rec.secrets, false);
          const itemChars = JSON.stringify(item).length + 1;
          if (packed.length > 0 && usedChars + itemChars > MAX_DISCOVER_OUTPUT_CHARS) {
            truncated = true;
            break;
          }
          packed.push(item);
          usedChars += itemChars;
        }

        return {
          output: [
            {
              type: 'text' as const,
              text: JSON.stringify({
                mode: 'search',
                ...(matcher ? { matchMode: matcher.matchMode } : {}),
                totalMatches: matched.length,
                truncated,
                tools: packed,
              }),
            },
          ],
        };
      },
    }),
    effect: 'none',
    mutatesState: false,
  };

  const connectorCall: ModuleTool = {
    ...defineTool({
      name: 'connector_call',
      description:
        'Invoke a tool on a configured MCP connector with validated arguments. Use connector_discover first if you need the tool name or inputSchema.',
      parameters: Type.Object({
        connector: Type.String({ minLength: 1, description: 'Configured connector name.' }),
        tool: Type.String({ minLength: 1, description: 'Exact remote tool name on the connector.' }),
        arguments: Type.Optional(
          Type.Record(Type.String(), Type.Unknown(), {
            description: 'JSON object of tool arguments matching the tool inputSchema.',
          }),
        ),
        timeoutMs: Type.Optional(
          Type.Integer({
            minimum: 1_000,
            maximum: 300_000,
            description: 'Optional call timeout in milliseconds (1000-300000, default 60000).',
          }),
        ),
      }),
      ...deferredFlag,
      replay: 'unsafe',
      async execute(args, _api, callCtx) {
        return manager.callTool({
          connector: args.connector,
          tool: args.tool,
          arguments: args.arguments,
          timeoutMs: args.timeoutMs,
          abortSignal: callCtx.abortSignal,
        });
      },
    }),
    effect: 'unknown',
    mutatesState: true,
    allowInPlan: args => manager.isLiveReadOnlyTool(args),
  };

  return [connectorStatus, connectorDiscover, connectorCall];
}
