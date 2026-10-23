import { create } from 'zustand';

export type SettingsTab = 'skills' | 'mcp' | 'web' | 'background' | 'about';

type SettingsView = {
  tab: SettingsTab;
  /** The open row, keyed by kind and id, e.g. `skill/<id>` or `tool/<server>/<tool>`. */
  open: Set<string>;
  /** Skill names whose file changed while this window was open; cleared when the owner turns one on again. */
  replaced: Set<string>;
  setTab: (tab: SettingsTab) => void;
  toggle: (key: string, open: boolean) => void;
  setReplaced: (replaced: Set<string>) => void;
};

/** Where the owner was on the Settings page, kept across page switches. UI state only. */
export const useSettingsView = create<SettingsView>()(set => ({
  tab: 'skills', open: new Set(), replaced: new Set(),
  setTab: tab => set({ tab }),
  toggle: (key, open) => set(state => {
    const next = new Set(state.open);
    if (open) next.add(key); else next.delete(key);
    return { open: next };
  }),
  setReplaced: replaced => set({ replaced }),
}));
