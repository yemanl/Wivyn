import type { Message, ToolCall, ToolResultMessage } from '@earendil-works/pi-ai';
import { estimateOccupancyTextTokens } from '../../runtime/tokens.js';
import { extractTrustedToolSpillPath, sliceUnicodePrefix } from '../../runtime/tool-output.js';

export const DEFAULT_MIN_CLEAR_TOOL_RESULT_TOKENS = 2_000;
const IMAGE_ESTIMATED_TOKENS = 1_200;

/** Unforgeable object-identity registry for Core-generated clearing stubs (never bypassed by untrusted output text). */
const TRUSTED_CLEARED_STUBS = new WeakSet<object>();

export const CLEARABLE_TOOL_NAMES = new Set<string>([
  'read',
  'bash',
  'grep',
  'find',
  'web_fetch',
  'connector_call',
  'web_search',
  'session_search',
  'codemode',
]);

export function toolResultOccurrenceKey(
  toolName: string,
  toolCallId: string,
  occurrenceIndex: number,
): string {
  return `${toolName}\0${toolCallId}\0${occurrenceIndex}`;
}

export type ClearToolResultsOptions = {
  /** Threshold in estimated active context tokens above which eligible old tool results are cleared. */
  readonly clearingThresholdTokens: number;
  /** Token size of the recent message suffix protected from clearing. */
  readonly keepRecentTokens: number;
  /** Minimum estimated text tokens a single toolResult must exceed to be eligible (default 2,000). */
  readonly minToolResultTokens?: number | undefined;
  /**
   * Optional boundary-aware UNSHAPED occupancy token count computed by the caller (incorporating
   * post-compaction provider usage plus any prior clearing savings already excluded from that usage)
   * so clearing and occupancy inspection share one consistent estimator without double-counting.
   */
  readonly currentOccupancyTokens?: number | undefined;
  /**
   * Tool-result occurrence keys (`toolResultOccurrenceKey`) already cleared earlier in this
   * compaction boundary. These are preserved monotonically on subsequent requests so cleared
   * results never reappear and invalidate provider prefix caches.
   */
  readonly pinnedClearedKeys?: ReadonlySet<string> | readonly string[] | undefined;
  /** Canonical spill directories allowed for this conversation (validates `details.spillPath`). */
  readonly allowedSpillDirs?: readonly string[] | undefined;
  /** Trusted Pi Durable `bash` spill paths per `toolCallId`, in chronological occurrence order. */
  readonly trustedBashSpillPaths?: ReadonlyMap<string, readonly (string | undefined)[]> | undefined;
};

export type ClearToolResultsOutcome = {
  readonly messages: readonly Message[];
  readonly clearedCount: number;
  readonly clearedKeys: readonly string[];
  readonly savedTokens: number;
  readonly totalTokensBefore: number;
  readonly totalTokensAfter: number;
};

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

export function extractToolResultText(content: ToolResultMessage['content']): string {
  return content
    .flatMap(block => (block.type === 'text' ? [block.text] : []))
    .join('\n');
}

/**
 * Estimates message tokens using the Pi-aligned occupancy estimator (~3.5 chars/token for ASCII,
 * ~1.5 chars/token for CJK, 1,200 tokens per image) shared across clearing and occupancy inspection.
 */
export function estimateMessageTokens(message: Message): number {
  if (message.role === 'system') {
    let tokens =
      typeof message.content === 'string'
        ? estimateOccupancyTextTokens(message.content)
        : message.content.reduce(
            (sum, block) => sum + (block.type === 'text' ? estimateOccupancyTextTokens(block.text) : 0),
            0,
          );
    for (const [key, value] of Object.entries(message.sections ?? {})) {
      if (typeof value === 'string') {
        tokens += estimateOccupancyTextTokens(key) + estimateOccupancyTextTokens(value);
      }
    }
    if (message.toolsAdded?.length) {
      tokens += estimateOccupancyTextTokens(safeJson(message.toolsAdded));
    }
    return tokens;
  }
  if (message.role === 'user') {
    if (typeof message.content === 'string') return estimateOccupancyTextTokens(message.content);
    let tokens = 0;
    for (const block of message.content) {
      if (block.type === 'text') tokens += estimateOccupancyTextTokens(block.text);
      else if (block.type === 'image') tokens += IMAGE_ESTIMATED_TOKENS;
    }
    return tokens;
  }
  if (message.role === 'toolResult') {
    let tokens = 0;
    for (const block of message.content) {
      if (block.type === 'text') tokens += estimateOccupancyTextTokens(block.text);
      else if (block.type === 'image') tokens += IMAGE_ESTIMATED_TOKENS;
    }
    return tokens;
  }
  let tokens = 0;
  for (const block of message.content) {
    if (block.type === 'text') tokens += estimateOccupancyTextTokens(block.text);
    else if (block.type === 'thinking') tokens += estimateOccupancyTextTokens(block.thinking);
    else if (block.type === 'toolCall') {
      tokens +=
        estimateOccupancyTextTokens(block.name) +
        estimateOccupancyTextTokens(safeJson(block.arguments ?? {}));
    }
  }
  return tokens;
}

