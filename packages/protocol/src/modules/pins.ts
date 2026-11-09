import { z } from 'zod';
import { defineContract } from '../wire/contract.js';

export const MAX_CONVERSATION_PINS = 32;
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

/** Errors: `unknown_conversation`, `capacity`, `pins_conflict`, `pins_unavailable`. */
export const pins = defineContract({
  name: 'pins',
  methods: {
    read: { input: z.strictObject({}), output: ConversationPinsSchema },
    set: { input: ConversationPinSetSchema, output: ConversationPinsSchema },
    reorder: { input: ConversationPinsReorderSchema, output: ConversationPinsSchema },
  },
});
