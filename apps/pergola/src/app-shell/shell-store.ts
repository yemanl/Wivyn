import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type Page = 'conversation' | 'inbox' | 'memories' | 'settings';

type ShellState = {
  page: Page;
  sidebarOpen: boolean;
  go: (page: Page) => void;
  setSidebarOpen: (open: boolean) => void;
};

/** UI-only state of the window. Engine data never lives here. Only the sidebar state survives a restart. */
export const useShell = create<ShellState>()(persist(
  set => ({
    page: 'conversation',
    sidebarOpen: true,
    go: page => set({ page }),
    setSidebarOpen: sidebarOpen => set({ sidebarOpen }),
  }),
  { name: 'wivyn.shell', partialize: state => ({ sidebarOpen: state.sidebarOpen }) },
));
