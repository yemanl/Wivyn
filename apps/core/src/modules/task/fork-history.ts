import type { AssistantMessage, Message, UserMessage } from '@earendil-works/pi-ai';
import type { ContextView, Conversation, EntryId, EntryRecord } from '@earendil-works/pi-durable';
import { stripCanonicalFileOpsSection } from '../../runtime/context-files.js';
import { BACKGROUND_CONTEXT } from '../../runtime/module.js';
import type { EntryClassification } from '../conversations/registry.js';

/** Custom Pi Durable entry kind storing portable forked parent history for cross-provider/incompatible forks. */
export const FORKED_CONTEXT_ENTRY_KIND = 'wivyn.forked-context' as const;

/** Custom Pi Durable entry kind appending an inherited-context note on same-model native forks. */
export const FORKED_CONTEXT_NOTE_ENTRY_KIND = 'wivyn.forked-context-note' as const;

/** Custom Pi Durable entry kind filtering entries marked `child_retention: false` on native forks. */
export const FORK_FILTER_ENTRY_KIND = 'wivyn.fork-filter' as const;

const FEEDBACK_ENTRY_KIND = 'wivyn.feedback';
const TASK_REPORT_ENTRY_KIND = 'wivyn.task-report';
const ROUTINE_TRIGGER_ENTRY_KIND = 'wivyn.routine-trigger';

/** Matches Pi Durable's excluded assistant stop reasons so aborted/errored/deferred partials never leak. */
const EXCLUDED_ASSISTANT_STOP_REASONS = new Set(['aborted', 'error', 'deferred']);

/** Entry provenance kinds representing internal/system inputs excluded from portable forks. */
const EXCLUDED_INPUT_KINDS = new Set(['backgroundTask', 'routine', 'pulse', 'internalFeedback']);

const INTERNAL_REMINDER_PATTERNS = [
  /<wivyn-working-state>[\s\S]*?<\/wivyn-working-state>/g,
  /<wivyn-context-notice>[\s\S]*?<\/wivyn-context-notice>/g,
  /<wivyn-internal>[\s\S]*?<\/wivyn-internal>/g,
  /<working-state\b[^>]*>[\s\S]*?<\/working-state>/g,
];

const FILE_OPS_BLOCK_PATTERN = /<wivyn-file-ops>[\s\S]*?<\/wivyn-file-ops>/g;

export type ModelCompatInfo = {
  readonly provider: string;
  readonly modelId: string;
  readonly api?: string | undefined;
};

/**
 * True when parent and child share the same model, provider, and wire API format,
 * making native Pi Durable history forking (`forkConversation`) safe without cross-provider translation.
 */
export function isSameModelCompatible(
  parent: ModelCompatInfo | undefined,
  child: ModelCompatInfo | undefined,
): boolean {
  if (!parent && !child) return true;
  if (!parent || !child) return false;
  if (parent.provider !== child.provider) return false;
  if (parent.modelId !== child.modelId) return false;
  if (parent.api && child.api && parent.api !== child.api) return false;
  return true;
}

export function buildInheritedContextNote(taskName: string, agentPath: string): string {
  return [
    '[Inherited parent context]',
    `The conversation history above was inherited from your parent agent for context when spawning \`${agentPath}\` (\`${taskName}\`).`,
    'Any prior tool calls, tool results, and assistant messages above belong to the parent history.',
    'Act strictly on your own delegated task below.',
  ].join('\n');
}

function isChildRetentionDisabled(entry: EntryRecord): boolean {
  if (!entry.data || typeof entry.data !== 'object' || Array.isArray(entry.data)) return false;
  return (entry.data as Record<string, unknown>).child_retention === false;
}

/**
 * Finds the newest entry ID in `view.entries` where every retained assistant `toolCall` has a
 * matching retained `pi.tool-result` (and vice versa), AFTER applying `child_retention: false`
 * (M5). When either side of a tool-call group is excluded (or orphaned after compaction), the
 * entire tool-call group is omitted cleanly so inherited history never contains unpaired calls
 * or orphaned results.
 */
