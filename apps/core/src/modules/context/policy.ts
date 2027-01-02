import type { Message, TextContent } from '@earendil-works/pi-ai';
import { calculateContextTokens } from '@earendil-works/pi-ai/utils/estimate';
import type { CompactionPolicy, CompactionSettings } from '@earendil-works/pi-durable';
import {
  getTrustedInternalFragmentMeta,
  markTrustedInternalFragment,
  markTrustedInternalTailMessage,
} from '../../runtime/internal-context.js';
import {
  clearEligibleToolResults,
  DEFAULT_MIN_CLEAR_TOOL_RESULT_TOKENS,
  estimateMessageTokens,
  measureClearedSavingsForKeys,
} from './clearing.js';
import { renderWorkingStateReminder, type WorkingStateInput } from './working-state.js';

const DEFAULT_FALLBACK_CLEARING_PERCENT = 85;

export type ContextPolicyOverride = {
  readonly clearingThresholdTokens?: number | undefined;
  readonly keepRecentTokens?: number | undefined;
  readonly minToolResultTokens?: number | undefined;
};

export type ContextThresholds = {
  readonly contextWindow: number;
  readonly blockingAt: number;
  /** `null` when background compaction is disabled (`backgroundTokens <= 0`). */
  readonly backgroundAt: number | null;
  readonly clearingThresholdTokens: number;
  readonly keepRecentTokens: number;
  readonly minToolResultTokens: number;
};

export type ClearingProjectionHint = {
  /** Monotonically pinned cleared tool-result keys within the current compaction boundary. */
  readonly pinnedClearedKeys?: ReadonlySet<string> | readonly string[] | undefined;
  /**
   * Map from 0-based post-compaction assistant index to the exact cleared tool-result keys that
   * were active in the request that produced that assistant message's reported provider usage.
   */
  readonly clearedKeysByAssistantIndex?: ReadonlyMap<number, readonly string[]> | undefined;
  /** Shorthand for pure unit callers: cleared keys already reflected in the newest trusted usage. */
  readonly reportedUsageClearedKeys?: ReadonlySet<string> | readonly string[] | undefined;
};

export type ContextShapingResult = {
  readonly messages: readonly Message[];
  readonly clearedToolResults: number;
  readonly clearedKeys: readonly string[];
  readonly nextAssistantIndex: number;
  readonly usageAssistantIndex: number | null;
  readonly savedTokens: number;
  readonly workingStateReminderCount: number;
  readonly hasWorkingStateReminder: boolean;
  readonly workingStateText: string | null;
  readonly occupancyPercent: number | null;
  readonly effectiveTokens: number;
  readonly blockingThreshold: number | null;
  readonly changed: boolean;
};

export type PinnedWorkingState = {
  readonly compactionEntryId: number;
  readonly text: string | null;
};

function defaultPolicyForWindow(contextWindow: number): CompactionPolicy {
  const reserveTokens = Math.max(1_024, Math.min(Math.floor(contextWindow / 2), Math.floor(contextWindow / 8)));
  const blockingAt = Math.max(1, contextWindow - reserveTokens);
  const keepRecentTokens = Math.max(2_048, Math.min(65_536, Math.floor(contextWindow / 4)));
  const backgroundTokens = Math.max(1_024, Math.min(Math.floor(blockingAt / 4), Math.floor(contextWindow / 8)));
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
  // when background compaction is disabled (`backgroundTokens <= 0`), clear at 85% of blockingAt
  // without inventing an unrelated background threshold.
  const defaultClearing =
    backgroundAt !== null
      ? Math.floor((backgroundAt + blockingAt) / 2)
      : Math.max(1, Math.floor((blockingAt * DEFAULT_FALLBACK_CLEARING_PERCENT) / 100));
  return {
    contextWindow,
    blockingAt,
    backgroundAt,
    clearingThresholdTokens: override?.clearingThresholdTokens ?? defaultClearing,
    keepRecentTokens: override?.keepRecentTokens ?? policy.keepRecentTokens,
    minToolResultTokens: override?.minToolResultTokens ?? DEFAULT_MIN_CLEAR_TOOL_RESULT_TOKENS,
  };
}

