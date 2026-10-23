import { DEFAULT_EXECUTION_BUDGET, type ReviewedTaskAdmission } from '@wivyn/contracts';
import { create } from 'zustand';

export type TaskDraft = {
  conversationId: string;
  content: string;
  capabilityIds: string[];
  modelRequests: number;
  toolCalls: number;
  minutes: number;
  /** Set for a new attempt of a stopped task; its instruction is then fixed. */
  retryOf: string | null;
};

type TasksView = {
  archived: boolean;
  draft: TaskDraft | null;
  /** The frozen admission shown for confirmation. Kept until it is settled, so a resend is identical. */
  review: ReviewedTaskAdmission | null;
  problem: string | null;
  set: (change: Partial<Omit<TasksView, 'set'>>) => void;
};

export const newDraft = (conversationId: string, from?: { content: string; retryOf: string }): TaskDraft => ({
  conversationId, content: from?.content ?? '', capabilityIds: [], retryOf: from?.retryOf ?? null,
  modelRequests: DEFAULT_EXECUTION_BUDGET.modelRequests, toolCalls: DEFAULT_EXECUTION_BUDGET.toolCalls,
  minutes: DEFAULT_EXECUTION_BUDGET.durationMs / 60_000,
});

/** The Tasks tab's UI state, kept across page switches for this window. Engine data never lives here. */
export const useTasksView = create<TasksView>()(set => ({
  archived: false, draft: null, review: null, problem: null,
  set: change => set(change),
}));