function compactSubject(raw: string, maxLen = 100): string {
  const single = raw.replace(/\s+/g, ' ').trim();
  if (single.length <= maxLen) return single;
  return `${sliceUnicodePrefix(single, Math.max(0, maxLen - 3)).trimEnd()}...`;
}

function stringArg(args: Record<string, unknown> | undefined, ...keys: string[]): string | undefined {
  if (!args) return undefined;
  for (const key of keys) {
    const val = args[key];
    if (typeof val === 'string' && val.trim().length > 0) return val.trim();
  }
  return undefined;
}

function describeToolSubject(toolName: string, call: ToolCall | undefined, toolCallId: string): string {
  const args = call?.arguments;
  switch (toolName) {
    case 'read':
      return compactSubject(stringArg(args, 'path', 'file_path', 'filePath') ?? toolCallId);
    case 'bash': {
      const cmd = stringArg(args, 'command');
      return compactSubject(cmd ? cmd.split('\n')[0]! : toolCallId, 80);
    }
    case 'grep': {
      const pattern = stringArg(args, 'pattern', 'query') ?? '';
      const path = stringArg(args, 'path');
      const combined = path ? `${pattern} in ${path}` : pattern;
      return compactSubject(combined || toolCallId);
    }
    case 'find': {
      const pattern = stringArg(args, 'pattern', 'glob', 'query') ?? '';
      const path = stringArg(args, 'path');
      const combined = path ? `${pattern} in ${path}` : pattern;
      return compactSubject(combined || toolCallId);
    }
    case 'web_fetch':
      return compactSubject(stringArg(args, 'url') ?? toolCallId, 120);
    case 'connector_call': {
      const connector = stringArg(args, 'connector') ?? '';
      const tool = stringArg(args, 'tool') ?? '';
      const combined = connector && tool ? `${connector}.${tool}` : connector || tool;
      return compactSubject(combined || toolCallId);
    }
    case 'web_search':
    case 'session_search':
      return compactSubject(stringArg(args, 'query') ?? toolCallId);
    case 'codemode':
      // M2: Use a neutral call identifier rather than echoing raw unredacted script source lines.
      return compactSubject(toolCallId);
    default:
      return compactSubject(toolCallId);
  }
}

function resolveRestorablePointer(
  message: ToolResultMessage,
  call: ToolCall | undefined,
  options: {
    readonly allowedSpillDirs?: readonly string[] | undefined;
    readonly trustedBashSpillPath?: string | undefined;
  },
): string | null {
  if (message.toolName === 'read') {
    const path = stringArg(call?.arguments, 'path', 'file_path', 'filePath');
    if (path) return path;
  }
  const trustedSpill = extractTrustedToolSpillPath(message, options);
  if (trustedSpill) return trustedSpill;
  // M2: Never suggest re-running a potentially mutating `codemode` script when no spill file exists.
  if (message.toolName === 'codemode') return null;
  return `re-run ${message.toolName}`;
}

export function formatClearedToolStub(
  toolName: string,
  subject: string,
  originalChars: number,
  pointer: string | null,
): string {
  if (pointer === null) {
    return `[cleared: ${toolName} ${subject} (${originalChars} chars); script output cleared]`;
  }
  return `[cleared: ${toolName} ${subject} (${originalChars} chars); full output at ${pointer}]`;
}

type EvaluatedToolResult = {
  readonly messageIndex: number;
  readonly message: ToolResultMessage;
  readonly occurrenceKey: string;
  readonly eligibleByPolicy: boolean;
  readonly stub: string;
  readonly savedTokens: number;
  readonly firstText: Extract<ToolResultMessage['content'][number], { type: 'text' }>;
};

