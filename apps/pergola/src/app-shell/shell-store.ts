import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type WorkspacePage = 'conversation' | 'inbox' | 'memories';
export type SettingsSection = 'model' | 'appearance' | 'vines' | 'graft' | 'archive' | 'about';
export type ShellMode = { kind: 'workspace' } | { kind: 'settings'; section: SettingsSection; returnPage: WorkspacePage };
type ShellState = {
  page: WorkspacePage;
  mode: ShellMode;
  sidebarOpen: boolean;
  go: (page: WorkspacePage) => void;
  openSettings: () => void;
  settingsSection: (section: SettingsSection) => void;
  returnToWorkspace: () => void;
  setSidebarOpen: (open: boolean) => void;
};

export const useShell = create<ShellState>()(persist(
  set => ({
    page: 'conversation', mode: { kind: 'workspace' }, sidebarOpen: true,
    go: page => set({ page, mode: { kind: 'workspace' } }),
    openSettings: () => set(state => ({ mode: { kind: 'settings', section: 'model', returnPage: state.page } })),
    settingsSection: section => set(state => state.mode.kind === 'settings' ? { mode: { ...state.mode, section } } : {}),
    returnToWorkspace: () => set(state => state.mode.kind === 'settings' ? { page: state.mode.returnPage, mode: { kind: 'workspace' } } : {}),
    setSidebarOpen: sidebarOpen => set({ sidebarOpen }),
  }),
  { name: 'wivyn.shell', partialize: state => ({ sidebarOpen: state.sidebarOpen }) },
));
