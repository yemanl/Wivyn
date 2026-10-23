import type { Routine } from '@wivyn/contracts';
import { create } from 'zustand';
import { draftOf, type RoutineEditDraft } from './routine-edit';

export type RoutineEditPhase = 'idle' | 'submitting' | 'lost' | 'conflict';

type RoutineEditState = {
  /** The one editing attempt of this window; survives page switches and row collapses. */
  draft: RoutineEditDraft | null;
  phase: RoutineEditPhase;
  problem: string | null;
  open: (routine: Routine) => void;
  close: () => void;
  change: (patch: Partial<Omit<RoutineEditDraft, 'attempt' | 'routineId' | 'conversationId' | 'expectedRevision'>>) => void;
  setPhase: (phase: RoutineEditPhase) => void;
  setProblem: (problem: string | null) => void;
  /** Continues a conflicted edit against the revision now saved in the Engine. */
  retarget: (expectedRevision: number) => void;
};

/** UI state only; the Engine keeps the authoritative plan. */
export const useRoutineEdit = create<RoutineEditState>()(set => ({
  draft: null, phase: 'idle', problem: null,
  open: routine => set({ draft: draftOf(routine, crypto.randomUUID()), phase: 'idle', problem: null }),
  close: () => set({ draft: null, phase: 'idle', problem: null }),
  change: patch => set(state => ({ draft: state.draft ? { ...state.draft, ...patch } : null, problem: null })),
  setPhase: phase => set({ phase }),
  setProblem: problem => set({ problem }),
  retarget: expectedRevision => set(state => ({ draft: state.draft ? { ...state.draft, expectedRevision } : null, phase: 'idle', problem: null })),
}));
