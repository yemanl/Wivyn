import assert from 'node:assert/strict';
import type {
  AssistantMessage,
  Message,
  SystemMessage,
  ToolResultMessage,
  UserMessage,
} from '@earendil-works/pi-ai';
import type { Conversation, ConversationId, EntryId, EntryRecord, Harness } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT } from '../../runtime/module.js';

export const NATIVE_ID = 1 as ConversationId;

export function makeEntry(
  id: number,
  kind: string,
  model: readonly Message[],
  data?: EntryRecord['data'],
): EntryRecord {
  return {
    id: id as EntryId,
    conversationId: NATIVE_ID,
    kind,
    model,
    ...(data !== undefined ? { data } : {}),
  };
}

export function userMsg(text: string, timestamp = 1): UserMessage {
  return { role: 'user', content: [{ type: 'text', text }], timestamp };
}

export function systemMsg(text: string): SystemMessage {
  return { role: 'system', content: text, timestamp: 1 };
}

export function assistantToolCallMsg(
  calls: Array<{ id: string; name: string; arguments: Record<string, string> }>,
  text?: string,
): AssistantMessage {
  const content: AssistantMessage['content'] = [];
  if (text) content.push({ type: 'text', text });
  for (const call of calls) {
    content.push({ type: 'toolCall', id: call.id, name: call.name, arguments: call.arguments });
  }
  return {
    role: 'assistant',
    content,
    api: 'openai-completions',
    provider: 'gateway',
    model: 'offline',
    usage: {
      input: 100,
      output: 50,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 150,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'toolUse',
    timestamp: 1,
  };
}

export function toolResultMsg(
  toolCallId: string,
  toolName: string,
  text: string,
  options?: { isError?: boolean; details?: ToolResultMessage['details'] },
): ToolResultMessage {
  return {
    role: 'toolResult',
    toolCallId,
    toolName,
    content: [{ type: 'text', text }],
    isError: Boolean(options?.isError),
    ...(options?.details !== undefined ? { details: options.details } : {}),
    timestamp: 1,
  };
}

export function bodyMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .flatMap(block =>
      block && typeof block === 'object' && 'text' in block && typeof block.text === 'string'
        ? [block.text]
        : [],
    )
    .join('\n');
}

export async function runCompactionNow(harness: Harness, native: Conversation): Promise<void> {
  const task = await native.compact(undefined, BACKGROUND_CONTEXT);
  const state = (await harness.waitForTask(task, BACKGROUND_CONTEXT)).state as {
    outcome?: { status: string; result?: { submissionId?: string } };
  };
  assert.equal(state.outcome?.status, 'completed');
  if (state.outcome?.result?.submissionId) {
    await (await harness.submission(state.outcome.result.submissionId as never, BACKGROUND_CONTEXT))!.wait(
      BACKGROUND_CONTEXT,
    );
  }
}
