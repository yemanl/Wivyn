import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { ConversationIdSchema } from './conversations/schemas.js';

/**
 * Something worth a system notification: an interactive owner turn `completed` or `failed`, Wivyn `waiting_ask` for an
 * answer, a plan `plan_ready` to start, a structured `briefing`, or a gated `proactive` update (including `script_only`
 * routines without a conversation). `eventId` is stable across restarts so the app shows each one once.
 */
export const NoticeSchema = z.strictObject({
  eventId: z.string().min(1).max(300),
  conversationId: ConversationIdSchema.optional(),
  requestId: z.uuid().optional(),
  kind: z.enum(['completed', 'failed', 'waiting_ask', 'plan_ready', 'briefing', 'proactive']),
  durationMs: z.number().int().nonnegative().optional(),
  title: z.string().min(1).max(300).optional(),
  body: z.string().max(4_000).optional(),
  urgency: z.enum(['urgent', 'normal', 'digest']).optional(),
  ledgerId: z.string().min(1).max(200).optional(),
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
