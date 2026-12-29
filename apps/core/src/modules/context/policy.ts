import type { Message, TextContent } from '@earendil-works/pi-ai';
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
  /** `null` when background compaction is disabled (`backgroundTokens <= 0`). */
  readonly backgroundAt: number | null;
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

type InternalFragmentMeta = {
  readonly compactionEntryId?: number | undefined;
  readonly hasContextBudget?: boolean | undefined;
};

/**
 * Unforgeable provenance registry for Core-generated internal context blocks.
 * Owner-provided text, pasted XML, and summaries never appear in this map and
 * therefore cannot suppress internal injection or falsify observability inspection.
 */
const TRUSTED_INTERNAL_FRAGMENTS = new WeakMap<object, InternalFragmentMeta>();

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
    policy.backgroundTokens > 0 ? Math.max(1, blockingAt - policy.backgroundTokens) : null;
  // When background compaction is active, clear halfway between background start and blocking compaction;
  // when background compaction is disabled (`backgroundTokens <= 0`), clear at the critical band (85% of blockingAt)
  // without inventing an unrelated background threshold.
  const defaultClearing =
    backgroundAt !== null
      ? Math.floor((backgroundAt + blockingAt) / 2)
      : Math.max(1, Math.floor((blockingAt * DEFAULT_BUDGET_CRITICAL_PERCENT) / 100));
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

/**
 * Single boundary-aware occupancy estimator shared by clearing and budget signaling.
 * Trusts provider-reported usage ONLY from assistant messages appended strictly after the active
 * compaction head boundary (matching Pi Durable's `estimateContext` and `models/context.ts`).
 */
export function estimateContextOccupancy(
  messages: readonly Message[],
  options?: {
    /** Message index (inclusive) before which assistant usage is pre-compaction and must be ignored. */
    readonly minUsageMessageIndex?: number | undefined;
    /** Number of leading assistant messages contributed at or before the compaction head (must be ignored). */
    readonly preCompactionAssistantCount?: number | undefined;
    /**
     * Explicit message index of the newest post-compaction assistant message whose reported usage is
     * trusted (`null` means compaction occurred with no subsequent assistant usage yet).
     */
    readonly trustedUsageMessageIndex?: number | null | undefined;
  },
): number {
  const tokenCounts = messages.map(estimateMessageTokens);
  const estimatedMessageSum = tokenCounts.reduce((sum, n) => sum + n, 0);
  if (options?.trustedUsageMessageIndex === null) {
    return estimatedMessageSum;
  }

  let newestEligibleIdx = -1;
  let newestEligibleReported = 0;

  if (typeof options?.trustedUsageMessageIndex === 'number') {
    const idx = options.trustedUsageMessageIndex;
    const msg = messages[idx];
    if (msg?.role === 'assistant' && msg.stopReason !== 'aborted' && msg.stopReason !== 'error') {
      const reported = calculateContextTokens(msg.usage);
      if (reported > 0) {
        newestEligibleIdx = idx;
        newestEligibleReported = reported;
      }
    }
  } else {
    const minIndex = Math.max(0, options?.minUsageMessageIndex ?? 0);
    const skipAssistants = Math.max(0, options?.preCompactionAssistantCount ?? 0);

    // Determine the message indices of assistant messages strictly after the compaction boundary.
    let assistantSeen = 0;
    let latestPrefixTimestamp = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i]!;
      const ts = typeof msg.timestamp === 'number' ? msg.timestamp : Number.NEGATIVE_INFINITY;
      if (msg.role === 'assistant') {
        const isPostCompaction = assistantSeen >= skipAssistants && i >= minIndex;
        const usageAppliesToPrefix = ts >= latestPrefixTimestamp;
        assistantSeen++;
        if (
          isPostCompaction &&
          usageAppliesToPrefix &&
          msg.stopReason !== 'aborted' &&
          msg.stopReason !== 'error'
        ) {
          const reported = calculateContextTokens(msg.usage);
          if (reported > 0) {
            newestEligibleIdx = i;
            newestEligibleReported = reported;
          }
        }
      }
      if (ts > latestPrefixTimestamp) latestPrefixTimestamp = ts;
    }
  }

  if (newestEligibleIdx >= 0) {
    let trailing = 0;
    for (let i = newestEligibleIdx + 1; i < tokenCounts.length; i++) {
      trailing += tokenCounts[i]!;
    }
    return newestEligibleReported + trailing;
  }

  return estimatedMessageSum;
}

