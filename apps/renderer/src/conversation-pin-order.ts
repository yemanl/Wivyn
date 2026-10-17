import type { ConversationPins } from '@wivyn/contracts';

export function orderConversations<T extends { conversationId: string }>(items: readonly T[], pins: ConversationPins | undefined): T[] {
  const ids = new Set(pins?.conversationIds ?? []);
  return [...items.filter(item => ids.has(item.conversationId)), ...items.filter(item => !ids.has(item.conversationId))];
}
