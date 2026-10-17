import { InboxFilteredPageSchema } from '@wivyn/contracts';
import type { InboxFilteredInput, InboxItem, PublicPage } from '@wivyn/contracts';

export type InboxPageState = {
  hidden: boolean; unreadOnly: boolean;
  status: 'idle' | 'loading' | 'ready' | 'unavailable';
  page: PublicPage<InboxItem> | null;
};
export const initialInboxPage: InboxPageState = { hidden: false, unreadOnly: false, status: 'idle', page: null };
/** Owns only page reads. Selection and uncertain desired-state writes have separate lifetimes. */
export function createInboxPages(read: (input: InboxFilteredInput) => Promise<unknown>, publish: (value: InboxPageState) => void) {
  let state = initialInboxPage, generation = 0, alive = true;
  function update(value: InboxPageState) { state = value; if (alive) publish(state); }
  async function load(cursor?: string) {
    if (!alive) return;
    const version = ++generation;
    const { hidden, unreadOnly } = state;
    update({ ...state, status: 'loading' });
    try {
      const raw = await read({ hidden, unreadOnly, limit: 16, ...(cursor ? { cursor } : {}) });
      if (!alive || version !== generation) return;
      // Revalidate even if a test/client bypasses preload. Only matching rows may be presented.
      const page = InboxFilteredPageSchema.parse(raw);
      if (page.items.length > 16 || page.items.some(item => item.hidden !== hidden || unreadOnly && item.read)) throw new Error();
      update({ hidden, unreadOnly, page, status: 'ready' });
    } catch {
      if (alive && version === generation) update({ ...state, status: 'unavailable' });
    }
  }
  return {
    getSnapshot: () => state,
    activate() { alive = true; },
    dispose() { alive = false; generation++; },
    invalidateReads() { generation++; update({ ...state, status: state.page ? 'ready' : 'idle' }); },
    async filter(hidden: boolean, unreadOnly: boolean) {
      if (!alive) return;
      generation++; update({ hidden, unreadOnly, status: 'idle', page: null });
      await load();
    },
    refresh: () => load(),
    next() { return state.status === 'ready' && state.page?.next ? load(state.page.next) : Promise.resolve(); },
  };
}
