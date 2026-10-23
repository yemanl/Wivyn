import type { InboxItem } from '@wivyn/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { bridge } from '@/lib/bridge';
import { describeItem, unavailableView, type ItemView } from './describe';

export type FeedFilter = 'all' | 'unread' | 'hidden';
export type Feed = {
  status: 'loading' | 'ready' | 'failed';
  items: InboxItem[];
  /** True when the last refresh failed and `items` is what was read before. */
  stale: boolean;
  next: string | null;
};

const PAGE = 32;
const REFRESH_MS = 5_000;
// An empty filtered page can still have a cursor; follow a few before handing control back.
const MAX_EMPTY_HOPS = 4;

const input = (filter: FeedFilter, cursor: string | null) => ({
  hidden: filter === 'hidden', unreadOnly: filter === 'unread', limit: PAGE, ...(cursor ? { cursor } : {}),
});

const matches = (filter: FeedFilter, item: InboxItem) =>
  filter === 'hidden' ? item.hidden : !item.hidden && (filter === 'all' || !item.read);

/** Reads pages until `want` items are in hand (at least one non-empty page), or the feed ends. */
async function readWindow(filter: FeedFilter, want: number, from: string | null = null) {
  const items: InboxItem[] = [];
  let cursor = from;
  let empty = 0;
  do {
    const page = await bridge().proactive.inboxFiltered(input(filter, cursor));
    items.push(...page.items);
    cursor = page.next;
    empty = page.items.length ? 0 : empty + 1;
  } while (cursor !== null && (items.length < want || !items.length) && empty < MAX_EMPTY_HOPS);
  return { items, next: cursor };
}

/**
 * The Inbox feed for one filter. It re-reads the loaded window every few seconds, so new updates and
 * other windows' changes show up, while the open item stays where it was even if it left the filter.
 * Opening an item never marks it read: read and hidden change only through `decide`.
 */
export function useFeed(filter: FeedFilter, openId: string | null) {
  const [feed, setFeed] = useState<Feed>({ status: 'loading', items: [], stale: false, next: null });
  const [views, setViews] = useState(new Map<string, ItemView>());
  const loaded = useRef(PAGE);
  const generation = useRef(0);
  const keep = useRef(openId);
  keep.current = openId;

  const refresh = useCallback(async () => {
    const mine = generation.current;
    try {
      const { items, next } = await readWindow(filter, loaded.current);
      if (mine !== generation.current) return;
      setFeed(prev => {
        const open = prev.items.findIndex(item => item.itemId === keep.current);
        const merged = [...items];
        if (open >= 0 && !items.some(item => item.itemId === keep.current)) merged.splice(Math.min(open, merged.length), 0, prev.items[open]!);
        return { status: 'ready', items: merged, stale: false, next };
      });
    } catch {
      if (mine === generation.current) setFeed(prev => (prev.status === 'loading' ? { ...prev, status: 'failed' } : { ...prev, stale: true }));
    }
  }, [filter]);

  useEffect(() => {
    generation.current += 1;
    loaded.current = PAGE;
    setFeed({ status: 'loading', items: [], stale: false, next: null });
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => { void refresh().finally(() => { if (live) timer = setTimeout(tick, REFRESH_MS); }); };
    tick();
    return () => { live = false; clearTimeout(timer); };
  }, [refresh]);

  // Describe each item once; the views are kept across refreshes and filters.
  const asked = useRef(new Set<string>());
  const describe = useCallback((item: InboxItem, force = false) => {
    if (asked.current.has(item.itemId) && !force) return;
    asked.current.add(item.itemId);
    describeItem(item, bridge().proactive).then(
      view => setViews(prev => new Map(prev).set(item.itemId, view)),
      () => { asked.current.delete(item.itemId); setViews(prev => (prev.has(item.itemId) ? prev : new Map(prev).set(item.itemId, unavailableView(item)))); },
    );
  }, []);
  useEffect(() => { feed.items.forEach(item => describe(item)); }, [feed.items, describe]);

  const loadMore = useCallback(async () => {
    if (!feed.next) return;
    const mine = generation.current;
    try {
      const { items, next } = await readWindow(filter, 1, feed.next);
      if (mine !== generation.current) return;
      setFeed(prev => {
        const seen = new Set(prev.items.map(item => item.itemId));
        const all = [...prev.items, ...items.filter(item => !seen.has(item.itemId))];
        loaded.current = Math.max(PAGE, all.length);
        return { ...prev, items: all, next };
      });
    } catch { toast.error('没能读取更早的动态，请重试。'); }
  }, [feed.next, filter]);

  /** Read and hidden are the owner's explicit, idempotent desired state for one item. */
  const decide = useCallback(async (item: InboxItem, change: Partial<Pick<InboxItem, 'read' | 'hidden'>>) => {
    try {
      const saved = await bridge().proactive.decideInbox({ itemId: item.itemId, read: change.read ?? item.read, hidden: change.hidden ?? item.hidden });
      // An item that left the filter goes at once, unless the owner still has it open.
      const stays = matches(filter, saved) || saved.itemId === keep.current;
      setFeed(prev => ({ ...prev, items: prev.items.flatMap(entry => (entry.itemId !== saved.itemId ? [entry] : stays ? [saved] : [])) }));
      return true;
    } catch {
      toast.error('没能保存这条动态的状态，请重试。');
      return false;
    }
  }, [filter]);

  return { feed, views, refresh, loadMore, decide, redescribe: (item: InboxItem) => describe(item, true) };
}
