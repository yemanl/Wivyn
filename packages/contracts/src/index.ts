import { z } from 'zod';

export const ENGINE_URL = 'http://127.0.0.1:4318';
export const WEB_ORIGIN = 'http://127.0.0.1:5173';
export const MAX_BODY_BYTES = 16_384;

export const SubmissionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  requestId: z.uuid().brand<'RequestId'>(),
  conversationId: z.uuid().brand<'ConversationId'>(),
  message: z.string().trim().min(1).max(4_000),
});
export type Submission = z.infer<typeof SubmissionSchema>;

export const HealthSchema = z.strictObject({
  schemaVersion: z.literal(1),
  service: z.literal('wivyn-engine'),
  status: z.literal('ok'),
  runtime: z.literal('not-implemented'),
});
export type Health = z.infer<typeof HealthSchema>;

export const EventSchema = z.strictObject({
  schemaVersion: z.literal(1),
  eventId: z.uuid().brand<'EventId'>(),
  requestId: SubmissionSchema.shape.requestId,
  conversationId: SubmissionSchema.shape.conversationId,
  seq: z.number().int().nonnegative(),
  timestamp: z.iso.datetime(),
  durable: z.literal(false),
  type: z.literal('error'),
  payload: z.strictObject({
    code: z.literal('runtime_unavailable'),
    message: z.literal('The agent runtime is not implemented.'),
    retryable: z.literal(false),
  }),
});
export type GuiEvent = z.infer<typeof EventSchema>;

export type ConnectionState =
  | { kind: 'checking' }
  | { kind: 'connected'; health: Health }
  | { kind: 'disconnected'; reason: string };
