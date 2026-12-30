import { join } from 'node:path';
import type { Tool } from '@modelcontextprotocol/client';
import type { McpServer } from '@wivyn/protocol';
import { defineTool, Type, type ModuleTool } from '../../runtime/module.js';
import { PI_MAX_TOOL_OUTPUT_BYTES, PI_MAX_TOOL_OUTPUT_LINES } from '../../runtime/tool-output.js';
import { summarizeSchemaParameters } from './call.js';
import type { ConnectorManager } from './manager.js';
import {
  type ConnectorSecretBag,
  scrubConnectorText,
  scrubConnectorValue,
} from './secrets.js';

export const MAX_PROMPT_CONNECTORS = 32;
export const MAX_PROMPT_DESCRIPTION_CHARS = 120;
export const MAX_DISCOVER_OUTPUT_CHARS = 16_000;
export const MAX_DISCOVER_QUERY_CHARS = 200;
export const MAX_DISCOVER_SUMMARY_DESC_CHARS = 160;
export const MAX_DISCOVER_FULL_DESC_CHARS = 2_000;
const MAX_SUMMARY_ANNOTATIONS_CHARS = 1_000;
const MAX_REGEX_QUANTIFIERS = 10;
const MAX_REGEX_VARIABLE_QUANTIFIERS = 3;
const MAX_REGEX_VARIABLE_QUANTIFIERS_WITH_ALTERNATION = 1;
const MAX_REGEX_UNBOUNDED_QUANTIFIERS = 2;
const MAX_REGEX_GROUP_DEPTH = 4;
const MAX_REGEX_REPEAT_BOUND = 20;
const MAX_REGEX_ALTERNATION_GROUPS = 3;
const MAX_REGEX_GROUPED_PIPES = 6;

function truncateText(text: string, maxChars: number): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxChars) return compact;
  return `${compact.slice(0, Math.max(0, maxChars - 3))}...`;
}

function isQuantifierChar(ch: string | undefined): boolean {
  return ch === '*' || ch === '+' || ch === '{';
}

function parseRepeatBound(
  pattern: string,
  startIndex: number,
): {
  endIndex: number;
  maxRepeat: number;
  unbounded: boolean;
  variableWidth: boolean;
} | null {
  let i = startIndex + 1;
  let num1 = '';
  while (i < pattern.length && pattern[i]! >= '0' && pattern[i]! <= '9') {
    num1 += pattern[i]!;
    i++;
  }
  if (!num1) return null;
  const minRepeat = Number(num1);
  if (pattern[i] === '}') {
    return { endIndex: i, maxRepeat: minRepeat, unbounded: false, variableWidth: false };
  }
  if (pattern[i] !== ',') return null;
  i++;
  let num2 = '';
  while (i < pattern.length && pattern[i]! >= '0' && pattern[i]! <= '9') {
    num2 += pattern[i]!;
    i++;
  }
  if (pattern[i] !== '}') return null;
  if (!num2) {
    return { endIndex: i, maxRepeat: minRepeat, unbounded: true, variableWidth: true };
  }
  const maxRepeat = Number(num2);
  if (maxRepeat < minRepeat) return null;
  return {
    endIndex: i,
    maxRepeat: Math.max(minRepeat, maxRepeat),
    unbounded: false,
    variableWidth: maxRepeat !== minRepeat,
  };
}

