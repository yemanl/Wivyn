import { z } from 'zod';
import { TaskAdmissionSchema, ProactiveErrorSchema, TaskSummarySchema } from './task-lifecycle.js';
import { CapabilitySelectionSchema } from './routines.js';
export const MAX_TASK_CONFIRMATION_FILE_BYTES = 4_194_304;
export const MAX_TASK_CONFIRMATION_REQUEST_BYTES = 64_000;
export const serializedBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
export const ReviewedTaskAdmissionSchema = TaskAdmissionSchema.extend({ capabilities: z.array(CapabilitySelectionSchema).max(64) });
export type ReviewedTaskAdmission = z.infer<typeof ReviewedTaskAdmissionSchema>;
export const TaskConfirmationBindingSchema = z.strictObject({ conversationId: z.uuid(), taskId: z.uuid(), requestId: z.uuid() });
export const TaskConfirmationSummariesSchema = z.array(TaskConfirmationBindingSchema).max(64);
export const TaskConfirmationJournalSchema = z.strictObject({ schemaVersion: z.literal(1), entries: z.array(ReviewedTaskAdmissionSchema).max(64) }).superRefine((v, ctx) => {
  for (const key of ['conversationId', 'taskId', 'requestId'] as const) if (new Set(v.entries.map(e => e[key])).size !== v.entries.length) ctx.addIssue({ code: 'custom', message: 'Duplicate confirmation binding' });
  if (serializedBytes(v) > MAX_TASK_CONFIRMATION_FILE_BYTES || v.entries.some(e => !fitsTaskConfirmation(e))) ctx.addIssue({ code: 'custom', message: 'Confirmation size exceeded' });
});
export function fitsTaskConfirmation(input: ReviewedTaskAdmission) {
  // Compare has the longer operation name, and covers the complete correlation envelope.
  return serializedBytes({ schemaVersion: 12, id: '00000000-0000-4000-8000-000000000000', operation: 'task_admission_compare', input }) <= MAX_TASK_CONFIRMATION_REQUEST_BYTES;
}
export const TaskAdmissionComparisonSchema = z.strictObject({ input: ReviewedTaskAdmissionSchema, disposition: z.enum(['matched', 'absent']) });
export type TaskAdmissionComparison = z.infer<typeof TaskAdmissionComparisonSchema>;
export const TaskAdmissionCompareRequestSchema = z.strictObject({ schemaVersion: z.literal(12), id: z.uuid(), operation: z.literal('task_admission_compare'), input: ReviewedTaskAdmissionSchema }).refine(v => serializedBytes(v) <= MAX_TASK_CONFIRMATION_REQUEST_BYTES);
export const TaskAdmissionCompareReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ schemaVersion: z.literal(12), id: z.uuid(), kind: z.literal('task_admission_compare'), value: TaskAdmissionComparisonSchema }),
  z.strictObject({ schemaVersion: z.literal(12), id: z.uuid(), kind: z.literal('error'), code: ProactiveErrorSchema }),
]).refine(v => serializedBytes(v) <= 131_072);
export function validateTaskAdmissionCompareReply(raw: unknown, request: z.infer<typeof TaskAdmissionCompareRequestSchema>) {
  const reply = TaskAdmissionCompareReplySchema.parse(raw);
  if (reply.id !== request.id || reply.kind !== 'error' && JSON.stringify(reply.value.input) !== JSON.stringify(request.input)) throw new Error('runtime_unavailable');
  return reply;
}
export interface TaskConfirmationClient {
  summaries(): Promise<z.infer<typeof TaskConfirmationSummariesSchema>>;
  read(input: z.infer<typeof TaskConfirmationBindingSchema>): Promise<ReviewedTaskAdmission>;
  reconcile(input: ReviewedTaskAdmission): Promise<TaskAdmissionComparison>;
  retry(input: ReviewedTaskAdmission): Promise<void>;
  acknowledge(input: TaskAdmissionComparison): Promise<void>;
  release(input: ReviewedTaskAdmission): Promise<void>;
}
const base = { schemaVersion: z.literal(12), id: z.uuid() };
// Main-only proof: this confirmation hit a definite bound before any save/forward.
export const TaskConfirmationPreflightSchema = z.strictObject({
  input: ReviewedTaskAdmissionSchema, code: z.literal('confirmation_full'),
  admission: z.literal('not_attempted'), persisted: z.literal(false),
});
export const TaskConfirmationAdmissionResultSchema = z.union([TaskSummarySchema, TaskConfirmationPreflightSchema]);
export function validateTaskConfirmationAdmissionResult(raw: unknown, input: ReviewedTaskAdmission) {
  const result = TaskConfirmationAdmissionResultSchema.parse(raw);
  if ('admission' in result ? JSON.stringify(result.input) !== JSON.stringify(ReviewedTaskAdmissionSchema.parse(input))
    : result.taskId !== input.taskId || result.conversationId !== input.conversationId || result.requestId !== input.requestId) throw new Error('runtime_unavailable');
  return result;
}
export const TaskCustodyRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ ...base, operation: z.literal('confirm'), input: ReviewedTaskAdmissionSchema }),
  z.strictObject({ ...base, operation: z.literal('summaries'), input: z.strictObject({}) }),
  z.strictObject({ ...base, operation: z.literal('read'), input: TaskConfirmationBindingSchema }),
  z.strictObject({ ...base, operation: z.literal('reconcile'), input: ReviewedTaskAdmissionSchema }),
  z.strictObject({ ...base, operation: z.literal('retry'), input: ReviewedTaskAdmissionSchema }),
  z.strictObject({ ...base, operation: z.literal('acknowledge'), input: TaskAdmissionComparisonSchema }),
  z.strictObject({ ...base, operation: z.literal('release'), input: ReviewedTaskAdmissionSchema }),
]).refine(v => serializedBytes(v) <= 131_072);
export const TaskCustodyErrorSchema = z.enum(['confirmation_full', 'confirmation_conflict', 'confirmation_unavailable', 'confirmation_uncertain', 'runtime_unavailable', 'policy_denied', 'capacity', 'not_found', 'conflict', 'corrupt_store', 'provider_unavailable', 'connection_required', 'deadline_exceeded', 'budget_exhausted', 'not_stopped']);
export const TaskCustodyReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...base, kind: z.literal('confirm'), value: TaskConfirmationAdmissionResultSchema }),
  z.strictObject({ ...base, kind: z.literal('summaries'), value: TaskConfirmationSummariesSchema }),
  z.strictObject({ ...base, kind: z.literal('read'), value: ReviewedTaskAdmissionSchema }),
  z.strictObject({ ...base, kind: z.literal('reconcile'), value: TaskAdmissionComparisonSchema }),
  z.strictObject({ ...base, kind: z.literal('retry'), value: z.null() }),
  z.strictObject({ ...base, kind: z.literal('acknowledge'), value: z.null() }),
  z.strictObject({ ...base, kind: z.literal('release'), value: z.null() }),
  z.strictObject({ ...base, kind: z.literal('error'), code: TaskCustodyErrorSchema }),
]).refine(v => serializedBytes(v) <= 131_072);