export function planNativeForkPoint(view: ContextView): {
  readonly forkAtEntryId: EntryId | undefined;
  readonly omitEntryIds: readonly EntryId[];
} {
  const omitSet = new Set<EntryId>();
  const callOwnerByCallId = new Map<string, EntryId>();
  const callIdsByAssistantEntry = new Map<EntryId, string[]>();
  const resultEntriesByCallId = new Map<string, EntryId[]>();
  const resultCallIdsByEntry = new Map<EntryId, string[]>();

  for (let i = 0; i < view.entries.length; i++) {
    const entry = view.entries[i]!;
    const messages = view.contributions[i] ?? entry.model ?? [];

    if (isChildRetentionDisabled(entry)) {
      omitSet.add(entry.id);
    }

    if (entry.kind === 'pi.assistant') {
      const ids: string[] = [];
      let excluded = false;
      for (const msg of messages) {
        if (msg.role !== 'assistant') continue;
        if (EXCLUDED_ASSISTANT_STOP_REASONS.has(msg.stopReason)) {
          excluded = true;
          continue;
        }
        if (Array.isArray(msg.content)) {
          for (const block of msg.content) {
            if (block && typeof block === 'object' && block.type === 'toolCall' && typeof block.id === 'string') {
              ids.push(block.id);
              callOwnerByCallId.set(block.id, entry.id);
            }
          }
        }
      }
      if (!excluded && ids.length > 0) {
        callIdsByAssistantEntry.set(entry.id, ids);
      }
      continue;
    }

    if (entry.kind === 'pi.tool-result') {
      const ids: string[] = [];
      for (const msg of messages) {
        if (msg.role === 'toolResult' && typeof msg.toolCallId === 'string') {
          ids.push(msg.toolCallId);
          const list = resultEntriesByCallId.get(msg.toolCallId) ?? [];
          list.push(entry.id);
          resultEntriesByCallId.set(msg.toolCallId, list);
        }
      }
      if (ids.length > 0) {
        resultCallIdsByEntry.set(entry.id, ids);
      }
    }
  }

  // Omit any tool-result whose owning assistant call is absent (e.g., cut off by compaction).
  for (const [entryId, callIds] of resultCallIdsByEntry) {
    if (callIds.some(callId => !callOwnerByCallId.has(callId))) {
      omitSet.add(entryId);
    }
  }

  // Fixed-point propagation: omitting ANY member of a tool-call group omits the ENTIRE group
  // (owning assistant call + all of its tool results), preserving strict call/result pairing.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [assistantEntryId, callIds] of callIdsByAssistantEntry) {
      if (omitSet.has(assistantEntryId)) {
        for (const callId of callIds) {
          for (const resEntryId of resultEntriesByCallId.get(callId) ?? []) {
            if (!omitSet.has(resEntryId)) {
              omitSet.add(resEntryId);
              changed = true;
            }
          }
        }
      } else {
        const anyResultOmitted = callIds.some(callId =>
          (resultEntriesByCallId.get(callId) ?? []).some(resEntryId => omitSet.has(resEntryId)),
        );
        if (anyResultOmitted) {
          omitSet.add(assistantEntryId);
          changed = true;
        }
      }
    }
  }

  // Compute last balanced fork point strictly over RETAINED effective entries.
  const openToolCalls = new Set<string>();
  let lastBalancedEntryId: EntryId | undefined;

  for (let i = 0; i < view.entries.length; i++) {
    const entry = view.entries[i]!;
    if (omitSet.has(entry.id)) continue;

    if (entry.kind === 'pi.assistant') {
      const messages = view.contributions[i] ?? entry.model ?? [];
      let excluded = false;
      for (const msg of messages) {
        if (msg.role === 'assistant' && EXCLUDED_ASSISTANT_STOP_REASONS.has(msg.stopReason)) {
          excluded = true;
        }
      }
      const callIds = callIdsByAssistantEntry.get(entry.id) ?? [];
      for (const callId of callIds) {
        openToolCalls.add(callId);
      }
      if (!excluded && openToolCalls.size === 0) {
        lastBalancedEntryId = entry.id;
      }
      continue;
    }

    if (entry.kind === 'pi.tool-result') {
      for (const callId of resultCallIdsByEntry.get(entry.id) ?? []) {
        openToolCalls.delete(callId);
      }
      if (openToolCalls.size === 0) {
        lastBalancedEntryId = entry.id;
      }
      continue;
    }

    if (openToolCalls.size === 0) {
      lastBalancedEntryId = entry.id;
    }
  }

  const omitEntryIds =
    lastBalancedEntryId === undefined
      ? []
      : [...omitSet].filter(id => id <= lastBalancedEntryId).sort((a, b) => a - b);
  return { forkAtEntryId: lastBalancedEntryId, omitEntryIds };
}

function stripTransientReminders(text: string): string {
  let out = text;
  for (const pattern of INTERNAL_REMINDER_PATTERNS) {
    out = out.replace(pattern, '');
  }
  return out.trim();
}

function sanitizeCompactionText(text: string): string {
  const withoutFileOps = stripCanonicalFileOpsSection(text).replace(FILE_OPS_BLOCK_PATTERN, '');
  return stripTransientReminders(withoutFileOps);
}

/**
 * Joins all plain text blocks first (discarding vendor-specific reasoning blocks, signatures,
 * redacted/encrypted blobs, images, and tool records), then strips transient reminder tags.
 */
function extractPortablePlainText(content: unknown, isCompaction = false): string {
  let joined = '';
  if (typeof content === 'string') {
    joined = content;
  } else if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      const rec = block as { type?: unknown; text?: unknown };
      if (rec.type === 'text' && typeof rec.text === 'string') {
        parts.push(rec.text);
      }
    }
    joined = parts.join('');
  }
  if (!joined) return '';
  return isCompaction ? sanitizeCompactionText(joined) : stripTransientReminders(joined);
}

function makePortableUserMessage(text: string, timestamp: number): UserMessage {
  return {
    role: 'user',
    content: text,
    timestamp,
  };
}

function makePortableAssistantMessage(text: string, timestamp: number): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'openai-completions',
    provider: 'wivyn-fork',
    model: 'portable-fork',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp,
  };
}

