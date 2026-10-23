import { z } from 'zod';
import { InboxItemSchema } from './inbox.js';
import { PageInputSchema, ProactiveErrorSchema, pageSchema } from './task-lifecycle.js';
import { MAX_PROACTIVE_REPLY_BYTES } from './proactive.js';

export const MAX_INBOX_FILTER_REQUEST_BYTES = 4_096;
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
export const InboxFilteredInputSchema = PageInputSchema.extend({ hidden: z.boolean().default(false), unreadOnly: z.boolean().default(false) });
export const InboxFilteredRequestSchema = z.strictObject({ schemaVersion: z.literal(10), id: z.uuid(),
  operation: z.literal('inbox_page_filtered'), input: InboxFilteredInputSchema,
}).refine(value => bytes(value) <= MAX_INBOX_FILTER_REQUEST_BYTES);
export const InboxFilteredPageSchema = pageSchema(InboxItemSchema);
export const InboxFilteredReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ schemaVersion: z.literal(10), id: z.uuid(), kind: z.literal('inbox_page_filtered'), value: InboxFilteredPageSchema }),
  z.strictObject({ schemaVersion: z.literal(10), id: z.uuid(), kind: z.literal('error'), code: ProactiveErrorSchema }),
]).refine(value => bytes(value) <= MAX_PROACTIVE_REPLY_BYTES);
export type InboxFilteredRequest = z.infer<typeof InboxFilteredRequestSchema>;
export type InboxFilteredInput = z.input<typeof InboxFilteredInputSchema>;
export type InboxFilteredReply = z.infer<typeof InboxFilteredReplySchema>;
export function validateInboxFilteredReply(raw: unknown, request: InboxFilteredRequest): InboxFilteredReply {
  if (bytes(raw) > MAX_PROACTIVE_REPLY_BYTES) throw new Error('runtime_unavailable');
  const reply = InboxFilteredReplySchema.parse(raw);
  if (reply.id !== request.id || reply.kind !== 'error' && (reply.value.items.length > request.input.limit || reply.value.items.some(item =>
    item.hidden !== request.input.hidden || request.input.unreadOnly && item.read))) throw new Error('runtime_unavailable');
  return reply;
}