export type OccupancyEstimateDetails = {
  readonly tokens: number;
  readonly newestEligibleIdx: number;
  readonly newestEligiblePostAssistantIdx: number | null;
  readonly postCompactionAssistantCount: number;
};

/**
 * Detailed boundary-aware occupancy estimator returning both raw occupancy (before prior-clearing
 * reconstruction) and the exact assistant index whose provider usage was trusted.
 */
export function estimateContextOccupancyDetailed(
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
): OccupancyEstimateDetails {
  const tokenCounts = messages.map(estimateMessageTokens);
  const estimatedMessageSum = tokenCounts.reduce((sum, n) => sum + n, 0);
  const minIndex = Math.max(0, options?.minUsageMessageIndex ?? 0);
  const skipAssistants = Math.max(0, options?.preCompactionAssistantCount ?? 0);

  let totalPostCompactionAssistants = 0;
  let assistantSeenForCount = 0;
  const postIndexByMessageIndex = new Map<number, number>();
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]!.role !== 'assistant') continue;
    if (assistantSeenForCount >= skipAssistants && i >= minIndex) {
      postIndexByMessageIndex.set(i, totalPostCompactionAssistants);
      totalPostCompactionAssistants++;
    }
    assistantSeenForCount++;
  }

  if (options?.trustedUsageMessageIndex === null) {
    return {
      tokens: estimatedMessageSum,
      newestEligibleIdx: -1,
      newestEligiblePostAssistantIdx: null,
      postCompactionAssistantCount: totalPostCompactionAssistants,
    };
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
    return {
      tokens: newestEligibleReported + trailing,
      newestEligibleIdx,
      newestEligiblePostAssistantIdx: postIndexByMessageIndex.get(newestEligibleIdx) ?? null,
      postCompactionAssistantCount: totalPostCompactionAssistants,
    };
  }

  return {
    tokens: estimatedMessageSum,
    newestEligibleIdx: -1,
    newestEligiblePostAssistantIdx: null,
    postCompactionAssistantCount: totalPostCompactionAssistants,
  };
}

/**
 * Single boundary-aware occupancy estimator shared by clearing and human-facing inspection.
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
  return estimateContextOccupancyDetailed(messages, options).tokens;
}

function hasTrustedWorkingState(messages: readonly Message[], compactionEntryId: number): boolean {
  for (const msg of messages) {
    if (msg.role !== 'user' && msg.role !== 'toolResult') continue;
    if (typeof msg.content === 'string') continue;
    for (const block of msg.content) {
      if (getTrustedInternalFragmentMeta(block)?.compactionEntryId === compactionEntryId) {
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

function attachInternalCompactionHeadFragment(
  messages: readonly Message[],
  fragment: TextContent,
): readonly Message[] | null {
  let headIdx = 0;
  while (headIdx < messages.length && messages[headIdx]!.role === 'system') {
    headIdx++;
  }
  const head = messages[headIdx];
  if (!head || head.role !== 'user') return null;
  return [
    ...messages.slice(0, headIdx),
    {
      ...head,
      content: [...userContentParts(head.content), fragment],
    },
    ...messages.slice(headIdx + 1),
  ];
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
  // Keep the fragment with the result. Provider adapters also coalesce
  // user turns generated by conversion of tool images and subsequent steers.
  if (last?.role === 'toolResult') {
    return [
      ...messages.slice(0, -1),
      {
        ...last,
        content: [...last.content, fragment],
      },
    ];
  }
  const standalone: Message = {
    role: 'user',
    content: [fragment],
    timestamp: nowMs,
  };
  markTrustedInternalTailMessage(standalone);
  return [...messages, standalone];
}

/**
 * Pure, deterministic M9 request shaper shared by `GenerationHooks.beforeRequest` and `observability.inspect`:
 * 1. Threshold-gated, monotonic restorable tool-result clearing (§2) using boundary-aware unshaped occupancy
 * 2. Post-compaction working-state tail reminder (§1), idempotent per compaction entry ID
 *
 * Occupancy is never reported to the model; automatic compaction handles long-running context.
 *
 * Provider-compatible tail composition: attaches internal context as a separate text content part on the
 * trailing `user` or `toolResult` message (preventing adjacent `user -> user` sequences across Google,
 * OpenAI Completions image tool results, and Anthropic without mutating input objects), and appends a
 * standalone internal `user` message only when neither trails (e.g. trailing `assistant`).
 */
