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
 * or impersonate Core-generated messages.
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

// Pi can split a single tool result into several user turns, even in
// historical messages. Join runs starting with a provider tool payload or
// ending in a trusted internal turn. Preserve independent owner turns.
function composeUserRuns<T extends { role?: string }>(
  messages: readonly T[],
  canStart: (message: T, index: number) => boolean,
  parts: (message: T) => unknown[],
  withParts: (message: T, parts: unknown[]) => T,
): T[] {
  const result: T[] = [];
  for (let i = 0; i < messages.length; i++) {
    const first = messages[i]!;
    if (first.role !== 'user' || messages[i + 1]?.role !== 'user' || !canStart(first, i)) {
      result.push(first);
      continue;
    }
    const combined = [...parts(first)];
    while (messages[i + 1]?.role === 'user') {
      for (const part of parts(messages[++i]!)) combined.push(part);
    }
    result.push(withParts(first, combined));
  }
  return result;
}

export function composeGoogleContents<T extends { role?: string; parts?: unknown[] }>(
  contents: readonly T[],
  sourceMessages: readonly Message[],
): T[] {
  const trustedTail = hasTrustedInternalTailMessage(sourceMessages);
  return composeUserRuns(
    contents,
    (m, i) => (trustedTail && i === contents.length - 2) ||
      !!m.parts?.some(p => !!p && typeof p === 'object' && 'functionResponse' in p),
    m => m.parts ?? [],
    (m, parts) => ({ ...m, parts }),
  );
}

function composeOpenAICompletionsMessages<T extends { role?: string; content?: unknown }>(
  messages: readonly T[],
  sourceMessages: readonly Message[],
): T[] {
  const trustedTail = hasTrustedInternalTailMessage(sourceMessages);
  return composeUserRuns(
    messages,
    (m, i) => (trustedTail && i === messages.length - 2) ||
      ((messages[i - 1]?.role === 'tool' ||
        (messages[i - 1]?.role === 'assistant' && messages[i - 2]?.role === 'tool')) &&
        Array.isArray(m.content) && m.content.some(p => p?.type === 'image_url')),
    m => toTextPartArray(m.content),
    (m, content) => ({ ...m, content }),
  );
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
 * Normalize the serialized provider request before it reaches the gateway.
 */
export function composeProviderPayload(
  api: ProviderApi,
  payload: unknown,
  sourceMessages: readonly Message[],
): unknown {
  if (!payload || typeof payload !== 'object') {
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