function scanToolResultsForClearing(
  messages: readonly Message[],
  options: {
    readonly minToolResultTokens?: number | undefined;
    readonly allowedSpillDirs?: readonly string[] | undefined;
    readonly trustedBashSpillPaths?: ReadonlyMap<string, readonly (string | undefined)[]> | undefined;
  },
): EvaluatedToolResult[] {
  const outstandingCalls = new Map<string, ToolCall[]>();
  const occurrenceCounters = new Map<string, number>();
  const bashCursor = new Map<string, number>();
  const minTokens = options.minToolResultTokens ?? DEFAULT_MIN_CLEAR_TOOL_RESULT_TOKENS;
  const results: EvaluatedToolResult[] = [];

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!;
    if (msg.role === 'assistant') {
      for (const block of msg.content) {
        if (block.type !== 'toolCall') continue;
        const key = `${block.name}\0${block.id}`;
        const stack = outstandingCalls.get(key) ?? [];
        stack.push(block);
        outstandingCalls.set(key, stack);
      }
      continue;
    }
    if (msg.role !== 'toolResult') continue;

    // Match nearest preceding outstanding call with identical tool name and call ID,
    // and advance occurrence/bash cursors unconditionally so reused IDs stay aligned.
    const callKey = `${msg.toolName}\0${msg.toolCallId}`;
    const call = outstandingCalls.get(callKey)?.pop();
    const occIdx = occurrenceCounters.get(callKey) ?? 0;
    occurrenceCounters.set(callKey, occIdx + 1);
    const occurrenceKey = toolResultOccurrenceKey(msg.toolName, msg.toolCallId, occIdx);

    let trustedBashSpillPath: string | undefined;
    if (msg.toolName === 'bash') {
      const idx = bashCursor.get(msg.toolCallId) ?? 0;
      bashCursor.set(msg.toolCallId, idx + 1);
      trustedBashSpillPath = options.trustedBashSpillPaths?.get(msg.toolCallId)?.[idx];
    }

    if (msg.isError) continue;
    if (!CLEARABLE_TOOL_NAMES.has(msg.toolName)) continue;

    const textBlocks: Array<Extract<ToolResultMessage['content'][number], { type: 'text' }>> = [];
    for (const block of msg.content) {
      if (block.type === 'text') textBlocks.push(block);
    }

    // Never clear image-only results into text-only stubs, and never skip arbitrary tool output
    // based on untrusted text prefixes — recognize generated stubs only via WeakSet identity.
    if (textBlocks.length === 0) continue;
    if (textBlocks.length === 1 && TRUSTED_CLEARED_STUBS.has(textBlocks[0]!)) continue;

    const rawText = textBlocks.map(block => block.text).join('\n');
    if (rawText.length === 0) continue;

    const textTokens = textBlocks.reduce((sum, block) => sum + estimateOccupancyTextTokens(block.text), 0);
    const subject = describeToolSubject(msg.toolName, call, msg.toolCallId);
    const pointer = resolveRestorablePointer(msg, call, {
      allowedSpillDirs: options.allowedSpillDirs,
      trustedBashSpillPath,
    });
    if (pointer === null) continue;
    const stub = formatClearedToolStub(msg.toolName, subject, rawText.length, pointer);
    const stubTokens = estimateOccupancyTextTokens(stub);
    if (stubTokens >= textTokens) continue;

    results.push({
      messageIndex: i,
      message: msg,
      occurrenceKey,
      eligibleByPolicy: textTokens > minTokens,
      stub,
      savedTokens: textTokens - stubTokens,
      firstText: textBlocks[0]!,
    });
  }

  return results;
}

/**
 * Computes the exact estimated token savings for a known set of cleared tool-result keys appearing
 * strictly before `beforeMessageIndex` (defaults to `messages.length`). Used to reconstruct the
 * unshaped occupancy baseline from provider-reported usage that already excluded those results.
 */
export function measureClearedSavingsForKeys(
  messages: readonly Message[],
  targetKeys: ReadonlySet<string> | readonly string[],
  options?: {
    readonly beforeMessageIndex?: number | undefined;
    readonly minToolResultTokens?: number | undefined;
    readonly allowedSpillDirs?: readonly string[] | undefined;
    readonly trustedBashSpillPaths?: ReadonlyMap<string, readonly (string | undefined)[]> | undefined;
  },
): number {
  const keySet = targetKeys instanceof Set ? targetKeys : new Set(targetKeys);
  if (keySet.size === 0 || messages.length === 0) return 0;
  const limit = options?.beforeMessageIndex ?? messages.length;
  const evaluated = scanToolResultsForClearing(messages, options ?? {});
  let saved = 0;
  for (const item of evaluated) {
    if (item.messageIndex >= limit) break;
    if (keySet.has(item.occurrenceKey)) {
      saved += item.savedTokens;
    }
  }
  return saved;
}

