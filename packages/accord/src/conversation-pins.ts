import { z } from 'zod';

export const MAX_CONVERSATION_PINS = 32;
export const MAX_PIN_BYTES = 4_096;
// Pin identities are public UUIDs, never native handles.
export const ConversationPinsSchema = z.strictObject({
  manualOrder: z.literal(true).optional(),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  conversationIds: z.array(z.uuid()).max(MAX_CONVERSATION_PINS),
}).superRefine((value, ctx) => {
  if (new Set(value.conversationIds).size !== value.conversationIds.length)
    ctx.addIssue({ code: 'custom', message: 'Duplicate pin identity' });
});
export const ConversationPinSetSchema = z.strictObject({ conversationId: z.uuid(), pinned: z.boolean() });
export const ConversationPinsReorderSchema = z.strictObject({
  expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  conversationIds: z.array(z.uuid()).max(MAX_CONVERSATION_PINS),
}).superRefine((value, ctx) => {
  if (new Set(value.conversationIds).size !== value.conversationIds.length)
    ctx.addIssue({ code: 'custom', message: 'Duplicate pin identity' });
});
export type ConversationPinsReorder = z.infer<typeof ConversationPinsReorderSchema>;
export type ConversationPins = z.infer<typeof ConversationPinsSchema>;
export type ConversationPinSet = z.infer<typeof ConversationPinSetSchema>;
export const ConversationPinsRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ schemaVersion: z.literal(8), id: z.uuid(), operation: z.literal('pins_read'), input: z.strictObject({}) }),
  z.strictObject({ schemaVersion: z.literal(8), id: z.uuid(), operation: z.literal('pins_set'), input: ConversationPinSetSchema }),
  z.strictObject({ schemaVersion: z.literal(8), id: z.uuid(), operation: z.literal('pins_reorder'), input: ConversationPinsReorderSchema }),
]);
export const PinErrorCodeSchema = z.enum(['invalid_request', 'unknown_conversation', 'capacity', 'pins_conflict', 'pins_unavailable', 'runtime_unavailable']);
export const ConversationPinsReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ schemaVersion: z.literal(8), id: z.uuid(), kind: z.literal('pins_read'), value: ConversationPinsSchema }),
  z.strictObject({ schemaVersion: z.literal(8), id: z.uuid(), kind: z.literal('pins_set'), value: ConversationPinsSchema }),
  z.strictObject({ schemaVersion: z.literal(8), id: z.uuid(), kind: z.literal('pins_reorder'), value: ConversationPinsSchema }),
  z.strictObject({ schemaVersion: z.literal(8), id: z.uuid(), kind: z.literal('error'), code: PinErrorCodeSchema }),
]);
export type ConversationPinsRequest = z.infer<typeof ConversationPinsRequestSchema>;
export type ConversationPinsReply = z.infer<typeof ConversationPinsReplySchema>;
export interface ConversationPinsPort {
  read(): Promise<ConversationPins>;
  set(input: ConversationPinSet): Promise<ConversationPins>;
  reorder(input: ConversationPinsReorder): Promise<ConversationPins>;
}