function hasTrustedWorkingState(messages: readonly Message[], compactionEntryId: number): boolean {
  for (const msg of messages) {
    if (msg.role !== 'user' || typeof msg.content === 'string') continue;
    for (const block of msg.content) {
      if (TRUSTED_INTERNAL_FRAGMENTS.get(block)?.compactionEntryId === compactionEntryId) {
        return true;
      }
    }
  }
  return false;
}

function hasTrustedContextBudget(messages: readonly Message[]): boolean {
  for (const msg of messages) {
    if (msg.role !== 'user' || typeof msg.content === 'string') continue;
    for (const block of msg.content) {
      if (TRUSTED_INTERNAL_FRAGMENTS.get(block)?.hasContextBudget) {
        return true;
      }
    }
  }
  return false;
}

function userContentParts(
  content: Extract<Message, { role: 'user' }>['content'],
): Extract<Extract<Message, { role: 'user' }>['content'], readonly unknown[]> {
  if (typeof content === 'string') {
    return content.length > 0 ? [{ type: 'text' as const, text: content }] : [];
  }
  return content;
}

/**
 * When a request begins with a `pi.compaction` summary (`role: 'user'` immediately after any leading
 * `system` messages) and Pi Durable's `firstKept` entry is also `role: 'user'`, merges just that
 * compaction head with its immediately following `role: 'user'` message into separate content parts
 * so strict alternating-role providers never see `user -> user` after compaction.
 * Does NOT merge unrelated historical user turns (e.g. failed/cancelled turns followed by new prompts).
 */
function coalesceCompactionHeadUser(messages: readonly Message[]): readonly Message[] {
  let headIdx = 0;
  while (headIdx < messages.length && messages[headIdx]!.role === 'system') {
    headIdx++;
  }
  if (
    headIdx + 1 < messages.length &&
    messages[headIdx]!.role === 'user' &&
    messages[headIdx + 1]!.role === 'user'
  ) {
    const headMsg = messages[headIdx]!;
    const nextMsg = messages[headIdx + 1]!;
    if (headMsg.role === 'user' && nextMsg.role === 'user') {
      const merged: Message = {
        ...nextMsg,
        content: [...userContentParts(headMsg.content), ...userContentParts(nextMsg.content)],
      };
      return [...messages.slice(0, headIdx), merged, ...messages.slice(headIdx + 2)];
    }
  }
  return messages;
}

function attachInternalTailFragment(
  messages: readonly Message[],
  fragment: TextContent,
  nowMs: number,
): readonly Message[] {
  const last = messages.at(-1);
  if (last?.role === 'user') {
    return [
      ...messages.slice(0, -1),
      {
        ...last,
        content: [...userContentParts(last.content), fragment],
      },
    ];
  }
  return [
    ...messages,
    {
      role: 'user',
      content: [fragment],
      timestamp: nowMs,
    },
  ];
}

/**
 * Pure, deterministic M9 request shaper shared by `GenerationHooks.beforeRequest` and `observability.inspect`:
 * 1. Threshold-gated restorable tool-result clearing (§2) using boundary-aware occupancy
 * 2. Post-compaction working-state tail reminder (§1), idempotent per compaction entry ID
 * 3. Context-budget tail signal at >=70% / >=85% occupancy (§4.3)
 *
 * Provider-compatible tail composition: attaches internal context as a separate text content part on the
 * trailing `role: 'user'` message when one exists (preventing adjacent `user -> user` sequences while
 * preserving canonical owner content without mutating input objects), and appends a standalone internal
 * user message only when the trailing message is not `role: 'user'`.
 */
