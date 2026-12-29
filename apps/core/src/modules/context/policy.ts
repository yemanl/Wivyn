import type { Message } from '@earendil-works/pi-ai';
import { calculateContextTokens } from '@earendil-works/pi-ai/utils/estimate';
import type { CompactionPolicy, CompactionSettings } from '@earendil-works/pi-durable';
import type { ContextBudgetBand } from '@wivyn/protocol';
import {
  clearEligibleToolResults,
  DEFAULT_MIN_CLEAR_TOOL_RESULT_TOKENS,
  estimateMessageTokens,
} from './clearing.js';
import {
  INTERNAL_CONTEXT_LABEL,
  renderWorkingStateReminder,
  type WorkingStateInput,
} from './working-state.js';

export const DEFAULT_BUDGET_WARN_PERCENT = 70;
export const DEFAULT_BUDGET_CRITICAL_PERCENT = 85;

export type ContextPolicyOverride = {
  readonly clearingThresholdTokens?: number | undefined;
  readonly keepRecentTokens?: number | undefined;
  readonly minToolResultTokens?: number | undefined;
  readonly budgetWarnPercent?: number | undefined;
  readonly budgetCriticalPercent?: number | undefined;
};

export type ContextThresholds = {
  readonly contextWindow: number;
  readonly blockingAt: number;
  readonly backgroundAt: number;
  readonly clearingThresholdTokens: number;
  readonly keepRecentTokens: number;
  readonly minToolResultTokens: number;
  readonly budgetWarnPercent: number;
  readonly budgetCriticalPercent: number;
};

export type ContextShapingResult = {
  readonly messages: readonly Message[];
  readonly clearedToolResults: number;
  readonly savedTokens: number;
  readonly workingStateReminderCount: number;
  readonly hasWorkingStateReminder: boolean;
  readonly budgetBand: ContextBudgetBand;
  readonly occupancyPercent: number | null;
  readonly effectiveTokens: number;
  readonly blockingThreshold: number | null;
  readonly changed: boolean;
};

function defaultPolicyForWindow(contextWindow: number): CompactionPolicy {
  const reserveTokens = Math.max(1_024, Math.min(32_768, Math.floor(contextWindow / 8)));
  const keepRecentTokens = Math.max(2_048, Math.min(65_536, Math.floor(contextWindow / 4)));
  const backgroundTokens = Math.max(1_024, Math.min(32_768, Math.floor(contextWindow / 8)));
  return {
    enabled: true,
    reserveTokens,
    keepRecentTokens,
    backgroundTokens,
  };
}

export function resolveEffectiveCompactionPolicy(
  contextWindow: number,
  modelKey: string | undefined,
  harnessCompaction?: CompactionSettings,
  conversationCompaction?: CompactionSettings,
): CompactionPolicy {
  const base = defaultPolicyForWindow(contextWindow);
  const layers = [
    modelKey ? conversationCompaction?.modelOverrides?.[modelKey] : undefined,
    modelKey ? harnessCompaction?.modelOverrides?.[modelKey] : undefined,
    conversationCompaction,
    harnessCompaction,
  ];
  const pick = <K extends keyof CompactionPolicy>(field: K): CompactionPolicy[K] => {
    for (const layer of layers) {
      if (layer && layer[field] !== undefined) return layer[field] as CompactionPolicy[K];
    }
    return base[field];
  };
  return {
    enabled: pick('enabled'),
    reserveTokens: pick('reserveTokens'),
    keepRecentTokens: pick('keepRecentTokens'),
    backgroundTokens: pick('backgroundTokens'),
  };
}

export function computeContextThresholds(
  contextWindow: number,
  policy: CompactionPolicy,
  override?: ContextPolicyOverride | null,
): ContextThresholds {
  const blockingAt = Math.max(1, contextWindow - policy.reserveTokens);
  const backgroundAt =
    policy.backgroundTokens > 0
      ? Math.max(1, blockingAt - policy.backgroundTokens)
      : Math.max(1, Math.floor(blockingAt * 0.85));
  const defaultClearing = Math.floor((backgroundAt + blockingAt) / 2);
  return {
    contextWindow,
    blockingAt,
    backgroundAt,
    clearingThresholdTokens: override?.clearingThresholdTokens ?? defaultClearing,
    keepRecentTokens: override?.keepRecentTokens ?? policy.keepRecentTokens,
    minToolResultTokens: override?.minToolResultTokens ?? DEFAULT_MIN_CLEAR_TOOL_RESULT_TOKENS,
    budgetWarnPercent: override?.budgetWarnPercent ?? DEFAULT_BUDGET_WARN_PERCENT,
    budgetCriticalPercent: override?.budgetCriticalPercent ?? DEFAULT_BUDGET_CRITICAL_PERCENT,
  };
}

export function evaluateBudgetBand(
  tokens: number,
  blockingAt: number,
  warnPercent = DEFAULT_BUDGET_WARN_PERCENT,
  criticalPercent = DEFAULT_BUDGET_CRITICAL_PERCENT,
): { readonly band: ContextBudgetBand; readonly occupancyPercent: number } {
  const ratio = blockingAt > 0 ? tokens / blockingAt : 0;
  const pct = Math.round(ratio * 100);
  if (ratio * 100 >= criticalPercent) return { band: 'critical', occupancyPercent: pct };
  if (ratio * 100 >= warnPercent) return { band: 'warn', occupancyPercent: pct };
  return { band: 'normal', occupancyPercent: pct };
}

