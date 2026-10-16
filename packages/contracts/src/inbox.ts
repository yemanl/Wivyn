import { z } from 'zod';
import { PublicTimeSchema } from './routines.js';

export const InboxItemSchema = z.strictObject({
  itemId: z.uuid(), eventId: z.uuid(), conversationId: z.uuid(),
  taskId: z.uuid().nullable(), routineId: z.uuid().nullable(),
  target: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('result'), resultId: z.uuid() }),
    z.strictObject({ kind: z.literal('attention'), taskId: z.uuid() }),
    z.strictObject({ kind: z.literal('action_approval'), proposalId: z.uuid() }),
    z.strictObject({ kind: z.literal('routine_proposal'), proposalId: z.uuid() }),
    z.strictObject({ kind: z.literal('routine'), routineId: z.uuid() }),
  ]),
  createdAt: PublicTimeSchema, read: z.boolean(), hidden: z.boolean(),
});
export const InboxDecisionSchema = z.strictObject({ itemId: z.uuid(), read: z.boolean(), hidden: z.boolean() });
export const ResidentSettingsSchema = z.strictObject({ enabled: z.boolean(), notifications: z.boolean() });
export type InboxItem = z.infer<typeof InboxItemSchema>;
export type ResidentSettings = z.infer<typeof ResidentSettingsSchema>;
