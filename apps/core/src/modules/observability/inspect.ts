import type { Conversation, EntryRecord } from '@earendil-works/pi-durable';
import type { Message, Usage } from '@earendil-works/pi-ai';
import { BACKGROUND_CONTEXT as context, type ModuleTool } from '../../runtime/module.js';

export const OBSERVABILITY_DEFAULTS = {
  maxTurns: 40,
  maxTopToolOutputs: 5,
  maxPreviewChars: 120,
  maxSummaryConversations: 10,
  imageEstimatedTokens: 1_200,
  highOccupancyThreshold: 0.75,
  lowCacheHitThreshold: 0.4,
  lowCacheHitMinTurns: 3,
  largeToolResultsRatio: 0.45,
} as const;

export type CacheBreakReason = 'model_switch' | 'compaction' | 'cold_start' | 'prefix_drift';

export type ContextBreakdown = {
  systemAndTools: number; builtinToolsCount: number; mcpToolsCount: number; toolSchemasTokens: number;
  userMessages: number; assistantText: number; assistantReasoning: number;
  toolCalls: number; toolResults: number; totalEstimatedTokens: number;
};

export type TopToolOutput = { toolName: string; estimatedTokens: number; entryId: number; preview: string };

export type TurnCacheMetric = {
  turnIndex: number; entryId: number; model: string; provider?: string;
  inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number;
  hitRate: number; cacheBroke: boolean; breakReason: CacheBreakReason | null;
};

export type ObservabilityDiagnostic = { level: 'info' | 'warn'; code: string; message: string };

export type ContextInspectionData = {
  conversationId: string; observedAt: string; activeEntryCount: number; totalEntryCount: number;
  compactionCount: number; breakdown: ContextBreakdown; topToolOutputs: TopToolOutput[];
  turns: TurnCacheMetric[]; totalTurns: number;
  totalInputTokens: number; totalOutputTokens: number; totalCacheReadTokens: number; totalCacheWriteTokens: number;
  overallCacheHitRate: number; latestContextTokens: number;
  contextWindow: number | null; occupancyRatio: number | null; diagnostics: ObservabilityDiagnostic[];
};

export type ConversationCacheSummaryData = {
  conversationId: string; title: string; updatedAt: string; turnCount: number;
  totalInputTokens: number; totalOutputTokens: number; totalCacheReadTokens: number; totalCacheWriteTokens: number;
  overallCacheHitRate: number; latestContextTokens: number;
  contextWindow: number | null; occupancyRatio: number | null;
  compactionCount: number; cacheBreakCount: number; warningCount: number;
};

export type ObservabilitySummaryData = {
  observedAt: string; conversationCount: number; totalTurns: number;
  totalInputTokens: number; totalOutputTokens: number; totalCacheReadTokens: number; totalCacheWriteTokens: number;
  overallCacheHitRate: number; totalCompactions: number; totalCacheBreaks: number;
  conversations: ConversationCacheSummaryData[];
};

export type ToolModuleLookup = (name: string) => { name: string; rootOnly: boolean } | undefined;

export type InspectEntriesInput = {
  conversationId: string;
  entries: readonly EntryRecord[];
  tools?: readonly Pick<ModuleTool, 'name' | 'description' | 'parameters' | 'deferred'>[];
  toolModule?: ToolModuleLookup;
  contextWindow: number | null;
  observedAt: string;
};

export type InspectEntriesResult = { inspection: ContextInspectionData; cacheBreakCount: number };

type ContentBlock = { type: string; text?: string };

const isCjkCodeUnit = (code: number) =>
  (code >= 0x4e00 && code <= 0x9fff) ||
  (code >= 0x3400 && code <= 0x4dbf) ||
  (code >= 0x3000 && code <= 0x30ff) ||
  (code >= 0xac00 && code <= 0xd7af) ||
  (code >= 0xf900 && code <= 0xfaff) ||
  (code >= 0xff00 && code <= 0xffef);