export function shapeRequestMessages(input: {
  readonly messages: readonly Message[];
  readonly thresholds: ContextThresholds | null;
  readonly workingState?: WorkingStateInput | undefined;
  /** Pinned working-state text captured once per compaction boundary for append-only prompt cache stability. */
  readonly pinnedWorkingState?: PinnedWorkingState | undefined;
  readonly nowMs: number;
  /** Message index (inclusive) before which assistant usage is pre-compaction and must be ignored. */
  readonly minUsageMessageIndex?: number | undefined;
  /** Count of assistant messages contributed at or before the active compaction head. */
  readonly preCompactionAssistantCount?: number | undefined;
  /** Explicit index of newest trusted post-compaction assistant message (`null` = none). */
  readonly trustedUsageMessageIndex?: number | null | undefined;
  /** Prior clearing projection state within the active compaction boundary (prevents oscillation & double-counting). */
  readonly clearingState?: ClearingProjectionHint | undefined;
  /** True when the active context starts with a `pi.compaction` entry. */
  readonly hasCompactionHead?: boolean | undefined;
  /** Canonical spill directories allowed for this conversation (validates `details.spillPath`). */
  readonly allowedSpillDirs?: readonly string[] | undefined;
  /** Trusted Pi Durable `bash` spill paths per `toolCallId`, in chronological occurrence order. */
  readonly trustedBashSpillPaths?: ReadonlyMap<string, readonly (string | undefined)[]> | undefined;
}): ContextShapingResult {
  const { thresholds, workingState, pinnedWorkingState, nowMs } = input;
  let currentMessages = input.messages;
  let clearedToolResults = 0;
  let clearedKeys: readonly string[] = [];
  let savedTokens = 0;

  const occupancyDetails = estimateContextOccupancyDetailed(currentMessages, {
    minUsageMessageIndex: input.minUsageMessageIndex,
    preCompactionAssistantCount: input.preCompactionAssistantCount,
    trustedUsageMessageIndex: input.trustedUsageMessageIndex,
  });

  // Reconstruct the unshaped baseline before deciding clearing eligibility: when provider-reported
  // usage came from a prior request that already cleared some tool results, add those prior savings
  // back so we neither restore cleared results prematurely nor subtract the same savings twice.
  let priorReportedSavedTokens = 0;
  if (occupancyDetails.newestEligibleIdx >= 0 && input.clearingState) {
    const keysForReported =
      input.clearingState.reportedUsageClearedKeys ??
      (occupancyDetails.newestEligiblePostAssistantIdx !== null
        ? input.clearingState.clearedKeysByAssistantIndex?.get(
            occupancyDetails.newestEligiblePostAssistantIdx,
          )
        : undefined);
    if (keysForReported) {
      priorReportedSavedTokens = measureClearedSavingsForKeys(currentMessages, keysForReported, {
        beforeMessageIndex: occupancyDetails.newestEligibleIdx,
        minToolResultTokens: thresholds?.minToolResultTokens,
        allowedSpillDirs: input.allowedSpillDirs,
        trustedBashSpillPaths: input.trustedBashSpillPaths,
      });
    }
  }
  const unshapedOccupancy = occupancyDetails.tokens + priorReportedSavedTokens;

  if (thresholds) {
    const cleared = clearEligibleToolResults(currentMessages, {
      clearingThresholdTokens: thresholds.clearingThresholdTokens,
      keepRecentTokens: thresholds.keepRecentTokens,
      minToolResultTokens: thresholds.minToolResultTokens,
      currentOccupancyTokens: unshapedOccupancy,
      pinnedClearedKeys: input.clearingState?.pinnedClearedKeys,
      allowedSpillDirs: input.allowedSpillDirs,
      trustedBashSpillPaths: input.trustedBashSpillPaths,
    });
    currentMessages = cleared.messages;
    clearedToolResults = cleared.clearedCount;
    clearedKeys = cleared.clearedKeys;
    savedTokens = cleared.savedTokens;
  }

  // Compute effective occupancy strictly relative to the reconstructed unshaped baseline
  // (= reportedUsage + trailing - (savedTokens - priorReportedSavedTokens)).
  const effectiveTokens = Math.max(0, unshapedOccupancy - savedTokens);

  const tailBlocks: string[] = [];
  let workingStateReminderCount = 0;
  let workingStateText: string | null = null;
  let attachedCompactionId: number | undefined;
  if (pinnedWorkingState) {
    workingStateText = pinnedWorkingState.text;
    if (pinnedWorkingState.text) {
      if (hasTrustedWorkingState(currentMessages, pinnedWorkingState.compactionEntryId)) {
        workingStateReminderCount = 1;
      } else {
        tailBlocks.push(pinnedWorkingState.text);
        workingStateReminderCount = 1;
        attachedCompactionId = pinnedWorkingState.compactionEntryId;
      }
    }
  } else if (workingState) {
    if (hasTrustedWorkingState(currentMessages, workingState.compactionEntryId)) {
      workingStateReminderCount = 1;
    } else {
      const rendered = renderWorkingStateReminder(workingState);
      if (rendered) {
        workingStateText = rendered;
        tailBlocks.push(rendered);
        workingStateReminderCount = 1;
        attachedCompactionId = workingState.compactionEntryId;
      }
    }
  }

  const occupancyPercent = thresholds
    ? Math.round((thresholds.blockingAt > 0 ? effectiveTokens / thresholds.blockingAt : 0) * 100)
    : null;

  if (input.hasCompactionHead || workingState !== undefined || pinnedWorkingState !== undefined) {
    currentMessages = coalesceCompactionHeadUser(currentMessages);
  }

  if (tailBlocks.length > 0) {
    const fragment: TextContent = { type: 'text', text: tailBlocks.join('\n\n') };
    markTrustedInternalFragment(fragment, {
      ...(attachedCompactionId !== undefined ? { compactionEntryId: attachedCompactionId } : {}),
    });
    // When a compaction head is present, anchor the pinned working-state fragment to the coalesced
    // compaction head user message instead of moving it onto each request's trailing message. This
    // keeps the post-compaction message prefix append-only and byte-identical across turns and tool
    // rounds, preserving Anthropic's moving messages[last] cache breakpoint and OpenAI/Google caches.
    const anchored = input.hasCompactionHead
      ? attachInternalCompactionHeadFragment(currentMessages, fragment)
      : null;
    currentMessages = anchored ?? attachInternalTailFragment(currentMessages, fragment, nowMs);
  }

  return {
    messages: currentMessages,
    clearedToolResults,
    clearedKeys,
    nextAssistantIndex: occupancyDetails.postCompactionAssistantCount,
    usageAssistantIndex: occupancyDetails.newestEligiblePostAssistantIdx,
    savedTokens,
    workingStateReminderCount,
    hasWorkingStateReminder: workingStateReminderCount > 0,
    workingStateText,
    occupancyPercent,
    effectiveTokens,
    blockingThreshold: thresholds?.blockingAt ?? null,
    changed: currentMessages !== input.messages,
  };
}
