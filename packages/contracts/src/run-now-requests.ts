import { z } from 'zod';
import { RoutineControlSchema, OccurrenceSchema, PublicTimeSchema } from './routines.js';
import { ProactiveErrorSchema } from './task-lifecycle.js';
import { serializedBytes } from './task-confirmations.js';
export const MAX_RUN_NOW_FILE_BYTES = 65_536;
export const MAX_RUN_NOW_CUSTODY_BYTES = 32_768;
export const MAX_RUN_NOW_COMPARE_BYTES = 4_096;
export const RunNowInputSchema = RoutineControlSchema.extend({ conversationId: z.uuid() });
export type RunNowInput = z.infer<typeof RunNowInputSchema>;
export const RunNowEntrySchema = z.strictObject({ input: RunNowInputSchema, capturedAt: PublicTimeSchema });
export type RunNowEntry = z.infer<typeof RunNowEntrySchema>;
export const RunNowSummariesSchema = z.array(RunNowEntrySchema).max(64).superRefine((entries, ctx) => {
  for (const key of ['routineId', 'requestId'] as const) if (new Set(entries.map(e => e.input[key])).size !== entries.length) ctx.addIssue({ code: 'custom', message: 'Duplicate request' });
});
export const RunNowJournalSchema = z.strictObject({ schemaVersion: z.literal(1), entries: RunNowSummariesSchema }).refine(v => serializedBytes(v) <= MAX_RUN_NOW_FILE_BYTES);
export const RunNowComparisonSchema = z.discriminatedUnion('disposition', [
  z.strictObject({ input: RunNowInputSchema, disposition: z.literal('accepted'), acknowledgement: OccurrenceSchema }),
  z.strictObject({ input: RunNowInputSchema, disposition: z.literal('absent') }),
]).refine(v => v.disposition === 'absent' || v.acknowledgement.routineId === v.input.routineId && v.acknowledgement.revision === v.input.expectedRevision && v.acknowledgement.kind === 'run_now' && v.acknowledgement.status === 'reserved' && v.acknowledgement.taskId === null && v.acknowledgement.reason === 'none');
export type RunNowComparison = z.infer<typeof RunNowComparisonSchema>;
const base = { schemaVersion: z.literal(14), id: z.uuid() };
export const RunNowCompareRequestSchema = z.strictObject({ ...base, operation: z.literal('run_now_compare'), input: RunNowInputSchema }).refine(v => serializedBytes(v) <= MAX_RUN_NOW_COMPARE_BYTES);
export const RunNowCompareReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...base, kind: z.literal('run_now_compare'), value: RunNowComparisonSchema }),
  z.strictObject({ ...base, kind: z.literal('error'), code: ProactiveErrorSchema }),
]).refine(v => serializedBytes(v) <= MAX_RUN_NOW_COMPARE_BYTES);
export const sameRunNowInput = (a: RunNowInput, b: RunNowInput) => a.conversationId === b.conversationId && a.routineId === b.routineId && a.expectedRevision === b.expectedRevision && a.requestId === b.requestId;
export function validateRunNowCompareReply(raw: unknown, request: z.infer<typeof RunNowCompareRequestSchema>) {
  const reply = RunNowCompareReplySchema.parse(raw);
  if (reply.id !== request.id || reply.kind !== 'error' && !sameRunNowInput(reply.value.input, request.input)) throw new Error('runtime_unavailable');
  return reply;
}
export const RunNowPreflightSchema = z.strictObject({ input: RunNowInputSchema, code: z.literal('run_now_full'), admission: z.literal('not_attempted'), persisted: z.literal(false) });
export const RunNowCaptureResultSchema = z.union([OccurrenceSchema, RunNowPreflightSchema]);
export const RunNowCustodyRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ ...base, operation: z.literal('capture'), input: RunNowInputSchema }),
  z.strictObject({ ...base, operation: z.literal('summaries'), input: z.strictObject({}) }),
  ...(['read', 'reconcile', 'retry', 'release'] as const).map(operation => z.strictObject({ ...base, operation: z.literal(operation), input: RunNowInputSchema })),
  z.strictObject({ ...base, operation: z.literal('acknowledge'), input: RunNowComparisonSchema }),
  // Receiver-side acknowledgement of a legacy v7 reply: the sender only calls this
  // after it received the exact occurrence acknowledgement, so custody can be
  // retired without losing a committed request whose reply never arrived.
  z.strictObject({ ...base, operation: z.literal('legacy_ack'), input: RunNowInputSchema.extend({ occurrenceId: z.uuid() }) }),
]).refine(v => serializedBytes(v) <= MAX_RUN_NOW_CUSTODY_BYTES);
export const RunNowCustodyErrorSchema = z.enum(['run_now_conflict', 'run_now_unavailable', 'run_now_uncertain', ...ProactiveErrorSchema.options]);
export const RunNowCustodyReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...base, kind: z.literal('capture'), value: RunNowCaptureResultSchema }),
  z.strictObject({ ...base, kind: z.literal('summaries'), value: RunNowSummariesSchema }),
  z.strictObject({ ...base, kind: z.literal('read'), value: RunNowEntrySchema }),
  ...(['reconcile', 'retry'] as const).map(kind => z.strictObject({ ...base, kind: z.literal(kind), value: RunNowComparisonSchema })),
  ...(['acknowledge', 'release', 'legacy_ack'] as const).map(kind => z.strictObject({ ...base, kind: z.literal(kind), value: z.null() })),
  z.strictObject({ ...base, kind: z.literal('error'), code: RunNowCustodyErrorSchema }),
]).refine(v => serializedBytes(v) <= MAX_RUN_NOW_CUSTODY_BYTES);
export function validateRunNowCustodyReply(raw: unknown, request: z.infer<typeof RunNowCustodyRequestSchema>) {
  const reply = RunNowCustodyReplySchema.parse(raw);
  if (reply.id !== request.id || reply.kind !== 'error' && reply.kind !== request.operation) throw new Error('runtime_unavailable');
  if (reply.kind === 'read' && request.operation === 'read' && !sameRunNowInput(reply.value.input, request.input)) throw new Error('runtime_unavailable');
  if ((reply.kind === 'reconcile' || reply.kind === 'retry') && (request.operation === 'reconcile' || request.operation === 'retry') && !sameRunNowInput(reply.value.input, request.input)) throw new Error('runtime_unavailable');
  if (reply.kind === 'capture' && request.operation === 'capture') {
    const v = reply.value;
    if ('admission' in v ? !sameRunNowInput(v.input, request.input) : v.routineId !== request.input.routineId || v.revision !== request.input.expectedRevision || v.kind !== 'run_now') throw new Error('runtime_unavailable');
  }
  return reply;
}
export interface RunNowCustodyClient {
  capture(input: RunNowInput): Promise<z.infer<typeof OccurrenceSchema>>;
  summaries(): Promise<RunNowEntry[]>;
  read(input: RunNowInput): Promise<RunNowEntry>;
  reconcile(input: RunNowInput): Promise<RunNowComparison>;
  retry(input: RunNowInput): Promise<RunNowComparison>;
  acknowledge(input: RunNowComparison): Promise<void>;
  release(input: RunNowInput): Promise<void>;
  /** Receiver-side retirement of a legacy v7 reply after it was actually delivered. */
  legacyAck(input: RunNowInput & { occurrenceId: string }): Promise<void>;
}