/** CJK-aware token estimation (~1.5 chars/token for CJK, ~4 chars/token for ASCII/other). */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        const cp = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i++;
        if (cp >= 0x20000 && cp <= 0x2fa1f) cjk++;
        else other++;
        continue;
      }
    }
    if (isCjkCodeUnit(code)) cjk++;
    else other++;
  }
  return Math.ceil(cjk / 1.5 + other / 4);
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

const clamp01 = (value: number) => (!Number.isFinite(value) || value <= 0 ? 0 : value >= 1 ? 1 : value);
const nonNegInt = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;

function estimateContentTokens(content: string | readonly ContentBlock[]): number {
  if (typeof content === 'string') return estimateTextTokens(content);
  let tokens = 0;
  for (const block of content) {
    if (block.type === 'text' && typeof block.text === 'string') tokens += estimateTextTokens(block.text);
    else if (block.type === 'image') tokens += OBSERVABILITY_DEFAULTS.imageEstimatedTokens;
  }
  return tokens;
}

function extractPreview(content: string | readonly ContentBlock[]): string {
  const raw =
    typeof content === 'string'
      ? content
      : content
          .map(b => (b.type === 'text' ? (b.text ?? '') : b.type === 'image' ? '[image]' : ''))
          .filter(Boolean)
          .join(' ');
  const compact = raw.replace(/\s+/g, ' ').trim();
  if (compact.length <= OBSERVABILITY_DEFAULTS.maxPreviewChars) return compact;
  return `${compact.slice(0, OBSERVABILITY_DEFAULTS.maxPreviewChars - 3)}...`;
}

function isMcpTool(tool: Pick<ModuleTool, 'name' | 'deferred'>, toolModule?: ToolModuleLookup): boolean {
  const owner = toolModule?.(tool.name);
  if (owner) return owner.name === 'mcp' && tool.name !== 'tool_search' && tool.name !== 'tool_call';
  return Boolean(tool.deferred) || tool.name.startsWith('mcp_');
}

function analyzeTools(
  tools: readonly Pick<ModuleTool, 'name' | 'description' | 'parameters' | 'deferred'>[],
  toolModule?: ToolModuleLookup,
) {
  let builtinToolsCount = 0;
  let mcpToolsCount = 0;
  let toolSchemasTokens = 0;
  for (const tool of tools) {
    if (isMcpTool(tool, toolModule)) mcpToolsCount++;
    else builtinToolsCount++;
    toolSchemasTokens += estimateTextTokens(
      safeJson({ name: tool.name, description: tool.description ?? '', parameters: tool.parameters ?? {} }),
    );
  }
  return { builtinToolsCount, mcpToolsCount, toolSchemasTokens };
}

const isHeadMarker = (entry: EntryRecord) =>
  entry.head !== undefined || entry.kind === 'pi.compaction' || entry.kind === 'pi.reset';

/** Selects active context entries following the latest compaction/reset boundary. */
export function selectActiveEntries(entries: readonly EntryRecord[]): EntryRecord[] {
  let markerIdx = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (isHeadMarker(entries[i]!)) {
      markerIdx = i;
      break;
    }
  }
  if (markerIdx === -1) return [...entries];
  const marker = entries[markerIdx]!;
  if (marker.head === undefined) return entries.slice(markerIdx);
  const firstKept = marker.head;
  return [
    marker,
    ...entries.filter(e => e.id >= firstKept && e.id !== marker.id && !isHeadMarker(e)),
  ];
}

function estimateSystemTextTokens(message: Extract<Message, { role: 'system' }>): number {
  let tokens = estimateContentTokens(message.content);
  for (const [k, v] of Object.entries(message.sections ?? {})) {
    if (typeof v === 'string') tokens += estimateTextTokens(k) + estimateTextTokens(v);
  }
  return tokens;
}

