import { z } from 'zod';
import { ActivityEventSchema, ACTIVITY_LIMITS } from './activity.js';

export const MAX_CAPABILITY_BYTES = 16_000_000;
const envelope = { schemaVersion: z.literal(5), id: z.uuid() };
const conversation = z.strictObject({ conversationId: z.uuid() });
const attachment = z.strictObject({ streamId: z.uuid() });
export const CapabilityRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ ...envelope, operation: z.literal('activity_attach'), input: conversation }),
  z.strictObject({ ...envelope, operation: z.literal('activity_poll'), input: attachment }),
  z.strictObject({ ...envelope, operation: z.literal('activity_detach'), input: attachment }),
]);
export const CapabilityReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...envelope, kind: z.literal('activity_attach'), value: z.strictObject({ streamId: z.uuid() }) }),
  z.strictObject({ ...envelope, kind: z.literal('activity_poll'), value: z.array(ActivityEventSchema).max(ACTIVITY_LIMITS.bufferedEvents) }),
  z.strictObject({ ...envelope, kind: z.literal('activity_detach'), value: z.null() }),
  z.strictObject({ ...envelope, kind: z.literal('error'), code: z.enum(['invalid_request', 'capability_unavailable']) }),
]);
export type CapabilityRequest = z.infer<typeof CapabilityRequestSchema>;
export type CapabilityReply = z.infer<typeof CapabilityReplySchema>;
export interface CapabilityBridge {
  attach(conversationId: string): Promise<{ streamId: string }>;
  poll(streamId: string): Promise<z.infer<typeof ActivityEventSchema>[]>;
  detach(streamId: string): Promise<null>;
}