/** Concise (~55-token) internal context-budget tail note (ADR-0038 §4.3). */
export function renderContextBudgetNote(params: {
  readonly band: Exclude<ContextBudgetBand, 'normal'>;
  readonly occupancyPercent: number;
  readonly tokens: number;
  readonly blockingAt: number;
}): string {
  const { band, occupancyPercent, tokens, blockingAt } = params;
  const guidance =
    band === 'critical'
      ? 'Compaction is imminent; save intermediate results to files, delegate broad work with task, or wrap up cleanly now.'
      : 'Offload large intermediate outputs to files, delegate broad exploration with task, or wrap up cleanly before compaction.';
  return (
    `<context-budget band="${band}" occupancy="${occupancyPercent}%" tokens="${tokens}" blocking-threshold="${blockingAt}">\n` +
    `Context occupancy is ${occupancyPercent}% of the compaction threshold (${tokens} / ${blockingAt} est. tokens). ${guidance}\n` +
    '</context-budget>'
  );
}

function estimateEffectiveTokens(
  messages: readonly Message[],
  estimatedMessageSum: number,
  clearedCount: number,
): number {
  if (clearedCount > 0) return estimatedMessageSum;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!;
    if (msg.role !== 'assistant') continue;
    const reported = calculateContextTokens(msg.usage);
    if (reported > 0) {
      const trailing = messages
        .slice(i + 1)
        .reduce((sum, m) => sum + estimateMessageTokens(m), 0);
      return reported + trailing;
    }
  }
  return estimatedMessageSum;
}

function alreadyHasWorkingState(messages: readonly Message[], compactionEntryId: number): boolean {
  const marker = `<working-state compaction-id="${compactionEntryId}">`;
  for (const msg of messages) {
    if (msg.role !== 'user') continue;
    const text =
      typeof msg.content === 'string'
        ? msg.content
        : msg.content.flatMap(b => (b.type === 'text' ? [b.text] : [])).join('\n');
    if (text.includes(marker)) return true;
  }
  return false;
}

function alreadyHasContextBudget(messages: readonly Message[]): boolean {
  for (const msg of messages) {
    if (msg.role !== 'user') continue;
    const text =
      typeof msg.content === 'string'
        ? msg.content
        : msg.content.flatMap(b => (b.type === 'text' ? [b.text] : [])).join('\n');
    if (text.includes('<context-budget ')) return true;
  }
  return false;
}

/**
 * Pure, deterministic M9 request shaper shared by `GenerationHooks.beforeRequest` and `observability.inspect`:
 * 1. Threshold-gated restorable tool-result clearing (§2)
 * 2. Post-compaction working-state tail reminder (§1), idempotent per compaction entry ID
 * 3. Context-budget tail signal at >=70% / >=85% occupancy (§4.3)
 * Never mutates input messages or system prompt sections.
 */
export function shapeRequestMessages(input: {
  readonly messages: readonly Message[];
  readonly thresholds: ContextThresholds | null;
  readonly workingState?: WorkingStateInput | undefined;
  readonly nowMs: number;
}): ContextShapingResult {
  const { thresholds, workingState, nowMs } = input;
  let currentMessages = input.messages;
  let clearedToolResults = 0;
  let savedTokens = 0;

  if (thresholds) {
    const cleared = clearEligibleToolResults(currentMessages, {
      clearingThresholdTokens: thresholds.clearingThresholdTokens,
      keepRecentTokens: thresholds.keepRecentTokens,
      minToolResultTokens: thresholds.minToolResultTokens,
    });
    currentMessages = cleared.messages;
    clearedToolResults = cleared.clearedCount;
    savedTokens = cleared.savedTokens;
  }

  const estimatedSum = currentMessages.reduce((sum, msg) => sum + estimateMessageTokens(msg), 0);
  const effectiveTokens = estimateEffectiveTokens(currentMessages, estimatedSum, clearedToolResults);

  const tailBlocks: string[] = [];
  let workingStateReminderCount = 0;
  if (workingState) {
    if (alreadyHasWorkingState(currentMessages, workingState.compactionEntryId)) {
      workingStateReminderCount = 1;
    } else {
      const rendered = renderWorkingStateReminder(workingState);
      if (rendered) {
        tailBlocks.push(rendered);
        workingStateReminderCount = 1;
      }
    }
  }

  let budgetBand: ContextBudgetBand = 'normal';
  let occupancyPercent: number | null = null;
  if (thresholds && !alreadyHasContextBudget(currentMessages)) {
    const evaluated = evaluateBudgetBand(
      effectiveTokens,
      thresholds.blockingAt,
      thresholds.budgetWarnPercent,
      thresholds.budgetCriticalPercent,
    );
    budgetBand = evaluated.band;
    occupancyPercent = evaluated.occupancyPercent;
    if (budgetBand !== 'normal') {
      const note = renderContextBudgetNote({
        band: budgetBand,
        occupancyPercent,
        tokens: effectiveTokens,
        blockingAt: thresholds.blockingAt,
      });
      tailBlocks.push(tailBlocks.length > 0 ? note : `${INTERNAL_CONTEXT_LABEL}\n${note}`);
    }
  }

  if (tailBlocks.length > 0) {
    const tailText = tailBlocks.join('\n\n');
    currentMessages = [
      ...currentMessages,
      {
        role: 'user',
        content: [{ type: 'text', text: tailText }],
        timestamp: nowMs,
      },
    ];
  }

  return {
    messages: currentMessages,
    clearedToolResults,
    savedTokens,
    workingStateReminderCount,
    hasWorkingStateReminder: workingStateReminderCount > 0,
    budgetBand,
    occupancyPercent,
    effectiveTokens,
    blockingThreshold: thresholds?.blockingAt ?? null,
    changed: currentMessages !== input.messages,
  };
}