/**
 * Threshold-gated, monotonic, non-mutating tool-result clearing for `GenerationHooks.beforeRequest` (ADR-0038 §2).
 *
 * - Preserves previously cleared occurrence keys (`pinnedClearedKeys`) monotonically within the same
 *   compaction boundary so cleared results never reappear and break provider KV prefix caches.
 * - Evaluates newly eligible results against the remaining occupancy after pinned clearings so savings
 *   are never double-counted against provider-reported usage.
 * - Matches each `toolResult` to the nearest preceding outstanding `toolCall` with the same ID and tool name.
 * - Resolves recovery pointers ONLY from trusted structured metadata (`read` call path, validated Wivyn
 *   `details.spillPath`, or Pi `bash` `full_output` diagnostics), never from raw untrusted output text.
 * - Multimodal policy: measures and replaces only text blocks; preserves non-text (e.g. image) blocks in
 *   mixed results and never clears image-only results into text-only stubs.
 */
export function clearEligibleToolResults(
  messages: readonly Message[],
  options: ClearToolResultsOptions,
): ClearToolResultsOutcome {
  const tokenCounts = messages.map(estimateMessageTokens);
  const totalTokensBefore = tokenCounts.reduce((sum, n) => sum + n, 0);
  const unshapedOccupancy = options.currentOccupancyTokens ?? totalTokensBefore;
  const pinnedSet =
    options.pinnedClearedKeys instanceof Set
      ? options.pinnedClearedKeys
      : new Set(options.pinnedClearedKeys ?? []);

  if (messages.length === 0) {
    return {
      messages,
      clearedCount: 0,
      clearedKeys: [],
      savedTokens: 0,
      totalTokensBefore,
      totalTokensAfter: totalTokensBefore,
    };
  }

  const hasPinned = pinnedSet.size > 0;
  const canConsiderNew =
    options.clearingThresholdTokens > 0 && unshapedOccupancy > options.clearingThresholdTokens;

  if (!hasPinned && !canConsiderNew) {
    return {
      messages,
      clearedCount: 0,
      clearedKeys: [],
      savedTokens: 0,
      totalTokensBefore,
      totalTokensAfter: totalTokensBefore,
    };
  }

  const evaluated = scanToolResultsForClearing(messages, options);
  if (evaluated.length === 0) {
    return {
      messages,
      clearedCount: 0,
      clearedKeys: [],
      savedTokens: 0,
      totalTokensBefore,
      totalTokensAfter: totalTokensBefore,
    };
  }

  // Phase 1: Preserve previously cleared results monotonically within the same compaction boundary.
  const selected = new Set<number>();
  let pinnedSavedTokens = 0;
  for (const item of evaluated) {
    if (pinnedSet.has(item.occurrenceKey)) {
      selected.add(item.messageIndex);
      pinnedSavedTokens += item.savedTokens;
    }
  }

  // Phase 2: Only clear additional older eligible results when occupancy AFTER pinned clearings
  // still exceeds the clearing threshold (threshold-batched clearing, minimizing prefix cache churn).
  const occupancyAfterPinned = Math.max(0, unshapedOccupancy - pinnedSavedTokens);
  if (options.clearingThresholdTokens > 0 && occupancyAfterPinned > options.clearingThresholdTokens) {
    const keepRecent = Math.max(0, options.keepRecentTokens);
    let keptTokens = 0;
    let protectedStartIndex = messages.length;
    if (keepRecent > 0) {
      for (let i = messages.length - 1; i >= 0; i--) {
        protectedStartIndex = i;
        keptTokens += tokenCounts[i]!;
        if (keptTokens >= keepRecent) break;
      }
    }
    if (protectedStartIndex > 0) {
      for (const item of evaluated) {
        if (item.messageIndex >= protectedStartIndex) break;
        if (!selected.has(item.messageIndex) && item.eligibleByPolicy) {
          selected.add(item.messageIndex);
        }
      }
    }
  }

  if (selected.size === 0) {
    return {
      messages,
      clearedCount: 0,
      clearedKeys: [],
      savedTokens: 0,
      totalTokensBefore,
      totalTokensAfter: totalTokensBefore,
    };
  }

  const output = [...messages];
  const clearedKeys: string[] = [];
  let savedTokens = 0;
  for (const item of evaluated) {
    if (!selected.has(item.messageIndex)) continue;
    const stubBlock: Extract<ToolResultMessage['content'][number], { type: 'text' }> = {
      type: 'text',
      text: item.stub,
    };
    TRUSTED_CLEARED_STUBS.add(stubBlock);
    const nextContent: ToolResultMessage['content'] = [];
    for (const block of item.message.content) {
      if (block.type !== 'text') nextContent.push(block);
      else if (block === item.firstText) nextContent.push(stubBlock);
    }
    output[item.messageIndex] = {
      ...item.message,
      content: nextContent,
    };
    clearedKeys.push(item.occurrenceKey);
    savedTokens += item.savedTokens;
  }

  return {
    messages: output,
    clearedCount: clearedKeys.length,
    clearedKeys,
    savedTokens,
    totalTokensBefore,
    totalTokensAfter: totalTokensBefore - savedTokens,
  };
}