/** Rejects regex constructs prone to catastrophic backtracking (nested quantifiers, quantified alternations, backreferences, lookarounds, excessive repetitions). */
function isUnsafeRegex(pattern: string): boolean {
  if (pattern.length > MAX_DISCOVER_QUERY_CHARS) return true;
  let inCharClass = false;
  let quantifierCount = 0;
  let variableWidthCount = 0;
  let unboundedCount = 0;
  let alternationGroupCount = 0;
  let groupedPipeCount = 0;
  const groupStack: Array<{
    hasQuantifier: boolean;
    hasAlternation: boolean;
    hasOwnAlternation: boolean;
  }> = [];

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === '\\') {
      const next = pattern[i + 1];
      if (!inCharClass && next) {
        // Backreferences (\1..\9 or \k<name>)
        if ((next >= '1' && next <= '9') || (next === 'k' && pattern[i + 2] === '<')) {
          return true;
        }
      }
      i += 1;
      continue;
    }

    if (inCharClass) {
      if (ch === ']') inCharClass = false;
      continue;
    }

    if (ch === '[') {
      inCharClass = true;
      continue;
    }

    if (ch === '(') {
      if (groupStack.length >= MAX_REGEX_GROUP_DEPTH) return true;
      // Reject lookarounds (?=...), (?!...), (?<=...), (?<!...)
      if (pattern[i + 1] === '?') {
        const marker = pattern[i + 2];
        if (marker === '=' || marker === '!' || (marker === '<' && (pattern[i + 3] === '=' || pattern[i + 3] === '!'))) {
          return true;
        }
      }
      groupStack.push({ hasQuantifier: false, hasAlternation: false, hasOwnAlternation: false });
      continue;
    }

    if (ch === '|') {
      const top = groupStack.at(-1);
      if (top) {
        top.hasAlternation = true;
        top.hasOwnAlternation = true;
        groupedPipeCount += 1;
        if (groupedPipeCount > MAX_REGEX_GROUPED_PIPES) return true;
      }
      continue;
    }

    if (ch === ')') {
      const closed = groupStack.pop();
      if (!closed) continue;
      if (closed.hasOwnAlternation) {
        alternationGroupCount += 1;
        if (alternationGroupCount > MAX_REGEX_ALTERNATION_GROUPS) return true;
      }
      const next = pattern[i + 1];
      if (isQuantifierChar(next) || next === '?') {
        if (next !== '?' && (closed.hasQuantifier || closed.hasAlternation)) {
          return true;
        }
        const parent = groupStack.at(-1);
        if (parent) {
          parent.hasQuantifier = true;
          if (closed.hasAlternation) parent.hasAlternation = true;
        }
      } else {
        const parent = groupStack.at(-1);
        if (parent) {
          if (closed.hasQuantifier) parent.hasQuantifier = true;
          if (closed.hasAlternation) parent.hasAlternation = true;
        }
      }
      continue;
    }

    if (ch === '*' || ch === '+' || ch === '?') {
      // Ignore non-capturing/named group prefix `(?` and lazy modifier after another quantifier.
      const prev = pattern[i - 1];
      if (ch === '?' && (prev === '(' || prev === '*' || prev === '+' || prev === '?' || prev === '}')) {
        continue;
      }
      quantifierCount += 1;
      if (quantifierCount > MAX_REGEX_QUANTIFIERS) return true;
      variableWidthCount += 1;
      if (variableWidthCount > MAX_REGEX_VARIABLE_QUANTIFIERS) return true;
      if (ch === '*' || ch === '+') {
        unboundedCount += 1;
        if (unboundedCount > MAX_REGEX_UNBOUNDED_QUANTIFIERS) return true;
      }
      const top = groupStack.at(-1);
      if (top) top.hasQuantifier = true;
      continue;
    }

    if (ch === '{') {
      const parsed = parseRepeatBound(pattern, i);
      if (parsed) {
        if (parsed.maxRepeat > MAX_REGEX_REPEAT_BOUND) return true;
        quantifierCount += 1;
        if (quantifierCount > MAX_REGEX_QUANTIFIERS) return true;
        if (parsed.variableWidth) {
          variableWidthCount += 1;
          if (variableWidthCount > MAX_REGEX_VARIABLE_QUANTIFIERS) return true;
        }
        if (parsed.unbounded) {
          unboundedCount += 1;
          if (unboundedCount > MAX_REGEX_UNBOUNDED_QUANTIFIERS) return true;
        }
        const top = groupStack.at(-1);
        if (top) top.hasQuantifier = true;
        i = parsed.endIndex;
      }
    }
  }
  if (
    alternationGroupCount > 0 &&
    variableWidthCount > MAX_REGEX_VARIABLE_QUANTIFIERS_WITH_ALTERNATION
  ) {
    return true;
  }
  return false;
}

function compileMatcher(query: string): {
  readonly match: (haystack: string) => boolean;
  readonly matchMode: 'regex' | 'literal_fallback';
} {
  const literal = () => {
    const lower = query.slice(0, MAX_DISCOVER_QUERY_CHARS).toLowerCase();
    return {
      match: (haystack: string) => haystack.toLowerCase().includes(lower),
      matchMode: 'literal_fallback' as const,
    };
  };
  if (query.length > MAX_DISCOVER_QUERY_CHARS || isUnsafeRegex(query)) {
    return literal();
  }
  try {
    const re = new RegExp(query, 'i');
    return { match: haystack => re.test(haystack), matchMode: 'regex' };
  } catch {
    return literal();
  }
}

type ToolSummaryItem = {
  readonly connector: string;
  readonly name: string;
  readonly description: string;
  readonly parameters: { readonly required: string[]; readonly properties: string[] };
  readonly annotations?: unknown;
  readonly inputSchema?: unknown;
  readonly inputSchemaTruncated?: boolean;
};

