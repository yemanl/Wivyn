import type { AssistantMessage, Message, UserMessage } from '@earendil-works/pi-ai';
import type { ContextView, Conversation, EntryId, EntryRecord } from '@earendil-works/pi-durable';
import { stripCanonicalFileOpsSection } from '../../runtime/context-files.js';
import { BACKGROUND_CONTEXT } from '../../runtime/module.js';
import type { EntryClassification } from '../conversations/registry.js';

/** Custom Pi Durable entry kind storing sanitized forked parent history before the child's initial `pi.user`. */
export const FORKED_CONTEXT_ENTRY_KIND = 'wivyn.forked-context' as const;

const FEEDBACK_ENTRY_KIND = 'wivyn.feedback';
const TASK_REPORT_ENTRY_KIND = 'wivyn.task-report';
const ROUTINE_TRIGGER_ENTRY_KIND = 'wivyn.routine-trigger';

/** Matches Pi Durable's excluded assistant stop reasons so aborted/errored/deferred partials never leak. */
const EXCLUDED_ASSISTANT_STOP_REASONS = new Set(['aborted', 'error', 'deferred']);

/** Entry provenance kinds representing internal/system inputs that must not be copied into child context. */
const EXCLUDED_INPUT_KINDS = new Set(['backgroundTask', 'routine', 'pulse', 'internalFeedback']);

const INTERNAL_REMINDER_PATTERNS = [
  /<wivyn-working-state>[\s\S]*?<\/wivyn-working-state>/g,
  /<wivyn-context-notice>[\s\S]*?<\/wivyn-context-notice>/g,
  /<wivyn-internal>[\s\S]*?<\/wivyn-internal>/g,
];

const FILE_OPS_BLOCK_PATTERN = /<wivyn-file-ops>[\s\S]*?<\/wivyn-file-ops>/g;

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
 * Joins all text blocks FIRST, then strips transient reminder tags so tags split across multiple
 * content blocks cannot survive sanitization.
 */
function extractPlainText(content: unknown, isCompaction = false): string {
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
    joined = parts.join('\n');
  }
  if (!joined) return '';
  return isCompaction ? sanitizeCompactionText(joined) : stripTransientReminders(joined);
}

function makeForkedUserMessage(text: string, timestamp: number): UserMessage {
  return {
    role: 'user',
    content: text,
    timestamp,
  };
}

function makeForkedAssistantMessage(text: string, timestamp: number): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'openai-completions',
    provider: 'wivyn-fork',
    model: 'forked-context',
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

export type ForkContextSanitizeOptions = {
  readonly classification?: EntryClassification | undefined;
  readonly internalFeedbackEntryIds?: ReadonlySet<EntryId> | undefined;
  /** Effective per-entry message contributions from `ContextView.contributions` (honors omit/replace edits). */
  readonly contributions?: readonly (readonly Message[])[] | undefined;
};

/**
 * Sanitizes parent conversation entries (aligned with Pi Durable's effective `view.contributions`)
 * into clean user & assistant text messages for `fork_context: true`.
 *
 * Strictly:
 * - Honors `omit` / `replace` context edits via `contributions` when supplied
 * - Excludes internal inputs (`wivyn.task-report`, `wivyn.routine-trigger`, `wivyn.feedback`,
 *   internal feedback continuations, background task reports, routine triggers, pulse inputs)
 * - Excludes aborted, errored, and deferred assistant messages
 * - Strips tool calls, tool results, thinking/reasoning blocks, images, compaction `<wivyn-file-ops>`,
 *   and transient reminder tags even when split across multiple text blocks
 * - Merges consecutive same-role text messages so providers always see a valid alternating transcript.
 */
function isReadonlySet(value: unknown): value is ReadonlySet<EntryId> {
  return value instanceof Set;
}

export function sanitizeEntriesForForkContext(
  entries: readonly EntryRecord[],
  optionsOrFeedbackIds?: ReadonlySet<EntryId> | ForkContextSanitizeOptions,
): Message[] {
  const opts: ForkContextSanitizeOptions = isReadonlySet(optionsOrFeedbackIds)
    ? { internalFeedbackEntryIds: optionsOrFeedbackIds }
    : (optionsOrFeedbackIds ?? {});
  const classification = opts.classification;
  const internalFeedbackIds = opts.internalFeedbackEntryIds ?? classification?.internalFeedbackEntryIds;
  const contributions = opts.contributions;
  const raw: Array<{ role: 'user' | 'assistant'; text: string; timestamp: number }> = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (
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

    // Use effective contributions from Pi Durable's ContextView when available so omitted/replaced
    // entries never restore original content.
    const modelMessages = contributions && i < contributions.length ? contributions[i] : entry.model;
    if (!modelMessages?.length) continue;

    const isCompaction = entry.kind === 'pi.compaction';
    for (const msg of modelMessages) {
      const ts = typeof msg.timestamp === 'number' ? msg.timestamp : 0;
      if (
        msg.role === 'user' &&
        (entry.kind === 'pi.user' || entry.kind === FORKED_CONTEXT_ENTRY_KIND || isCompaction)
      ) {
        const text = extractPlainText(msg.content, isCompaction);
        if (text) raw.push({ role: 'user', text, timestamp: ts });
      } else if (
        msg.role === 'assistant' &&
        (entry.kind === 'pi.assistant' || entry.kind === FORKED_CONTEXT_ENTRY_KIND || isCompaction)
      ) {
        if (EXCLUDED_ASSISTANT_STOP_REASONS.has(msg.stopReason)) continue;
        const text = extractPlainText(msg.content, isCompaction);
        if (text) raw.push({ role: 'assistant', text, timestamp: ts });
      }
    }
  }

  // Merge consecutive same-role entries so forked context remains cleanly structured.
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

  return merged.map(item =>
    item.role === 'user'
      ? makeForkedUserMessage(item.text, item.timestamp)
      : makeForkedAssistantMessage(item.text, item.timestamp),
  );
}

/**
 * Reads the active context view of `parentConversation` (honoring compaction head and omit/replace edits)
 * and returns sanitized text-only user/assistant messages for `spawn_agent({ fork_context: true })`.
 */
export async function extractForkedParentMessages(
  parentConversation: Conversation,
  classification?: EntryClassification,
): Promise<Message[]> {
  const view: ContextView = await parentConversation.context(BACKGROUND_CONTEXT);
  if (view.entries.length === 0) return [];
  return sanitizeEntriesForForkContext(view.entries, {
    classification,
    contributions: view.contributions,
  });
}
