import { z } from 'zod';
import { defineContract } from '../wire/contract.js';

export const OBSERVABILITY_LIMITS = {
  maxTurns: 40,
  maxTopToolOutputs: 5,
  maxPreviewChars: 120,
  maxSummaryConversations: 10,
} as const;

const nonNegInt = z.number().int().min(0);
const rate = z.number().min(0).max(1);

/** Estimated active context token breakdown by message/tool category. */
export const ContextBreakdownSchema = z.strictObject({
  systemAndTools: nonNegInt,
  builtinToolsCount: nonNegInt,
  mcpToolsCount: nonNegInt,
  toolSchemasTokens: nonNegInt,
  userMessages: nonNegInt,
  assistantText: nonNegInt,
  assistantReasoning: nonNegInt,
  toolCalls: nonNegInt,
  toolResults: nonNegInt,
  totalEstimatedTokens: nonNegInt,
});
export type ContextBreakdown = z.infer<typeof ContextBreakdownSchema>;

/** One of the largest tool outputs in the active context window. */
export const TopToolOutputSchema = z.strictObject({
  toolName: z.string(),
  estimatedTokens: nonNegInt,
  entryId: z.number().int(),
  preview: z.string().max(OBSERVABILITY_LIMITS.maxPreviewChars),
});
export type TopToolOutput = z.infer<typeof TopToolOutputSchema>;

/** Reason why prompt cache did not hit or was invalidated on a turn. */
export const CacheBreakReasonSchema = z.enum([
  'model_switch',
  'compaction',
  'cold_start',
  'prefix_drift',
]);
export type CacheBreakReason = z.infer<typeof CacheBreakReasonSchema>;

/** Per-assistant-turn usage and prompt cache diagnostics. */
export const TurnCacheMetricSchema = z.strictObject({
  turnIndex: nonNegInt,
  entryId: z.number().int(),
  model: z.string(),
  provider: z.string().optional(),
  inputTokens: nonNegInt,
  outputTokens: nonNegInt,
  cacheReadTokens: nonNegInt,
  cacheWriteTokens: nonNegInt,
  hitRate: rate,
  cacheBroke: z.boolean(),
  breakReason: CacheBreakReasonSchema.nullable(),
});
export type TurnCacheMetric = z.infer<typeof TurnCacheMetricSchema>;

export const ObservabilityDiagnosticLevelSchema = z.enum(['info', 'warn']);
export type ObservabilityDiagnosticLevel = z.infer<typeof ObservabilityDiagnosticLevelSchema>;

/** M9 context engineering diagnostics for one conversation. */
export const ContextEngineeringMetricsSchema = z.strictObject({
  clearedToolResults: nonNegInt,
  spillFilesCount: nonNegInt,
  workingStateReminderCount: nonNegInt,
  hasWorkingStateReminder: z.boolean(),
  /** Human-facing projected occupancy after clearing; never included in model requests. */
  effectiveTokens: nonNegInt,
  /** Projected occupancy percentage relative to the model's blocking compaction threshold. */
  occupancyPercent: nonNegInt.nullable(),
  blockingThreshold: nonNegInt.nullable(),
});
export type ContextEngineeringMetrics = z.infer<typeof ContextEngineeringMetricsSchema>;

/** Actionable diagnostic message for context occupancy or prompt caching. */
export const ObservabilityDiagnosticSchema = z.strictObject({
  level: ObservabilityDiagnosticLevelSchema,
  code: z.string(),
  message: z.string(),
});
export type ObservabilityDiagnostic = z.infer<typeof ObservabilityDiagnosticSchema>;

/** Full context breakdown, prompt cache timeline, and diagnostics for one conversation. */
export const ContextInspectionSchema = z.strictObject({
  conversationId: z.string().min(1),
  observedAt: z.iso.datetime(),
  activeEntryCount: nonNegInt,
  totalEntryCount: nonNegInt,
  compactionCount: nonNegInt,
  breakdown: ContextBreakdownSchema,
  topToolOutputs: z.array(TopToolOutputSchema),
  turns: z.array(TurnCacheMetricSchema),
  totalTurns: nonNegInt,
  totalInputTokens: nonNegInt,
  totalOutputTokens: nonNegInt,
  totalCacheReadTokens: nonNegInt,
  totalCacheWriteTokens: nonNegInt,
  overallCacheHitRate: rate,
  latestContextTokens: nonNegInt,
  contextWindow: nonNegInt.nullable(),
  occupancyRatio: z.number().min(0).nullable(),
  diagnostics: z.array(ObservabilityDiagnosticSchema),
  contextEngineering: ContextEngineeringMetricsSchema.optional(),
});
export type ContextInspection = z.infer<typeof ContextInspectionSchema>;

/** Compact prompt cache summary for a single conversation. */
export const ConversationCacheSummarySchema = z.strictObject({
  conversationId: z.string().min(1),
  title: z.string(),
  updatedAt: z.iso.datetime(),
  turnCount: nonNegInt,
  totalInputTokens: nonNegInt,
  totalOutputTokens: nonNegInt,
  totalCacheReadTokens: nonNegInt,
  totalCacheWriteTokens: nonNegInt,
  overallCacheHitRate: rate,
  latestContextTokens: nonNegInt,
  contextWindow: nonNegInt.nullable(),
  occupancyRatio: z.number().min(0).nullable(),
  compactionCount: nonNegInt,
  cacheBreakCount: nonNegInt,
  warningCount: nonNegInt,
});
export type ConversationCacheSummary = z.infer<typeof ConversationCacheSummarySchema>;

/** Aggregate prompt cache statistics across up to 10 recent conversations. */
export const ObservabilitySummarySchema = z.strictObject({
  observedAt: z.iso.datetime(),
  conversationCount: nonNegInt,
  totalTurns: nonNegInt,
  totalInputTokens: nonNegInt,
  totalOutputTokens: nonNegInt,
  totalCacheReadTokens: nonNegInt,
  totalCacheWriteTokens: nonNegInt,
  overallCacheHitRate: rate,
  totalCompactions: nonNegInt,
  totalCacheBreaks: nonNegInt,
  conversations: z.array(ConversationCacheSummarySchema),
});
export type ObservabilitySummary = z.infer<typeof ObservabilitySummarySchema>;

/**
 * Observability: context window breakdown, prompt cache hit-rate timeline, and actionable diagnostics.
 * Errors: `unknown_conversation`.
 */
export const observability = defineContract({
  name: 'observability',
  methods: {
    inspect: {
      input: z.strictObject({ conversationId: z.string().min(1) }),
      output: ContextInspectionSchema,
    },
    summary: {
      input: z.strictObject({}),
      output: ObservabilitySummarySchema,
    },
  },
  events: {},
});
