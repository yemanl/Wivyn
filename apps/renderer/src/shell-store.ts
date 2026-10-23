import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 360;
export const SIDEBAR_DEFAULT = 240;
type Panel = 'memories' | 'capabilities' | 'proactive' | null;
interface ShellState {
  panel: Panel;
  sidebarWidth: number;
  /** The header launcher asks the transcript to open Find; the transcript reports whether it is open. */
  findRequests: number;
  findOpen: boolean;
  requestFind(): void;
  setFindOpen(open: boolean): void;
  setPanel(panel: Panel): void;
  setSidebarWidth(width: number): void;
}

// Only a layout preference reaches disk. Engine state, drafts and panel contexts stay with their existing owners.
export const useShellStore = create<ShellState>()(persist(set => ({
  panel: null,
  sidebarWidth: SIDEBAR_DEFAULT,
  findRequests: 0,
  findOpen: false,
  requestFind: () => set(state => ({ findRequests: state.findRequests + 1 })),
  setFindOpen: findOpen => set({ findOpen }),
  setPanel: panel => set({ panel }),
  setSidebarWidth: width => {
    if (Number.isFinite(width)) set({ sidebarWidth: Math.round(Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, width))) });
  },
}), {
  name: 'wivyn-desktop-layout',
  storage: createJSONStorage(() => ({
    getItem: key => { try { return localStorage.getItem(key); } catch { return null; } },
    setItem: (key, value) => { try { localStorage.setItem(key, value); } catch { /* Layout remains usable without storage. */ } },
    removeItem: key => { try { localStorage.removeItem(key); } catch { /* Layout remains usable without storage. */ } },
  })),
  partialize: state => ({ sidebarWidth: state.sidebarWidth }),
  merge: (saved, current) => {
    const width = saved && typeof saved === 'object' && 'sidebarWidth' in saved ? saved.sidebarWidth : undefined;
    return { ...current, sidebarWidth: typeof width === 'number' && Number.isFinite(width)
      ? Math.round(Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, width))) : SIDEBAR_DEFAULT };
  },
}));
