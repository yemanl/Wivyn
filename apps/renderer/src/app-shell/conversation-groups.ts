import type { ConversationMetadata, ConversationPins } from '@wivyn/contracts';

const newestFirst = (a: ConversationMetadata, b: ConversationMetadata) => b.updatedAt.localeCompare(a.updatedAt);

/**
 * Splits the conversations into the sidebar's groups. Pinned rows follow the owner's manual order
 * once there is one, otherwise newest first; an archived conversation shows only under Archived.
 */
export function groupConversations(items: readonly ConversationMetadata[], pins: ConversationPins | null) {
  const pinnedIds = new Set(pins?.conversationIds ?? []);
  const live = items.filter(item => !item.archived);
  const pinned = live.filter(item => pinnedIds.has(item.conversationId)).sort(newestFirst);
  if (pins?.manualOrder) pinned.sort((a, b) => pins.conversationIds.indexOf(a.conversationId) - pins.conversationIds.indexOf(b.conversationId));
  return {
    pinned,
    recent: live.filter(item => !pinnedIds.has(item.conversationId)).sort(newestFirst),
    archived: items.filter(item => item.archived).sort(newestFirst),
  };
}

/**
 * The full pin order after moving one shown pin from `from` to `to`. Pins that are not shown
 * (archived ones) keep their slots, so a reorder never quietly moves what the owner cannot see.
 */
export function movePin(pins: ConversationPins, shown: readonly string[], from: number, to: number): string[] {
  const base = pins.manualOrder ? pins.conversationIds : [...shown, ...pins.conversationIds.filter(id => !shown.includes(id))];
  const moved = [...shown];
  moved.splice(to, 0, ...moved.splice(from, 1));
  let next = 0;
  return base.map(id => shown.includes(id) ? moved[next++]! : id);
}