function estimateSingleMessageTokens(message: Message): number {
  if (message.role === 'system') {
    return estimateSystemTextTokens(message) + (message.toolsAdded?.length ? estimateTextTokens(safeJson(message.toolsAdded)) : 0);
  }
  if (message.role === 'user' || message.role === 'toolResult') return estimateContentTokens(message.content);
  let tokens = 0;
  for (const block of message.content) {
    if (block.type === 'text') tokens += estimateTextTokens(block.text);
    else if (block.type === 'thinking') tokens += estimateTextTokens(block.thinking);
    else if (block.type === 'toolCall') {
      tokens += estimateTextTokens(block.name) + estimateTextTokens(safeJson(block.arguments ?? {}));
    }
  }
  return tokens;
}

function reportedContextTokens(usage: Usage | undefined): number {
  if (!usage) return 0;
  const total = nonNegInt(usage.totalTokens);
  if (total > 0) return total;
  return nonNegInt(usage.input) + nonNegInt(usage.output) + nonNegInt(usage.cacheRead) + nonNegInt(usage.cacheWrite);
}

function computeBreakdown(
  activeEntries: readonly EntryRecord[],
  toolStats: { builtinToolsCount: number; mcpToolsCount: number; toolSchemasTokens: number },
): { breakdown: ContextBreakdown; topToolOutputs: TopToolOutput[] } {
  let systemTextTokens = 0, systemToolsTokens = 0, userMessages = 0;
  let assistantText = 0, assistantReasoning = 0, toolCalls = 0, toolResults = 0;
  const toolOutputs: TopToolOutput[] = [];

  for (const entry of activeEntries) {
    for (const message of entry.model ?? []) {
      if (message.role === 'system') {
        systemTextTokens += estimateSystemTextTokens(message);
        if (message.toolsAdded?.length) systemToolsTokens += estimateTextTokens(safeJson(message.toolsAdded));
      } else if (message.role === 'user') {
        userMessages += estimateContentTokens(message.content);
      } else if (message.role === 'assistant') {
        for (const block of message.content) {
          if (block.type === 'text') assistantText += estimateTextTokens(block.text);
          else if (block.type === 'thinking') assistantReasoning += estimateTextTokens(block.thinking);
          else if (block.type === 'toolCall') {
            toolCalls += estimateTextTokens(block.name) + estimateTextTokens(safeJson(block.arguments ?? {}));
          }
        }
      } else if (message.role === 'toolResult') {
        const estimatedTokens = estimateContentTokens(message.content);
        toolResults += estimatedTokens;
        toolOutputs.push({
          toolName: message.toolName || 'unknown',
          estimatedTokens,
          entryId: Number(entry.id),
          preview: extractPreview(message.content),
        });
      }
    }
  }

  const systemAndTools = systemTextTokens + Math.max(toolStats.toolSchemasTokens, systemToolsTokens);
  const totalEstimatedTokens =
    systemAndTools + userMessages + assistantText + assistantReasoning + toolCalls + toolResults;
  toolOutputs.sort((a, b) => b.estimatedTokens - a.estimatedTokens || a.entryId - b.entryId);

  return {
    breakdown: {
      systemAndTools,
      builtinToolsCount: toolStats.builtinToolsCount,
      mcpToolsCount: toolStats.mcpToolsCount,
      toolSchemasTokens: toolStats.toolSchemasTokens,
      userMessages,
      assistantText,
      assistantReasoning,
      toolCalls,
      toolResults,
      totalEstimatedTokens,
    },
    topToolOutputs: toolOutputs.slice(0, OBSERVABILITY_DEFAULTS.maxTopToolOutputs),
  };
}

