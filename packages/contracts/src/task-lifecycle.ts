import { z } from 'zod';
import { TaskBindingSchema, TaskCreateSchema, TaskViewSchema, TaskStatusSchema } from './tasks.js';
import { ExecutionBudgetSchema, PublicTimeSchema } from './routines.js';

export const PageCursorSchema = z.string().min(1).max(512);
export const PageInputSchema = z.strictObject({ cursor: PageCursorSchema.optional(), limit: z.number().int().min(1).max(32).default(16) });
export const TaskPageInputSchema = PageInputSchema.extend({ conversationId: z.uuid(), archived: z.boolean().default(false) });
export const ProactiveErrorSchema = z.enum([
  'invalid_input', 'not_found', 'conflict', 'capacity', 'policy_denied', 'runtime_unavailable',
  'corrupt_store', 'cursor_invalid', 'cursor_expired', 'proposal_expired', 'provider_unavailable',
  'connection_required', 'budget_exhausted', 'deadline_exceeded', 'not_stopped', 'upgrade_required',
]);
export const TaskSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('action'), proposalId: z.uuid() }),
  z.strictObject({ kind: z.literal('web'), label: z.string().min(1).max(120), url: z.url().max(2_048).refine(v => {
    const u = new URL(v); return ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password;
  }) }),
]);
export const TaskResultSchema = z.strictObject({
  resultId: z.uuid(), taskId: z.uuid(), conversationId: z.uuid(), requestId: z.uuid(),
  routineId: z.uuid().nullable(), occurrenceId: z.uuid().nullable(),
  answer: z.string().max(16_000), committedAt: PublicTimeSchema.nullable(),
  sources: z.array(TaskSourceSchema).max(32), sourcesKnown: z.boolean(),
}).refine(v => v.sourcesKnown || v.sources.length === 0)
  .refine(v => (v.routineId === null) === (v.occurrenceId === null));
const lifecycleMetadata = {
  resultId: z.uuid().nullable(), archived: z.boolean(),
  attentionClosedAt: PublicTimeSchema.nullable(), retryOf: z.uuid().nullable(),
  createdAt: PublicTimeSchema.nullable(), settledAt: PublicTimeSchema.nullable(),
  execution: z.strictObject({
    scope: z.enum(['since_admission', 'since_upgrade']), startsAt: PublicTimeSchema,
    limit: ExecutionBudgetSchema, modelRequests: z.number().int().min(0).max(32),
    toolCalls: z.number().int().min(0).max(128), deadline: PublicTimeSchema, stopped: z.boolean(),
  }).refine(v => v.modelRequests <= v.limit.modelRequests && v.toolCalls <= v.limit.toolCalls).nullable(),
};
export const TaskLifecycleSchema = z.strictObject({ task: TaskViewSchema, ...lifecycleMetadata })
  .refine(v => v.task.status === 'needs_attention' || v.attentionClosedAt === null)
  .refine(v => (v.task.status === 'completed') === (v.resultId !== null));
/** History pages never carry full instructions or answers; fetch those by public binding/result ID. */
export const TaskSummarySchema = z.strictObject({
  taskId: z.uuid(), conversationId: z.uuid(), requestId: z.uuid(),
  status: TaskStatusSchema, cancelRequested: z.boolean(), reason: TaskViewSchema.shape.reason,
  preview: z.string().max(240).refine(value => value.length <= 240, 'At most 240 UTF-16 units'), ...lifecycleMetadata,
}).refine(v => v.status === 'needs_attention' || v.attentionClosedAt === null)
  .refine(v => (v.status === 'completed') === (v.resultId !== null));
export const TaskAdmissionSchema = TaskCreateSchema.extend({
  budget: ExecutionBudgetSchema, retryOf: z.uuid().nullable(),
});
export const TaskArchiveSchema = TaskBindingSchema.extend({ archived: z.boolean() });
export const TaskAttentionSchema = TaskBindingSchema.extend({ requestId: z.uuid() });
export const ResultReferenceSchema = z.strictObject({ resultId: z.uuid(), conversationId: z.uuid(), requestId: z.uuid() });
export function pageSchema<T extends z.ZodType>(item: T) {
  return z.strictObject({ items: z.array(item).max(32), next: PageCursorSchema.nullable() });
}
export type PublicPage<T> = { items: T[]; next: string | null };
export type TaskSummary = z.infer<typeof TaskSummarySchema>;
export type TaskPageInput = z.input<typeof TaskPageInputSchema>;
export type TaskLifecycle = z.infer<typeof TaskLifecycleSchema>;
export type TaskResult = z.infer<typeof TaskResultSchema>;
export type ProactiveError = z.infer<typeof ProactiveErrorSchema>;
