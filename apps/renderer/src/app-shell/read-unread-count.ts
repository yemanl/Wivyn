import type { DesktopBridge } from '@wivyn/contracts';

type InboxReader = Pick<DesktopBridge['proactive'], 'inboxFiltered'>;

export async function readUnreadCount(inbox: InboxReader, signal: AbortSignal): Promise<number> {
  let count = 0;
  let cursor: string | null = null;
  do {
    signal.throwIfAborted();
    const page = await inbox.inboxFiltered({ hidden: false, unreadOnly: true, limit: 32, ...(cursor ? { cursor } : {}) });
    signal.throwIfAborted();
    count += page.items.length;
    if (count >= 100) return 100;
    cursor = page.next;
  } while (cursor !== null);
  return count;
}
