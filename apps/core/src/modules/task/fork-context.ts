import type { AssistantMessage, Message, UserMessage } from '@earendil-works/pi-ai';
import type { Conversation, EntryId, EntryRecord } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT } from '../../runtime/module.js';

/** Custom Pi Durable entry kind storing sanitized forked parent history before the child's initial `pi.user`. */
export const FORKED_CONTEXT_ENTRY_KIND = 'wivyn.forked-context' as const;

const FEEDBACK_ENTRY_KIND = 'wivyn.feedback';
const TASK_REPORT_ENTRY_KIND = 'wivyn.task-report';
const ROUTINE_TRIGGER_ENTRY_KIND = 'wivyn.routine-trigger';

const INTERNAL_REMINDER_PATTERNS = [
  /<wivyn-working-state>[\s\S]*?<\/wivyn-working-state>/g,
  /<wivyn-context-notice>[\s\S]*?<\/wivyn-context-notice>/g,
  /<wivyn-internal>[\s\S]*?<\/wivyn-internal>/g,
];

function stripTransientReminders(text: string): string {
  let out = text;
  for (const pattern of INTERNAL_REMINDER_PATTERNS) {
    out = out.replace(pattern, '');
  }
  return out.trim();
}

function extractPlainText(content: unknown): string {
  if (typeof content === 'string') return stripTransientReminders(content);
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const rec = block as { type?: unknown; text?: unknown };
    if (rec.type === 'text' && typeof rec.text === 'string') {
      const cleaned = stripTransientReminders(rec.text);
      if (cleaned) parts.push(cleaned);
    }
  }
  return parts.join('\n').trim();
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

/**
 * Sanitizes parent conversation entries into clean user & assistant text messages for `fork_context: true`.
 * Strictly strips tool calls, tool results, thinking/reasoning blocks, images, and internal transient reminders,
 * merging consecutive same-role text messages so providers always see a valid alternating transcript.
 */
export function sanitizeEntriesForForkContext(
  entries: readonly EntryRecord[],
  internalFeedbackEntryIds?: ReadonlySet<EntryId>,
): Message[] {
  const raw: Array<{ role: 'user' | 'assistant'; text: string; timestamp: number }> = [];

  for (const entry of entries) {
    if (
      entry.kind === 'pi.tool-result' ||
      entry.kind === FEEDBACK_ENTRY_KIND ||
      internalFeedbackEntryIds?.has(entry.id)
    ) {
      continue;
    }

    const modelMessages = entry.model;
    if (!modelMessages?.length) continue;

    for (const msg of modelMessages) {
      const ts = typeof msg.timestamp === 'number' ? msg.timestamp : 0;
      if (
        msg.role === 'user' &&
        (entry.kind === 'pi.user' ||
          entry.kind === TASK_REPORT_ENTRY_KIND ||
          entry.kind === ROUTINE_TRIGGER_ENTRY_KIND ||
          entry.kind === FORKED_CONTEXT_ENTRY_KIND ||
          entry.kind === 'pi.compaction')
      ) {
        const text = extractPlainText(msg.content);
        if (text) raw.push({ role: 'user', text, timestamp: ts });
      } else if (
        msg.role === 'assistant' &&
        (entry.kind === 'pi.assistant' ||
          entry.kind === FORKED_CONTEXT_ENTRY_KIND ||
          entry.kind === 'pi.compaction')
      ) {
        if (msg.stopReason === 'error') continue;
        const text = extractPlainText(msg.content);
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
 * Reads the active context entries of `parentConversation` (honoring any compaction head) and returns
 * sanitized text-only user/assistant messages for `spawn_agent({ fork_context: true })`.
 */
export async function extractForkedParentMessages(
  parentConversation: Conversation,
  internalFeedbackEntryIds?: ReadonlySet<EntryId>,
): Promise<Message[]> {
  const view = await parentConversation.context(BACKGROUND_CONTEXT);
  const entries = view.entries;
  if (entries.length === 0) return [];
  return sanitizeEntriesForForkContext(entries, internalFeedbackEntryIds);
}
