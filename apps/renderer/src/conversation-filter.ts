import type { ConversationMetadata } from '@wivyn/contracts';

export const CONVERSATION_FILTER_LIMIT = 100;

// Only English case folds; titles, Unicode and literal punctuation stay intact.
export function filterConversations<T extends Pick<ConversationMetadata, 'title'>>(conversations: readonly T[], query: string): readonly T[] {
  const fold = (text: string) => text.replace(/[A-Z]/g, letter => letter.toLowerCase());
  const needle = fold(query.trim());
  return needle ? conversations.filter(item => fold(item.title).includes(needle)) : conversations;
}
