import { z } from 'zod';
import { RoutineSchema } from './routines.js';
import { PageInputSchema, ProactiveErrorSchema, pageSchema } from './task-lifecycle.js';
import { MAX_PROACTIVE_REPLY_BYTES } from './proactive.js';

export const MAX_ROUTINE_FILTER_REQUEST_BYTES = 4_096;
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
export const RoutineFilteredInputSchema = PageInputSchema.extend({ activeOnly: z.boolean().default(false) });
export const RoutineFilteredRequestSchema = z.strictObject({ schemaVersion: z.literal(11), id: z.uuid(),
  operation: z.literal('routine_page_filtered'), input: RoutineFilteredInputSchema,
}).refine(value => bytes(value) <= MAX_ROUTINE_FILTER_REQUEST_BYTES);
export const RoutineFilteredPageSchema = pageSchema(RoutineSchema);
export const RoutineFilteredReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ schemaVersion: z.literal(11), id: z.uuid(), kind: z.literal('routine_page_filtered'), value: RoutineFilteredPageSchema }),
  z.strictObject({ schemaVersion: z.literal(11), id: z.uuid(), kind: z.literal('error'), code: ProactiveErrorSchema }),
]).refine(value => bytes(value) <= MAX_PROACTIVE_REPLY_BYTES);
export type RoutineFilteredRequest = z.infer<typeof RoutineFilteredRequestSchema>;
export type RoutineFilteredInput = z.input<typeof RoutineFilteredInputSchema>;
export type RoutineFilteredReply = z.infer<typeof RoutineFilteredReplySchema>;
export function validateRoutineFilteredReply(raw: unknown, request: RoutineFilteredRequest): RoutineFilteredReply {
  if (bytes(raw) > MAX_PROACTIVE_REPLY_BYTES) throw new Error('runtime_unavailable');
  const reply = RoutineFilteredReplySchema.parse(raw);
  if (reply.id !== request.id || reply.kind !== 'error' && (reply.value.items.length > request.input.limit || reply.value.items.some(item =>
    request.input.activeOnly && item.status !== 'active'))) throw new Error('runtime_unavailable');
  return reply;
}
