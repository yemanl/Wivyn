import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** `'conversation'`, or the id of a page a Vine registered. */
export type WorkspacePage = string;
/** `section` is a registered settings section's id. */
export type ShellMode = { kind: 'workspace' } | { kind: 'settings'; section: string; returnPage: WorkspacePage };
type ShellState = {
  page: WorkspacePage;
  mode: ShellMode;
  sidebarOpen: boolean;
  /** The Vine panel open beside the conversation, by id. */
  panel: string | null;
  go: (page: WorkspacePage) => void;
  openSettings: (section: string) => void;
  settingsSection: (section: string) => void;
  returnToWorkspace: () => void;
  setSidebarOpen: (open: boolean) => void;
  /** Open the panel, or close it when it is the one open. */
  togglePanel: (panel: string) => void;
  openPanel: (panel: string) => void;
};

export const useShell = create<ShellState>()(persist(
  set => ({
    page: 'conversation', mode: { kind: 'workspace' }, sidebarOpen: true, panel: null,
    go: page => set({ page, mode: { kind: 'workspace' } }),
    openSettings: section => set(state => ({ mode: { kind: 'settings', section, returnPage: state.page } })),
    settingsSection: section => set(state => state.mode.kind === 'settings' ? { mode: { ...state.mode, section } } : {}),
    returnToWorkspace: () => set(state => state.mode.kind === 'settings' ? { page: state.mode.returnPage, mode: { kind: 'workspace' } } : {}),
    setSidebarOpen: sidebarOpen => set({ sidebarOpen }),
    togglePanel: panel => set(state => ({ panel: state.panel === panel ? null : panel })),
    openPanel: panel => set({ panel }),
  }),
  { name: 'wivyn.shell', partialize: state => ({ sidebarOpen: state.sidebarOpen, panel: state.panel }) },
));
