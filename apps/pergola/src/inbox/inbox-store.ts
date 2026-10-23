import { create } from 'zustand';
import type { FeedFilter } from './use-feed';

type InboxView = {
  tab: 'feed' | 'tasks' | 'routines';
  filter: FeedFilter;
  /** The one open row of each tab; opening another closes it. */
  openItem: string | null;
  openRoutine: string | null;
  /** The open task row, by task id. */
  openTask: string | null;
  /** Proposals the owner ignored. The Engine has no record of that, so it lasts for this window. */
  setAside: ReadonlySet<string>;
  set: (change: Partial<Omit<InboxView, 'set'>>) => void;
};

/** Where the owner was in the Inbox, kept across page switches for this window. UI state only. */
export const useInboxView = create<InboxView>()(set => ({
  tab: 'feed', filter: 'all', openItem: null, openRoutine: null, openTask: null, setAside: new Set(),
  set: change => set(change),
}));
