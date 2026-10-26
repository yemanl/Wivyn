import { create } from 'zustand';
import { persist } from 'zustand/middleware';

type TabsState = {
  /** Open conversations, left to right. The Engine's selected conversation is the active tab. */
  ids: string[];
  /**
   * Shows `id` as the active tab. An open tab is only focused; otherwise the conversation takes over the active tab
   * `from`, or opens beside it when `newTab` (⌘-click, the + button, a new conversation).
   */
  show: (id: string, from: string | null, newTab: boolean) => void;
  close: (id: string) => void;
  /** Drops tabs whose conversation is gone or archived, and makes sure the selected one has a tab. */
  reconcile: (live: ReadonlySet<string>, selected: string | null) => void;
};

export const useTabs = create<TabsState>()(persist(
  set => ({
    ids: [],
    show: (id, from, newTab) => set(({ ids }) => {
      if (ids.includes(id)) return {};
      const at = from === null ? -1 : ids.indexOf(from);
      if (at === -1) return { ids: [...ids, id] };
      return { ids: newTab ? [...ids.slice(0, at + 1), id, ...ids.slice(at + 1)] : ids.map(item => item === from ? id : item) };
    }),
    close: id => set(({ ids }) => ({ ids: ids.filter(item => item !== id) })),
    reconcile: (live, selected) => set(({ ids }) => {
      const kept = ids.filter(id => live.has(id));
      if (selected !== null && live.has(selected) && !kept.includes(selected)) kept.push(selected);
      return kept.length === ids.length && kept.every((id, index) => id === ids[index]) ? {} : { ids: kept };
    }),
  }),
  { name: 'wivyn.tabs', partialize: state => ({ ids: state.ids }) },
));

/** The tab to land on when `id` closes: its right neighbour, else its left. */
export function neighbourOf(ids: readonly string[], id: string) {
  const at = ids.indexOf(id);
  return ids[at + 1] ?? ids[at - 1] ?? null;
}
