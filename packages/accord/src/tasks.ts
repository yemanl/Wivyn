import { z } from 'zod';

export const TASK_LIMITS = { records: 64, active: 4, content: 8_000, answer: 16_000, tools: 32, nativeTasks: 512 } as const;
export const TaskCreateSchema = z.strictObject({
  taskId: z.uuid(), conversationId: z.uuid(), requestId: z.uuid(),
  content: z.string().trim().min(1).max(TASK_LIMITS.content),
});
export type TaskCreate = z.infer<typeof TaskCreateSchema>;
export const TaskBindingSchema = TaskCreateSchema.pick({ taskId: true, conversationId: true });
export type TaskBinding = z.infer<typeof TaskBindingSchema>;
export const TaskStatusSchema = z.enum(['queued', 'running', 'completed', 'failed', 'cancelled', 'needs_attention']);
export const TaskViewSchema = TaskCreateSchema.extend({
  schemaVersion: z.literal(1), status: TaskStatusSchema, cancelRequested: z.boolean(),
  reason: z.enum(['none', 'provider_unavailable', 'policy_denied', 'native_failed', 'uncertain_effect', 'result_unavailable']),
  answer: z.string().max(TASK_LIMITS.answer).nullable(),
}).refine(v => (v.status === 'completed') === (v.answer !== null), 'Only completed tasks carry a committed answer');
export type TaskView = z.infer<typeof TaskViewSchema>;
export const TaskListSchema = z.array(TaskViewSchema).max(TASK_LIMITS.records);
export const TaskErrorCodeSchema = z.enum(['invalid_input', 'not_found', 'conflict', 'capacity', 'policy_denied', 'corrupt_registry', 'runtime_unavailable']);
export type TaskErrorCode = z.infer<typeof TaskErrorCodeSchema>;
/** Trusted private owner surface. No model tool, native identity, transport or database API. */
export interface BackgroundTaskClient {
  create(input: TaskCreate): Promise<TaskView>;
  list(conversationId: string): Promise<TaskView[]>;
  get(binding: TaskBinding): Promise<TaskView>;
  cancel(binding: TaskBinding): Promise<TaskView>;
}
