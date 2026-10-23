import type { ExecutionBudget } from '@wivyn/contracts';

export const budgetLimits = {
  modelRequests: { min: 1, max: 32 },
  toolCalls: { min: 0, max: 128 },
  minutes: { min: 1, max: 60 },
} as const;

export const toBudget = ({ modelRequests, toolCalls, minutes }: { modelRequests: number; toolCalls: number; minutes: number }): ExecutionBudget =>
  ({ modelRequests, toolCalls, durationMs: minutes * 60_000 });

export type Allowance = { modelRequests: number; toolCalls: number; minutes: number };