function classifyCacheBreak(params: {
  prevTurn: TurnCacheMetric | undefined;
  model: string;
  provider: string;
  compactionSinceLastTurn: boolean;
  systemChangeSinceLastTurn: boolean;
  hitRate: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}): { cacheBroke: boolean; breakReason: CacheBreakReason | null } {
  const { prevTurn, model, provider, compactionSinceLastTurn, systemChangeSinceLastTurn, hitRate, cacheReadTokens, cacheWriteTokens } = params;
  if (!prevTurn) {
    return { cacheBroke: false, breakReason: cacheReadTokens === 0 ? 'cold_start' : null };
  }
  const modelChanged =
    model !== prevTurn.model ||
    (Boolean(provider) && Boolean(prevTurn.provider) && provider !== prevTurn.provider);
  if (modelChanged) {
    return hitRate < 0.5 || cacheReadTokens < prevTurn.cacheReadTokens
      ? { cacheBroke: true, breakReason: 'model_switch' }
      : { cacheBroke: false, breakReason: null };
  }
  if (compactionSinceLastTurn) {
    return hitRate < 0.5 || cacheReadTokens < prevTurn.cacheReadTokens
      ? { cacheBroke: true, breakReason: 'compaction' }
      : { cacheBroke: false, breakReason: null };
  }
  const hadWarmCache = prevTurn.hitRate >= 0.5 || prevTurn.cacheReadTokens > 0;
  const hadCacheWrite = prevTurn.cacheWriteTokens > 0;
  const sharpHitDrop = prevTurn.hitRate >= 0.5 && hitRate < 0.25;
  const readCollapsed = prevTurn.cacheReadTokens > 0 && cacheReadTokens < prevTurn.cacheReadTokens * 0.5;
  const fullRewrite = hadCacheWrite && cacheReadTokens === 0 && cacheWriteTokens > 0;
  const systemDrift = systemChangeSinceLastTurn && (hadWarmCache || hadCacheWrite) && hitRate < 0.5;
  return sharpHitDrop || readCollapsed || fullRewrite || systemDrift
    ? { cacheBroke: true, breakReason: 'prefix_drift' }
    : { cacheBroke: false, breakReason: null };
}

function computeLatestContextTokens(activeEntries: readonly EntryRecord[], fallback: number): number {
  let reported = 0;
  let lastReportedIdx = -1;
  for (let i = activeEntries.length - 1; i >= 0 && lastReportedIdx === -1; i--) {
    const models = activeEntries[i]!.model ?? [];
    for (let j = models.length - 1; j >= 0; j--) {
      const msg = models[j]!;
      if (msg.role === 'assistant') {
        const tokens = reportedContextTokens(msg.usage);
        if (tokens > 0) {
          reported = tokens;
          lastReportedIdx = i;
          break;
        }
      }
    }
  }
  if (lastReportedIdx === -1) return fallback;
  let trailing = 0;
  for (let i = lastReportedIdx + 1; i < activeEntries.length; i++) {
    for (const msg of activeEntries[i]!.model ?? []) trailing += estimateSingleMessageTokens(msg);
  }
  return reported + trailing;
}

