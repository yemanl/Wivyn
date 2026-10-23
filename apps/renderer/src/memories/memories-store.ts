import type { MemoryCategory, MemoryRecord } from '@wivyn/contracts';
import { create } from 'zustand';
import type { MemoryWrite } from './memory-writes';

export type Draft = {
  /** The new memory's id, drawn once, or the edited memory's. */
  id: string;
  /** The version being edited; null for a new memory. */
  base: MemoryRecord | null;
  text: string;
  category: MemoryCategory;
  project: string | null;
  /** The write whose reply was lost. While set the draft is locked, so a retry is the same request. */
  unconfirmed: MemoryWrite | null;
  /** The Engine holds another version than `base`. */
  conflict: { current: MemoryRecord | null } | null;
};

type MemoriesView = {
  query: string;
  category: MemoryCategory | 'all';
  openId: string | null;
  draft: Draft | null;
  set: (change: Partial<Omit<MemoriesView, 'set'>>) => void;
};

/** Where the owner was on the Memories page, and an unsaved draft, kept across page switches. UI state only. */
export const useMemoriesView = create<MemoriesView>()(set => ({
  query: '', category: 'all', openId: null, draft: null,
  set: change => set(change),
}));

export const newDraft = (): Draft => ({
  id: crypto.randomUUID(), base: null, text: '', category: 'preference', project: null, unconfirmed: null, conflict: null,
});

export const editDraft = (record: MemoryRecord): Draft => ({
  id: record.id, base: record, text: record.text, category: record.category,
  project: record.scope.kind === 'project' ? record.scope.projectKey : null, unconfirmed: null, conflict: null,
});
