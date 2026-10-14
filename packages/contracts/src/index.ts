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
  runtime: z.literal('pi-durable'),
  agent: z.enum(['ready', 'not_configured', 'misconfigured', 'unavailable']),
});
export type Health = z.infer<typeof HealthSchema>;

export const AgentReadinessSchema = HealthSchema.shape.agent;
export type AgentReadiness = z.infer<typeof AgentReadinessSchema>;
export const AdmissionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  conversationId: SubmissionSchema.shape.conversationId,
  requestId: SubmissionSchema.shape.requestId,
  durable: z.literal(true),
});
export const RequestStateSchema = z.strictObject({
  requestId: SubmissionSchema.shape.requestId,
  message: z.string(),
  durable: z.literal(true),
  outcome: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('pending') }),
    z.strictObject({ status: z.literal('answered'), answer: z.string() }),
    z.strictObject({ status: z.literal('failed'), code: z.literal('provider_failed') }),
  ]),
});
export const SnapshotSchema = z.strictObject({
  schemaVersion: z.literal(1),
  conversationId: SubmissionSchema.shape.conversationId,
  requests: z.array(RequestStateSchema),
  progress: z.strictObject({
    durable: z.literal(false),
    observedAt: z.iso.datetime(),
    agent: AgentReadinessSchema,
    state: z.enum(['idle', 'working', 'awaiting_configuration', 'unavailable']),
  }),
});
export type Snapshot = z.infer<typeof SnapshotSchema>;

export type ConnectionState =
  | { kind: 'checking' }
  | { kind: 'connected'; health: Health }
  | { kind: 'disconnected'; reason: string };

// Private desktop transport: no runtime objects or arbitrary channel names.
export const DesktopRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ schemaVersion: z.literal(1), id: z.uuid(), operation: z.literal('health') }),
  z.strictObject({ schemaVersion: z.literal(1), id: z.uuid(), operation: z.literal('snapshot') }),
  z.strictObject({ schemaVersion: z.literal(1), id: z.uuid(), operation: z.literal('submit'), input: SubmissionSchema }),
  z.strictObject({ schemaVersion: z.literal(1), id: z.uuid(), operation: z.literal('close') }),
]);
export type DesktopRequest = z.infer<typeof DesktopRequestSchema>;
export const DesktopReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ schemaVersion: z.literal(1), id: z.uuid(), kind: z.literal('health'), value: HealthSchema }),
  z.strictObject({ schemaVersion: z.literal(1), id: z.uuid(), kind: z.literal('snapshot'), value: SnapshotSchema }),
  z.strictObject({ schemaVersion: z.literal(1), id: z.uuid(), kind: z.literal('submit'), value: AdmissionSchema }),
  z.strictObject({ schemaVersion: z.literal(1), id: z.uuid(), kind: z.literal('close') }),
  z.strictObject({ schemaVersion: z.literal(1), id: z.uuid(), kind: z.literal('error'), code: z.enum(['invalid_submission', 'unknown_conversation', 'request_id_conflict', 'agent_not_configured', 'runtime_unavailable']) }),
]);
export type DesktopReply = z.infer<typeof DesktopReplySchema>;
export const DesktopConversationSchema = z.strictObject({ snapshot: SnapshotSchema, pending: SubmissionSchema.nullable() });
export interface DesktopBridge {
  getHealth(): Promise<Health>;
  getConversation(): Promise<z.infer<typeof DesktopConversationSchema>>;
  submitMessage(input: Submission): Promise<z.infer<typeof AdmissionSchema>>;
}
