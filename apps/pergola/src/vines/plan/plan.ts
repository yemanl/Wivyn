import { PlanArgumentsSchema, type PlanArguments, type PlanState } from '@wivyn/accord';
import type { ToolItem } from '@/trace/describe';
import type { TurnStatus } from '../types';

/** What the owner sends when they start a plan. */
export const START_MESSAGE = '按计划执行';

/** A `plan_ready` call's plan and steps; null while its arguments stream in, or when they are not a plan. */
export const planOf = (item: ToolItem): PlanArguments | null => PlanArgumentsSchema.safeParse(item.arguments).data ?? null;

/** The owner can start this plan: the conversation still plans, this is the plan handed in last, and its turn is over. */
export const startable = (state: PlanState | null, item: ToolItem, turn: TurnStatus) =>
  state !== null && state.on && state.ready === item.callId && item.status === 'done' && turn !== null && turn !== 'pending';

/** Why turning planning on or off did not happen. */
export const noticeOf = (error: unknown) =>
  error instanceof Error && error.message === 'conversation_busy' ? 'Wivyn 还在回答，这一轮结束后再切换。' : '没能切换规划，可以再试一次。';