export function shapeRequestMessages(input: {
  readonly messages: readonly Message[];
  readonly thresholds: ContextThresholds | null;
  readonly workingState?: WorkingStateInput | undefined;
  readonly nowMs: number;
  /** Message index (inclusive) before which assistant usage is pre-compaction and must be ignored. */
  readonly minUsageMessageIndex?: number | undefined;
  /** Count of assistant messages contributed at or before the active compaction head. */
  readonly preCompactionAssistantCount?: number | undefined;
  /** Explicit index of newest trusted post-compaction assistant message (`null` = none). */
  readonly trustedUsageMessageIndex?: number | null | undefined;
  /** True when the active context starts with a `pi.compaction` entry. */
  readonly hasCompactionHead?: boolean | undefined;
  /** Canonical spill directories allowed for this conversation (validates `details.spillPath`). */
  readonly allowedSpillDirs?: readonly string[] | undefined;
  /** Trusted Pi Durable `bash` spill paths per `toolCallId`, in chronological occurrence order. */
  readonly trustedBashSpillPaths?: ReadonlyMap<string, readonly (string | undefined)[]> | undefined;
}): ContextShapingResult {
  const { thresholds, workingState, nowMs } = input;
  let currentMessages = input.messages;
  let clearedToolResults = 0;
  let savedTokens = 0;

  const occupancyBefore = estimateContextOccupancy(currentMessages, {
    minUsageMessageIndex: input.minUsageMessageIndex,
    preCompactionAssistantCount: input.preCompactionAssistantCount,
    trustedUsageMessageIndex: input.trustedUsageMessageIndex,
  });

  if (thresholds) {
    const cleared = clearEligibleToolResults(currentMessages, {
      clearingThresholdTokens: thresholds.clearingThresholdTokens,
      keepRecentTokens: thresholds.keepRecentTokens,
      minToolResultTokens: thresholds.minToolResultTokens,
      currentOccupancyTokens: occupancyBefore,
      allowedSpillDirs: input.allowedSpillDirs,
      trustedBashSpillPaths: input.trustedBashSpillPaths,
    });
    currentMessages = cleared.messages;
    clearedToolResults = cleared.clearedCount;
    savedTokens = cleared.savedTokens;
  }

  // Apply estimated clearing savings consistently against the same boundary-aware occupancy baseline.
  const effectiveTokens = Math.max(0, occupancyBefore - savedTokens);

  const tailBlocks: string[] = [];
  let workingStateReminderCount = 0;
  let attachedCompactionId: number | undefined;
  if (workingState) {
    if (hasTrustedWorkingState(currentMessages, workingState.compactionEntryId)) {
      workingStateReminderCount = 1;
    } else {
      const rendered = renderWorkingStateReminder(workingState);
      if (rendered) {
        tailBlocks.push(rendered);
        workingStateReminderCount = 1;
        attachedCompactionId = workingState.compactionEntryId;
      }
    }
  }

  let budgetBand: ContextBudgetBand = 'normal';
  let occupancyPercent: number | null = null;
  let attachedBudgetNote = false;
  if (thresholds) {
    // Always evaluate actual occupancy band independently of whether a note is inserted.
    const evaluated = evaluateBudgetBand(
      effectiveTokens,
      thresholds.blockingAt,
      thresholds.budgetWarnPercent,
      thresholds.budgetCriticalPercent,
    );
    budgetBand = evaluated.band;
    occupancyPercent = evaluated.occupancyPercent;
    if (budgetBand !== 'normal' && !hasTrustedContextBudget(currentMessages)) {
      const note = renderContextBudgetNote({
        band: budgetBand,
        occupancyPercent,
        tokens: effectiveTokens,
        blockingAt: thresholds.blockingAt,
      });
      tailBlocks.push(tailBlocks.length > 0 ? note : `${INTERNAL_CONTEXT_LABEL}\n${note}`);
      attachedBudgetNote = true;
    }
  }

  if (tailBlocks.length > 0) {
    const fragment: TextContent = { type: 'text', text: tailBlocks.join('\n\n') };
    TRUSTED_INTERNAL_FRAGMENTS.set(fragment, {
      ...(attachedCompactionId !== undefined ? { compactionEntryId: attachedCompactionId } : {}),
      ...(attachedBudgetNote ? { hasContextBudget: true } : {}),
    });
    currentMessages = attachInternalTailFragment(currentMessages, fragment, nowMs);
  }

  if (input.hasCompactionHead || workingState !== undefined) {
    currentMessages = coalesceCompactionHeadUser(currentMessages);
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
