import type { Message, TextContent } from '@earendil-works/pi-ai';
import type { ProviderApi } from '@wivyn/protocol';

export type InternalFragmentMeta = {
  readonly compactionEntryId?: number | undefined;
  readonly hasContextBudget?: boolean | undefined;
};

/**
 * Unforgeable provenance registry for Core-generated internal context blocks.
 * Owner-provided text, pasted XML, and summaries never appear in this map and
 * therefore cannot suppress internal injection, falsify observability inspection,
 * or trigger provider payload merging.
 */
const TRUSTED_INTERNAL_FRAGMENTS = new WeakMap<object, InternalFragmentMeta>();
const TRUSTED_INTERNAL_TAIL_MESSAGES = new WeakSet<object>();

export function markTrustedInternalFragment(
  fragment: TextContent,
  meta: InternalFragmentMeta,
): void {
  TRUSTED_INTERNAL_FRAGMENTS.set(fragment, meta);
}

export function getTrustedInternalFragmentMeta(
  block: object,
): InternalFragmentMeta | undefined {
  return TRUSTED_INTERNAL_FRAGMENTS.get(block);
}

export function markTrustedInternalTailMessage(message: Message): void {
  TRUSTED_INTERNAL_TAIL_MESSAGES.add(message);
}

export function hasTrustedInternalTailMessage(messages: readonly Message[]): boolean {
  const last = messages.at(-1);
  if (!last || last.role !== 'user') return false;
  if (TRUSTED_INTERNAL_TAIL_MESSAGES.has(last)) return true;
  if (Array.isArray(last.content) && last.content.length > 0) {
    return last.content.every(block => TRUSTED_INTERNAL_FRAGMENTS.has(block));
  }
  return false;
}

function toTextPartArray(content: unknown): unknown[] {
  if (Array.isArray(content)) return content;
  if (typeof content === 'string' && content.length > 0) {
    return [{ type: 'text', text: content }];
  }
  return [];
}

/**
 * Composes a trailing Core-generated internal context user turn into the immediately preceding
 * Google `role: 'user'` turn (e.g. `functionResponse` or Gemini <3 tool-result image parts) so
 * strict alternating-role gateways never see `user -> user` while preserving every functionResponse
 * and inlineData part intact in canonical transcript order.
 */
export function composeGoogleContents<T extends { role?: string; parts?: unknown[] }>(
  contents: readonly T[],
  sourceMessages: readonly Message[],
): T[] {
  if (!hasTrustedInternalTailMessage(sourceMessages) || contents.length < 2) {
    return [...contents];
  }
  const lastIdx = contents.length - 1;
  if (contents[lastIdx]?.role !== 'user' || contents[lastIdx - 1]?.role !== 'user') {
    return [...contents];
  }
  let runStart = lastIdx - 1;
  while (runStart > 0 && contents[runStart - 1]?.role === 'user') {
    runStart--;
  }
  const combinedParts: unknown[] = [];
  for (let i = runStart; i <= lastIdx; i++) {
    const parts = contents[i]?.parts;
    if (Array.isArray(parts)) combinedParts.push(...parts);
  }
  const merged = {
    ...contents[runStart]!,
    role: 'user',
    parts: combinedParts,
  } as T;
  return [...contents.slice(0, runStart), merged];
}

/**
 * Composes a trailing Core-generated internal context user turn into an immediately preceding
 * OpenAI Completions `role: 'user'` turn (created when tool results carry images) so serialized
 * requests never contain adjacent `user -> user` turns while preserving image_url blocks and
 * leaving `role: 'tool'` messages untouched.
 */
export function composeOpenAICompletionsMessages<T extends { role?: string; content?: unknown }>(
  messages: readonly T[],
  sourceMessages: readonly Message[],
): T[] {
  if (!hasTrustedInternalTailMessage(sourceMessages) || messages.length < 2) {
    return [...messages];
  }
  const last = messages[messages.length - 1];
  const prev = messages[messages.length - 2];
  if (last?.role !== 'user' || prev?.role !== 'user') {
    return [...messages];
  }
  const merged = {
    ...prev,
    role: 'user',
    content: [...toTextPartArray(prev.content), ...toTextPartArray(last.content)],
  } as T;
  return [...messages.slice(0, -2), merged];
}

/**
 * Composes a trailing Core-generated internal context user turn into an immediately preceding
 * Anthropic `role: 'user'` turn (which carries `tool_result` blocks) so serialized requests
 * never contain adjacent `user -> user` turns and `tool_result` blocks remain first in `content`.
 */
export function composeAnthropicMessages<T extends { role?: string; content?: unknown }>(
  messages: readonly T[],
  sourceMessages: readonly Message[],
): T[] {
  if (!hasTrustedInternalTailMessage(sourceMessages) || messages.length < 2) {
    return [...messages];
  }
  const last = messages[messages.length - 1];
  const prev = messages[messages.length - 2];
  if (last?.role !== 'user' || prev?.role !== 'user') {
    return [...messages];
  }
  const merged = {
    ...prev,
    role: 'user',
    content: [...toTextPartArray(prev.content), ...toTextPartArray(last.content)],
  } as T;
  return [...messages.slice(0, -2), merged];
}

/**
 * Provider-aware post-conversion payload composition for Core-generated internal tail fragments.
 */
export function composeProviderPayload(
  api: ProviderApi,
  payload: unknown,
  sourceMessages: readonly Message[],
): unknown {
  if (!payload || typeof payload !== 'object' || !hasTrustedInternalTailMessage(sourceMessages)) {
    return payload;
  }
  const record = payload as Record<string, unknown>;
  if (api === 'google-generative-ai' && Array.isArray(record.contents)) {
    const next = composeGoogleContents(
      record.contents as ReadonlyArray<{ role?: string; parts?: unknown[] }>,
      sourceMessages,
    );
    return next.length === record.contents.length ? payload : { ...record, contents: next };
  }
  if (api === 'openai-completions' && Array.isArray(record.messages)) {
    const next = composeOpenAICompletionsMessages(
      record.messages as ReadonlyArray<{ role?: string; content?: unknown }>,
      sourceMessages,
    );
    return next.length === record.messages.length ? payload : { ...record, messages: next };
  }
  if (api === 'anthropic-messages' && Array.isArray(record.messages)) {
    const next = composeAnthropicMessages(
      record.messages as ReadonlyArray<{ role?: string; content?: unknown }>,
      sourceMessages,
    );
    return next.length === record.messages.length ? payload : { ...record, messages: next };
  }
  return payload;
}