function buildDiagnostics(params: {
  occupancyRatio: number | null;
  latestContextTokens: number;
  contextWindow: number | null;
  totalTurns: number;
  overallCacheHitRate: number;
  modelSwitchBreaks: number;
  compactionCount: number;
  breakdown: ContextBreakdown;
  topToolOutputs: readonly TopToolOutput[];
}): ObservabilityDiagnostic[] {
  const {
    occupancyRatio, latestContextTokens, contextWindow, totalTurns,
    overallCacheHitRate, modelSwitchBreaks, compactionCount, breakdown, topToolOutputs,
  } = params;
  const diagnostics: ObservabilityDiagnostic[] = [];

  if (occupancyRatio !== null && contextWindow !== null && occupancyRatio > OBSERVABILITY_DEFAULTS.highOccupancyThreshold) {
    diagnostics.push({
      level: 'warn',
      code: 'high_context_occupancy',
      message: `Context occupancy is ${Math.round(occupancyRatio * 100)}% (${latestContextTokens.toLocaleString()} / ${contextWindow.toLocaleString()} tokens). Consider compacting or starting a new thread.`,
    });
  }
  if (totalTurns >= OBSERVABILITY_DEFAULTS.lowCacheHitMinTurns && overallCacheHitRate < OBSERVABILITY_DEFAULTS.lowCacheHitThreshold) {
    diagnostics.push({
      level: 'warn',
      code: 'low_cache_hit_rate',
      message: `Prompt cache hit rate is ${Math.round(overallCacheHitRate * 100)}% across ${totalTurns} turns. Check for model switches, prefix drift, or a provider without prompt caching.`,
    });
  }
  if (modelSwitchBreaks > 0) {
    diagnostics.push({
      level: 'warn',
      code: 'model_switch_cache_break',
      message: `Model switching invalidated prompt cache ${modelSwitchBreaks} time${modelSwitchBreaks === 1 ? '' : 's'}. Stick to one model per thread to keep prompt cache warm.`,
    });
  }
  if (breakdown.totalEstimatedTokens > 0 && breakdown.toolResults / breakdown.totalEstimatedTokens > OBSERVABILITY_DEFAULTS.largeToolResultsRatio) {
    const pct = Math.round((breakdown.toolResults / breakdown.totalEstimatedTokens) * 100);
    diagnostics.push({
      level: 'warn',
      code: 'large_tool_results',
      message: `Tool outputs account for ${pct}% of active context (~${breakdown.toolResults.toLocaleString()} tokens). Largest output came from ${topToolOutputs[0]?.toolName ?? 'tool'}.`,
    });
  }
  if (compactionCount > 0) {
    diagnostics.push({
      level: 'info',
      code: 'compaction_occurred',
      message: `Conversation has been compacted ${compactionCount} time${compactionCount === 1 ? '' : 's'}.`,
    });
  }
  if (!diagnostics.some(d => d.level === 'warn') && totalTurns >= OBSERVABILITY_DEFAULTS.lowCacheHitMinTurns && overallCacheHitRate >= 0.75) {
    diagnostics.push({
      level: 'info',
      code: 'healthy_prompt_cache',
      message: `Prompt cache is healthy at ${Math.round(overallCacheHitRate * 100)}% hit rate across ${totalTurns} turns.`,
    });
  }
  return diagnostics;
}