function boundedAnnotations(annotations: unknown, secrets: ConnectorSecretBag): unknown | undefined {
  if (!annotations) return undefined;
  const scrubbed = scrubConnectorValue(annotations, secrets);
  return JSON.stringify(scrubbed).length <= MAX_SUMMARY_ANNOTATIONS_CHARS ? scrubbed : undefined;
}

function formatToolSummary(
  connector: string,
  tool: Tool,
  secrets: ConnectorSecretBag,
  includeSchema: boolean,
): ToolSummaryItem {
  const scrubbedDesc = scrubConnectorText(tool.description ?? '', secrets);
  const scrubbedSchema = tool.inputSchema ? scrubConnectorValue(tool.inputSchema, secrets) : null;
  const annotations = boundedAnnotations(tool.annotations, secrets);
  return {
    connector,
    name: tool.name,
    description: truncateText(scrubbedDesc, MAX_DISCOVER_SUMMARY_DESC_CHARS),
    parameters: summarizeSchemaParameters(scrubbedSchema),
    ...(annotations !== undefined ? { annotations } : {}),
    ...(includeSchema ? { inputSchema: scrubbedSchema } : {}),
  };
}

/**
 * Renders the cache-stable static connector catalog prompt section: configured connector names,
 * static descriptions, and static tool guidance only — never live health status, latency, error
 * strings, auth hints, or dynamic tool counts (ADR-0038 §4.1). Returns `undefined` when zero
 * connectors are configured so unused setups add zero prompt overhead.
 */
