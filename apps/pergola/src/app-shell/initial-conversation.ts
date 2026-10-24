import type { DesktopBridge } from '@wivyn/accord';

export function initialConversationReader() {
  let initial = true;
  const skip = () => { initial = false; };

  async function read(wivyn: Pick<DesktopBridge, 'listConversations' | 'selectConversation'>, signal: AbortSignal) {
    const list = await wivyn.listConversations();
    signal.throwIfAborted();
    if (!initial) return list;
    initial = false;
    if (list.conversations.some(item => item.conversationId === list.selectedConversationId)) return list;
    const newest = list.conversations.filter(item => !item.archived)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    if (!newest) return { ...list, selectedConversationId: null };
    await wivyn.selectConversation(newest.conversationId);
    return { ...list, selectedConversationId: newest.conversationId };
  }

  return { read, skip };
}
