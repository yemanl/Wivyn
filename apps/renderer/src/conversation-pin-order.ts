import type { ConversationPins } from '@wivyn/contracts';

export function orderConversations<T extends { conversationId: string }>(items: readonly T[], pins: ConversationPins | undefined): T[] {
  const ids = new Set(pins?.conversationIds ?? []);
  const pinned = items.filter(item => ids.has(item.conversationId));
  if (pins?.manualOrder) pinned.sort((a, b) => pins.conversationIds.indexOf(a.conversationId) - pins.conversationIds.indexOf(b.conversationId));
  return [...pinned, ...items.filter(item => !ids.has(item.conversationId))];
}

export function samePinOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/** Filtered-out pins keep their slots; only the displayed subset moves. */
export function reorderVisiblePins(order: readonly string[], visible: readonly string[], source: string, target: string): string[] | null {
  const from = visible.indexOf(source), to = visible.indexOf(target);
  if (from < 0 || to < 0 || from === to || new Set(visible).size !== visible.length || visible.some(id => !order.includes(id))) return null;
  const moved = [...visible];
  moved.splice(to, 0, moved.splice(from, 1)[0]!);
  let index = 0;
  const subset = new Set(visible);
  return order.map(id => subset.has(id) ? moved[index++]! : id);
}
