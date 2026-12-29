import {
  ContextInspectionSchema,
  observability,
  ObservabilitySummarySchema,
  serve,
  type ContextInspection,
  type ObservabilitySummary,
} from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext } from '../../runtime/module.js';
import {
  buildObservabilitySummary,
  inspectEntries,
  OBSERVABILITY_DEFAULTS,
  readConversationEntries,
  type ConversationCacheSummaryData,
} from './inspect.js';

export type ObservabilityApi = {
  inspect(conversationId: string): Promise<ContextInspection>;
  summary(): Promise<ObservabilitySummary>;
};

declare module '../../runtime/module.js' {
  interface ModuleApis {
    observability: ObservabilityApi;
  }
}

function resolveContextWindow(ctx: ModuleContext): number | null {
  if (!ctx.has('models')) return null;
  return ctx.use('models').completionLimits()?.contextWindow ?? null;
}

/**
 * Observability: inspects a conversation's active context breakdown, prompt cache hit-rate timeline,
 * cache break causes, and actionable diagnostics, plus recent multi-conversation cache summaries.
 */
export default defineModule(ctx => {
  async function inspectWithMeta(conversationId: string) {
    const conversation = await ctx.use('conversations').resolve(conversationId);
    const [entries, agent] = await Promise.all([
      readConversationEntries(conversation),
      conversation.agent(BACKGROUND_CONTEXT),
    ]);
    const observedAt = new Date(ctx.now()).toISOString();
    const connectorToolsCount = ctx.has('mcp') ? ctx.use('mcp').totalToolCount() : 0;
    const contextEngineering = ctx.has('context')
      ? await ctx
          .use('context')
          .inspectConversation(conversationId, { entries, agent })
          .catch(() => undefined)
      : undefined;
    const contextWindow = ctx.has('models')
      ? ctx.use('models').contextWindowFor(agent.model)
      : resolveContextWindow(ctx);
    const { inspection, cacheBreakCount } = inspectEntries({
      conversationId,
      entries,
      tools: ctx.tools(),
      connectorToolsCount,
      contextWindow,
      observedAt,
      contextEngineering,
    });
    return {
      inspection: ContextInspectionSchema.parse(inspection),
      cacheBreakCount,
    };
  }

  async function inspect(conversationId: string): Promise<ContextInspection> {
    return (await inspectWithMeta(conversationId)).inspection;
  }

  async function summary(): Promise<ObservabilitySummary> {
    const observedAt = new Date(ctx.now()).toISOString();
    const listed = await ctx.use('conversations').list();
    const recent = [...listed]
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, OBSERVABILITY_DEFAULTS.maxSummaryConversations);

    const items: ConversationCacheSummaryData[] = [];
    for (const meta of recent) {
      try {
        const { inspection, cacheBreakCount } = await inspectWithMeta(meta.conversationId);
        items.push({
          conversationId: meta.conversationId,
          title: meta.title,
          updatedAt: meta.updatedAt,
          turnCount: inspection.totalTurns,
          totalInputTokens: inspection.totalInputTokens,
          totalOutputTokens: inspection.totalOutputTokens,
          totalCacheReadTokens: inspection.totalCacheReadTokens,
          totalCacheWriteTokens: inspection.totalCacheWriteTokens,
          overallCacheHitRate: inspection.overallCacheHitRate,
          latestContextTokens: inspection.latestContextTokens,
          contextWindow: inspection.contextWindow,
          occupancyRatio: inspection.occupancyRatio,
          compactionCount: inspection.compactionCount,
          cacheBreakCount,
          warningCount: inspection.diagnostics.filter(item => item.level === 'warn').length,
        });
      } catch {
        // Skip conversations that disappear or cannot be read mid-summary.
      }
    }

    return ObservabilitySummarySchema.parse(buildObservabilitySummary(observedAt, items));
  }

  return {
    name: 'observability',
    description: 'Context window breakdown, prompt cache hit-rate timeline, and actionable diagnostics.',
    api: { inspect, summary } satisfies ObservabilityApi,
    methods: serve(observability, {
      inspect: ({ conversationId }) => inspect(conversationId),
      summary: () => summary(),
    }),
  };
});
