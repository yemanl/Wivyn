import { z } from 'zod';
import { OccurrenceSchema } from './routines.js';
import { ProactiveErrorSchema } from './task-lifecycle.js';

export const MAX_OCCURRENCE_BYTES = 4_096;
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
export const OccurrenceGetInputSchema = z.strictObject({ conversationId: z.uuid(), routineId: z.uuid(), occurrenceId: z.uuid() });
export const OccurrenceGetRequestSchema = z.strictObject({ schemaVersion: z.literal(13), id: z.uuid(), operation: z.literal('occurrence_get'), input: OccurrenceGetInputSchema,
}).refine(value => bytes(value) <= MAX_OCCURRENCE_BYTES);
export const OccurrenceGetValueSchema = z.strictObject({ conversationId: z.uuid(), occurrence: OccurrenceSchema });
export const OccurrenceGetReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ schemaVersion: z.literal(13), id: z.uuid(), kind: z.literal('occurrence_get'), value: OccurrenceGetValueSchema }),
  z.strictObject({ schemaVersion: z.literal(13), id: z.uuid(), kind: z.literal('error'), code: ProactiveErrorSchema }),
]).refine(value => bytes(value) <= MAX_OCCURRENCE_BYTES);
export type OccurrenceGetInput = z.infer<typeof OccurrenceGetInputSchema>;
export type OccurrenceGetRequest = z.infer<typeof OccurrenceGetRequestSchema>;
export type OccurrenceGetValue = z.infer<typeof OccurrenceGetValueSchema>;
export type OccurrenceGetReply = z.infer<typeof OccurrenceGetReplySchema>;
export function validateOccurrenceGetReply(raw: unknown, request: OccurrenceGetRequest): OccurrenceGetReply {
  if (bytes(raw) > MAX_OCCURRENCE_BYTES) throw new Error('runtime_unavailable');
  const reply = OccurrenceGetReplySchema.parse(raw);
  if (reply.id !== request.id || reply.kind !== 'error' && (reply.value.conversationId !== request.input.conversationId || reply.value.occurrence.routineId !== request.input.routineId || reply.value.occurrence.occurrenceId !== request.input.occurrenceId)) throw new Error('runtime_unavailable');
  return reply;
}
