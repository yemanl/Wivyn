import { z } from 'zod';
import { TurnSchema, TranscriptItemSchema, PageInfoSchema, TRANSCRIPT_LIMITS } from './transcript.js';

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
export type Admission = z.infer<typeof AdmissionSchema>;
/** Transcript v2: the full turn ledger plus one page of the ordered transcript items. */
export const SnapshotSchema = z.strictObject({
  schemaVersion: z.literal(2),
  conversationId: SubmissionSchema.shape.conversationId,
  turns: z.array(TurnSchema),
  items: z.array(TranscriptItemSchema).max(TRANSCRIPT_LIMITS.maxPage),
  page: PageInfoSchema,
  progress: z.strictObject({
    durable: z.literal(false),
    observedAt: z.iso.datetime(),
    agent: AgentReadinessSchema,
    state: z.enum(['idle', 'working', 'awaiting_configuration', 'unavailable']),
  }),
});
export type Snapshot = z.infer<typeof SnapshotSchema>;

export const ConversationIdSchema = SubmissionSchema.shape.conversationId;
export const ConversationTitleSchema = z.string().trim().min(1).max(100);
export const ConversationProjectSchema = z.strictObject({ cwd: z.string().min(1).max(4096).regex(/^(?:\/|[A-Za-z]:[\\/])/).refine(value => !/[\x00-\x1f]/.test(value)), branch: z.string().min(1).max(1024).nullable() });
export const ConversationMetadataSchema = z.strictObject({
  conversationId: ConversationIdSchema, title: ConversationTitleSchema,
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), archived: z.boolean(),
  project: ConversationProjectSchema.nullable().default(null),
});
/** Every registered conversation in registry order, and the one the owner last selected. */
export const ConversationListSchema = z.strictObject({ conversations: z.array(ConversationMetadataSchema), selectedConversationId: ConversationIdSchema.nullable() });
export type ConversationList = z.infer<typeof ConversationListSchema>;
export type ConversationMetadata = z.infer<typeof ConversationMetadataSchema>;
export const ConversationUpdateSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('rename'), conversationId: ConversationIdSchema, title: ConversationTitleSchema }),
  z.strictObject({ action: z.literal('archive'), conversationId: ConversationIdSchema, archived: z.boolean() }),
  z.strictObject({ action: z.literal('project'), conversationId: ConversationIdSchema, cwd: ConversationProjectSchema.shape.cwd.nullable() }),
]);
export type ConversationUpdate = z.infer<typeof ConversationUpdateSchema>;
