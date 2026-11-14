import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { ConversationIdSchema } from './conversations/schemas.js';

/**
 * Something in one of the owner's conversations that may be worth a system notification: a turn `completed` or
 * `failed` (a stopped turn never is one), Wivyn `waiting_ask` for an answer, or a plan `plan_ready` to start. Always
 * about the root conversation, never a subagent's. `eventId` is the same every time the core announces the same thing,
 * also after a restart replays it, so the app shows each one once. `durationMs`: how long the conversation worked, for a
 * settled turn.
 */
export const NoticeSchema = z.strictObject({
  eventId: z.string().min(1).max(300),
  conversationId: ConversationIdSchema,
  requestId: z.uuid(),
  kind: z.enum(['completed', 'failed', 'waiting_ask', 'plan_ready']),
  durationMs: z.number().int().nonnegative().optional(),
});
export type Notice = z.infer<typeof NoticeSchema>;

/** Notifications: what the core announces for the app to decide whether to notify. The app owns showing them. */
export const notifications = defineContract({
  name: 'notifications',
  methods: {},
  events: {
    posted: NoticeSchema,
  },
});