/** Pure inspection of a conversation's durable entries for context breakdown and prompt cache metrics. */
export function inspectEntries(input: InspectEntriesInput): InspectEntriesResult {
  const { conversationId, entries, tools = [], toolModule, contextWindow, observedAt } = input;
  const activeEntries = selectActiveEntries(entries);
  const { breakdown, topToolOutputs } = computeBreakdown(activeEntries, analyzeTools(tools, toolModule));

  let compactionCount = 0;
  let compactionSinceLastTurn = false;
  let systemChangeSinceLastTurn = false;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalCacheWriteTokens = 0;
  let cacheBreakCount = 0;
  let modelSwitchBreaks = 0;
  const allTurns: TurnCacheMetric[] = [];

  for (const entry of entries) {
    if (entry.kind === 'pi.compaction') { compactionCount++; compactionSinceLastTurn = true; }
    else if (entry.kind === 'pi.reset') compactionSinceLastTurn = true;
    else if (entry.kind === 'pi.system' && allTurns.length > 0) systemChangeSinceLastTurn = true;

    for (const message of entry.model ?? []) {
      if (message.role !== 'assistant') continue;
      const inputTokens = nonNegInt(message.usage?.input);
      const outputTokens = nonNegInt(message.usage?.output);
      const cacheReadTokens = nonNegInt(message.usage?.cacheRead);
      const cacheWriteTokens = nonNegInt(message.usage?.cacheWrite);
      if (message.stopReason === 'pending' && inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens === 0) continue;

      const model = message.model || 'unknown';
      const provider = message.provider || '';
      const hitRate = clamp01(cacheReadTokens / Math.max(1, inputTokens + cacheReadTokens + cacheWriteTokens));
      const { cacheBroke, breakReason } = classifyCacheBreak({
        prevTurn: allTurns.at(-1), model, provider, compactionSinceLastTurn, systemChangeSinceLastTurn,
        hitRate, cacheReadTokens, cacheWriteTokens,
      });

      compactionSinceLastTurn = false;
      systemChangeSinceLastTurn = false;
      totalInputTokens += inputTokens;
      totalOutputTokens += outputTokens;
      totalCacheReadTokens += cacheReadTokens;
      totalCacheWriteTokens += cacheWriteTokens;
      if (cacheBroke) {
        cacheBreakCount++;
        if (breakReason === 'model_switch') modelSwitchBreaks++;
      }

      allTurns.push({
        turnIndex: allTurns.length + 1,
        entryId: Number(entry.id),
        model,
        ...(provider ? { provider } : {}),
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        hitRate,
        cacheBroke,
        breakReason,
      });
    }
  }

  const overallCacheHitRate = clamp01(totalCacheReadTokens / Math.max(1, totalInputTokens + totalCacheReadTokens + totalCacheWriteTokens));
  const latestContextTokens = computeLatestContextTokens(activeEntries, breakdown.totalEstimatedTokens);
  const validWindow = contextWindow !== null && contextWindow > 0 ? contextWindow : null;
  const occupancyRatio = validWindow !== null ? latestContextTokens / validWindow : null;

  return {
    inspection: {
      conversationId,
      observedAt,
      activeEntryCount: activeEntries.length,
      totalEntryCount: entries.length,
      compactionCount,
      breakdown,
      topToolOutputs,
      turns: allTurns.slice(-OBSERVABILITY_DEFAULTS.maxTurns),
      totalTurns: allTurns.length,
      totalInputTokens,
      totalOutputTokens,
      totalCacheReadTokens,
      totalCacheWriteTokens,
      overallCacheHitRate,
      latestContextTokens,
      contextWindow: validWindow,
      occupancyRatio,
      diagnostics: buildDiagnostics({
        occupancyRatio, latestContextTokens, contextWindow: validWindow,
        totalTurns: allTurns.length, overallCacheHitRate, modelSwitchBreaks,
        compactionCount, breakdown, topToolOutputs,
      }),
    },
    cacheBreakCount,
  };
}

/** Reads all durable entries of a conversation in ascending ID order. */
export async function readConversationEntries(conversation: Conversation): Promise<EntryRecord[]> {
  const entries: EntryRecord[] = [];
  let cursor: Parameters<Conversation['entries']>[2];
  do {
    const page = await conversation.entries({ order: 'ascending' }, 500, cursor, context);
    entries.push(...page.items);
    cursor = page.next;
  } while (cursor);
  return entries;
}

/** Aggregates prompt cache stats across up to 10 recent conversations. */
export function buildObservabilitySummary(
  observedAt: string,
  items: readonly ConversationCacheSummaryData[],
): ObservabilitySummaryData {
  let totalTurns = 0, totalInputTokens = 0, totalOutputTokens = 0;
  let totalCacheReadTokens = 0, totalCacheWriteTokens = 0, totalCompactions = 0, totalCacheBreaks = 0;
  for (const item of items) {
    totalTurns += item.turnCount;
    totalInputTokens += item.totalInputTokens;
    totalOutputTokens += item.totalOutputTokens;
    totalCacheReadTokens += item.totalCacheReadTokens;
    totalCacheWriteTokens += item.totalCacheWriteTokens;
    totalCompactions += item.compactionCount;
    totalCacheBreaks += item.cacheBreakCount;
  }
  const promptTokens = totalInputTokens + totalCacheReadTokens + totalCacheWriteTokens;
  return {
    observedAt,
    conversationCount: items.length,
    totalTurns,
    totalInputTokens,
    totalOutputTokens,
    totalCacheReadTokens,
    totalCacheWriteTokens,
    overallCacheHitRate: clamp01(totalCacheReadTokens / Math.max(1, promptTokens)),
    totalCompactions,
    totalCacheBreaks,
    conversations: [...items],
  };
}