export type PortableForkOptions = {
  readonly classification?: EntryClassification | undefined;
  readonly internalFeedbackEntryIds?: ReadonlySet<EntryId> | undefined;
  readonly contributions?: readonly (readonly Message[])[] | undefined;
  readonly note?: string | undefined;
  readonly now?: number | undefined;
};

/**
 * Converts parent conversation entries into a provider-agnostic portable transcript for
 * cross-provider or incompatible-model forks:
 * - Honors post-compaction effective context and `omit`/`replace` edits via `contributions`
 * - Excludes entries with `child_retention: false`, internal feedback, task reports, routine triggers
 * - Excludes aborted/errored/deferred assistant messages
 * - Strips vendor-specific reasoning/thinking blocks, signatures, encrypted/redacted payloads,
 *   images, and unrecognized tool calls/results
 * - Merges consecutive same-role messages and optionally appends an inherited-context note.
 */
export function sanitizeEntriesForPortableFork(
  entries: readonly EntryRecord[],
  opts: PortableForkOptions = {},
): Message[] {
  const classification = opts.classification;
  const internalFeedbackIds = opts.internalFeedbackEntryIds ?? classification?.internalFeedbackEntryIds;
  const contributions = opts.contributions;
  const raw: Array<{ role: 'user' | 'assistant'; text: string; timestamp: number }> = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (
      isChildRetentionDisabled(entry) ||
      entry.kind === 'pi.tool-result' ||
      entry.kind === FEEDBACK_ENTRY_KIND ||
      entry.kind === TASK_REPORT_ENTRY_KIND ||
      entry.kind === ROUTINE_TRIGGER_ENTRY_KIND ||
      internalFeedbackIds?.has(entry.id)
    ) {
      continue;
    }

    const inputKind = classification?.inputKindByEntry.get(entry.id);
    if (inputKind && EXCLUDED_INPUT_KINDS.has(inputKind)) {
      continue;
    }

    const modelMessages = contributions && i < contributions.length ? contributions[i] : entry.model;
    if (!modelMessages?.length) continue;

    const isCompaction = entry.kind === 'pi.compaction';
    for (const msg of modelMessages) {
      const ts = typeof msg.timestamp === 'number' ? msg.timestamp : 0;
      if (
        msg.role === 'user' &&
        (entry.kind === 'pi.user' ||
          entry.kind === FORKED_CONTEXT_ENTRY_KIND ||
          entry.kind === FORKED_CONTEXT_NOTE_ENTRY_KIND ||
          isCompaction)
      ) {
        const text = extractPortablePlainText(msg.content, isCompaction);
        if (text) raw.push({ role: 'user', text, timestamp: ts });
      } else if (
        msg.role === 'assistant' &&
        (entry.kind === 'pi.assistant' || entry.kind === FORKED_CONTEXT_ENTRY_KIND || isCompaction)
      ) {
        if (EXCLUDED_ASSISTANT_STOP_REASONS.has(msg.stopReason)) continue;
        const text = extractPortablePlainText(msg.content, isCompaction);
        if (text) raw.push({ role: 'assistant', text, timestamp: ts });
      }
    }
  }

  const merged: Array<{ role: 'user' | 'assistant'; text: string; timestamp: number }> = [];
  for (const item of raw) {
    const prev = merged.at(-1);
    if (prev && prev.role === item.role) {
      prev.text = `${prev.text}\n\n${item.text}`;
      prev.timestamp = item.timestamp || prev.timestamp;
    } else {
      merged.push({ ...item });
    }
  }

  if (merged.length === 0) return [];

  if (opts.note?.trim()) {
    const ts = opts.now ?? merged.at(-1)?.timestamp ?? 0;
    const prev = merged.at(-1);
    if (prev && prev.role === 'user') {
      prev.text = `${prev.text}\n\n${opts.note.trim()}`;
    } else {
      merged.push({ role: 'user', text: opts.note.trim(), timestamp: ts });
    }
  }

  return merged.map(item =>
    item.role === 'user'
      ? makePortableUserMessage(item.text, item.timestamp)
      : makePortableAssistantMessage(item.text, item.timestamp),
  );
}

/**
 * Reads the active context view of `parentConversation` (honoring compaction head and omit/replace edits)
 * and builds sanitized portable messages for cross-provider / incompatible-model forks.
 */
export async function extractPortableForkMessages(
  parentConversation: Conversation,
  params: {
    readonly taskName: string;
    readonly agentPath: string;
    readonly classification?: EntryClassification | undefined;
    readonly now?: number | undefined;
    readonly includeNote?: boolean | undefined;
  },
): Promise<Message[]> {
  const view: ContextView = await parentConversation.context(BACKGROUND_CONTEXT);
  if (view.entries.length === 0) return [];
  return sanitizeEntriesForPortableFork(view.entries, {
    classification: params.classification,
    contributions: view.contributions,
    note:
      params.includeNote === false
        ? undefined
        : buildInheritedContextNote(params.taskName, params.agentPath),
    now: params.now,
  });
}