export function renderConnectorCatalogSection(
  home: string,
  servers: readonly Pick<McpServer, 'name' | 'description'>[],
): string | undefined {
  if (servers.length === 0) return undefined;
  const configPath = join(home, 'mcp.json');

  const lines: string[] = [`Configured MCP connectors (${configPath}):`];
  const sorted = [...servers].sort((a, b) => a.name.localeCompare(b.name));
  const shown = sorted.slice(0, MAX_PROMPT_CONNECTORS);
  for (const server of shown) {
    let line = `- ${server.name}`;
    if (server.description) {
      line += `: ${truncateText(server.description, MAX_PROMPT_DESCRIPTION_CHARS)}`;
    }
    lines.push(line);
  }
  if (sorted.length > MAX_PROMPT_CONNECTORS) {
    lines.push(`- ... and ${sorted.length - MAX_PROMPT_CONNECTORS} more (use connector_status to list all)`);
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
  options: {
    readonly deferred?: boolean;
    readonly resolveConversationId?: (nativeId: unknown) => Promise<string | number | undefined>;
    readonly isPlanning?: (nativeId: unknown) => Promise<boolean>;
  } = {},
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
          const server = manager.get(args.connector);
          if (!server) {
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
        query: Type.Optional(
          Type.String({
            maxLength: MAX_DISCOVER_QUERY_CHARS,
            description:
              'Case-insensitive regex (or literal fallback, max 200 chars) filter across connector, tool name, and description.',
          }),
        ),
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

        if (toolName && !connectorName) {
          return {
            isError: true,
            output: [
              {
                type: 'text' as const,
                text: JSON.stringify({
                  error: 'connector_required',
                  message:
                    'The "tool" parameter requires "connector" to be specified. Use "query" for cross-connector search.',
                  availableConnectors: manager.connectorNames(),
                }),
              },
            ],
          };
        }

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
          const scrubbedSchema = tool.inputSchema ? scrubConnectorValue(tool.inputSchema, found.secrets) : null;
          const scrubbedAnnotations = tool.annotations
            ? scrubConnectorValue(tool.annotations, found.secrets)
            : undefined;
          const fullPayload = {
            mode: 'tool',
            connector: connectorName,
            status: found.server.status,
            schemaVersion: found.server.schemaVersion,
            truncated: false,
            tool: {
              name: tool.name,
              description,
              inputSchema: scrubbedSchema,
              ...(scrubbedAnnotations !== undefined ? { annotations: scrubbedAnnotations } : {}),
            },
          };
          let serialized = JSON.stringify(fullPayload);
          if (serialized.length > MAX_DISCOVER_OUTPUT_CHARS) {
            const safeAnnotations = boundedAnnotations(tool.annotations, found.secrets);
            const compactBase = {
              mode: 'tool',
              connector: connectorName,
              status: found.server.status,
              schemaVersion: found.server.schemaVersion,
              truncated: true,
              tool: {
                name: tool.name,
                description: truncateText(description, MAX_DISCOVER_SUMMARY_DESC_CHARS),
                parameters: summarizeSchemaParameters(scrubbedSchema),
                inputSchemaTruncated: true,
                inputSchemaPreview: '',
                ...(safeAnnotations !== undefined ? { annotations: safeAnnotations } : {}),
              },
            };
            const baseLen = JSON.stringify(compactBase).length;
            const rawSchemaJson = JSON.stringify(scrubbedSchema ?? null);
            const previewBudget = Math.max(0, MAX_DISCOVER_OUTPUT_CHARS - baseLen - 16);
            // Account for JSON string escaping overhead conservatively, trimming until serialized fits.
            let sliceLen = Math.min(rawSchemaJson.length, previewBudget);
            for (;;) {
              compactBase.tool.inputSchemaPreview = rawSchemaJson.slice(0, sliceLen);
              serialized = JSON.stringify(compactBase);
              if (serialized.length <= MAX_DISCOVER_OUTPUT_CHARS || sliceLen === 0) break;
              const excess = serialized.length - MAX_DISCOVER_OUTPUT_CHARS;
              sliceLen = Math.max(0, sliceLen - Math.max(excess, Math.ceil(sliceLen / 4)));
            }
          }
          return {
            output: [{ type: 'text' as const, text: serialized }],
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
            const desc = scrubConnectorText(tool.description ?? '', found.secrets).slice(0, MAX_DISCOVER_FULL_DESC_CHARS);
            return matcher.match(`${connectorName} ${tool.name} ${desc}`);
          });

          const packed: ToolSummaryItem[] = [];
          const envelopeOverhead = JSON.stringify({
            mode: 'connector',
            connector: connectorName,
            status: found.server.status,
            schemaVersion: found.server.schemaVersion,
            ...(matcher ? { matchMode: matcher.matchMode } : {}),
            totalMatches: matched.length,
            truncated: false,
            tools: [],
          }).length;
          let usedChars = envelopeOverhead;
          let truncated = false;
          for (const tool of matched) {
            if (packed.length >= limit) {
              truncated = true;
              break;
            }
            let item = formatToolSummary(connectorName, tool, found.secrets, includeSchemas);
            let itemChars = JSON.stringify(item).length + (packed.length > 0 ? 1 : 0);
            if (usedChars + itemChars > MAX_DISCOVER_OUTPUT_CHARS) {
              if (packed.length === 0 && includeSchemas) {
                item = {
                  ...formatToolSummary(connectorName, tool, found.secrets, false),
                  inputSchemaTruncated: true,
                };
                itemChars = JSON.stringify(item).length;
                truncated = true;
                if (usedChars + itemChars <= MAX_DISCOVER_OUTPUT_CHARS) {
                  packed.push(item);
                  usedChars += itemChars;
                }
                break;
              }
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
          const desc = scrubConnectorText(rec.tool.description ?? '', rec.secrets).slice(0, MAX_DISCOVER_FULL_DESC_CHARS);
          return matcher.match(`${rec.connector} ${rec.tool.name} ${desc}`);
        });

        const packed: ToolSummaryItem[] = [];
        const envelopeOverhead = JSON.stringify({
          mode: 'search',
          ...(matcher ? { matchMode: matcher.matchMode } : {}),
          totalMatches: matched.length,
          truncated: false,
          tools: [],
        }).length;
        let usedChars = envelopeOverhead;
        let truncated = false;
        for (const rec of matched) {
          if (packed.length >= limit) {
            truncated = true;
            break;
          }
          const item = formatToolSummary(rec.connector, rec.tool, rec.secrets, false);
          const itemChars = JSON.stringify(item).length + (packed.length > 0 ? 1 : 0);
          if (usedChars + itemChars > MAX_DISCOVER_OUTPUT_CHARS) {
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
      outputLimits: {
        maxBytes: PI_MAX_TOOL_OUTPUT_BYTES,
        maxLines: PI_MAX_TOOL_OUTPUT_LINES,
        retain: 'head',
      },
      async execute(args, api, callCtx) {
        const [conversationId, requireReadOnly] = await Promise.all([
          options.resolveConversationId
            ? options.resolveConversationId(api?.conversationId).catch(() => api?.conversationId)
            : Promise.resolve(api?.conversationId),
          options.isPlanning
            ? options.isPlanning(api?.conversationId)
            : Promise.resolve(false),
        ]);
        return manager.callTool({
          connector: args.connector,
          tool: args.tool,
          arguments: args.arguments,
          timeoutMs: args.timeoutMs,
          abortSignal: callCtx.abortSignal,
          conversationId,
          requireReadOnly,
        });
      },
    }),
    effect: 'unknown',
    mutatesState: true,
    allowInPlan: args => manager.isLiveReadOnlyTool(args),
  };

  return [connectorStatus, connectorDiscover, connectorCall];
}
