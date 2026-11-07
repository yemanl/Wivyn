import type { Vines } from '@/lib/bridge';

type Port = Pick<Vines['conversations'], 'list' | 'select'>;

/** The first list of a window opens the saved selection, or else the newest active conversation. */
export function initialConversationReader() {
  let initial = true;
  const skip = () => { initial = false; };

  async function read(conversations: Port, signal: AbortSignal) {
    const list = await conversations.list({});
    signal.throwIfAborted();
    if (!initial) return list;
    initial = false;
    if (list.conversations.some(item => item.conversationId === list.selectedConversationId)) return list;
    const newest = list.conversations.filter(item => !item.archived)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    if (!newest) return { ...list, selectedConversationId: null };
    await conversations.select({ conversationId: newest.conversationId });
    return { ...list, selectedConversationId: newest.conversationId };
  }

  return { read, skip };
}
