import { TaskArgumentsSchema, TaskDetailsSchema, type TaskKind, type TranscriptItem } from '@wivyn/accord';
import type { ToolItem } from '@/trace/describe';

type Step = Extract<TranscriptItem, { type: 'tool' | 'reasoning' }>;

/** What a `task` call asked for; null while its arguments are still arriving. */
export function taskOf(item: ToolItem) {
  const parsed = TaskArgumentsSchema.safeParse(item.arguments);
  return parsed.success ? parsed.data : null;
}

/** The subagent's conversation and kind, recorded as soon as the call has started it. */
export function childOf(item: ToolItem): { conversationId: string; kind: TaskKind } | null {
  const parsed = TaskDetailsSchema.safeParse(item.details);
  return parsed.success ? parsed.data : null;
}

/** A subagent's work as the card lists it: its thinking and tool calls. The card shows its prompt and answer from the call itself. */
export const stepsOf = (items: readonly TranscriptItem[]): Step[] => items.filter((item): item is Step => item.type === 'tool' || item.type === 'reasoning');

/** The step a subagent is on: its last tool call while that call works. */
export const currentOf = (steps: readonly Step[]) => {
  const last = steps.at(-1);
  return last?.type === 'tool' && (last.status === 'running' || last.status === 'pending') ? last : undefined;
};
