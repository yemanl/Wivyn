import { z } from 'zod';
import {
  AttachmentPathSchema,
  FILE_ATTACHMENT_LIMITS,
  InputProvenanceSchema,
  MessageSourceSchema,
  PageInfoSchema,
  TRANSCRIPT_LIMITS,
  TranscriptItemSchema,
  TurnSchema,
} from './transcript.js';

/**
 * Images a message carries: at most `count`, each a format providers take inline, in at most `bytes` characters of
 * base64. The app fits a pasted image to `side` pixels a side before it is sent.
 */
export const IMAGE_LIMITS = {
  count: 4,
  bytes: 4_500_000,
  side: 2000,
  types: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'],
} as const;
export const MessageImageSchema = z.strictObject({
  mediaType: z.enum(IMAGE_LIMITS.types),
  data: z.base64().min(1).max(IMAGE_LIMITS.bytes),
});
export type MessageImage = z.infer<typeof MessageImageSchema>;

export const QueueModeSchema = z.enum(['followUp', 'steer']);
export type QueueMode = z.infer<typeof QueueModeSchema>;

/**
 * A message from the owner, the images it shows, and the non-image file or directory paths attached to it. At least one
 * of `message`, `images` or `files` must be non-empty. A request ID admits one submission: sending it again unchanged
 * returns the first admission.
 */
export const SubmissionSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    requestId: z.uuid().brand<'RequestId'>(),
    conversationId: z.uuid().brand<'ConversationId'>(),
    message: z.string().trim().max(4_000),
    images: z.array(MessageImageSchema).min(1).max(IMAGE_LIMITS.count).optional(),
    files: z.array(AttachmentPathSchema).min(1).max(FILE_ATTACHMENT_LIMITS.count).optional(),
    mode: QueueModeSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.message && !value.images?.length && !value.files?.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['message'],
        message: 'Submission requires a message, images, or files',
      });
    }
  });
export type Submission = z.infer<typeof SubmissionSchema>;

export const QueuedInputSchema = z.strictObject({
  requestId: SubmissionSchema.shape.requestId,
  message: z.string(),
  mode: QueueModeSchema,
  images: z.number().int().positive().optional(),
  files: z.array(AttachmentPathSchema).min(1).max(FILE_ATTACHMENT_LIMITS.count).optional(),
  source: MessageSourceSchema.optional(),
  provenance: InputProvenanceSchema.optional(),
});
export type QueuedInput = z.infer<typeof QueuedInputSchema>;

/** Whether a conversation can run: a usable default model is configured and the core is open. */
export const AgentReadinessSchema = z.enum(['ready', 'not_configured', 'misconfigured', 'unavailable']);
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
  queued: z.array(QueuedInputSchema).default([]),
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
export const ConversationProjectSchema = z.strictObject({
  cwd: z
    .string()
    .min(1)
    .max(4096)
    .regex(/^(?:\/|[A-Za-z]:[\\/])/)
    .refine(value => !/[\x00-\x1f]/.test(value)),
  branch: z.string().min(1).max(1024).nullable(),
});
/** A persistent sidebar entry; conversation membership is still its canonical cwd. */
export const SidebarProjectSchema = z.strictObject({
  cwd: ConversationProjectSchema.shape.cwd,
  pinned: z.boolean(),
  lastUsedAt: z.iso.datetime(),
});
export const ProjectUpdateSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), cwd: ConversationProjectSchema.shape.cwd }),
  z.strictObject({ action: z.literal('remove'), cwd: ConversationProjectSchema.shape.cwd }),
  z.strictObject({ action: z.literal('pin'), cwd: ConversationProjectSchema.shape.cwd, pinned: z.boolean() }),
]);
export type SidebarProject = z.infer<typeof SidebarProjectSchema>;
export type ProjectUpdate = z.infer<typeof ProjectUpdateSchema>;
export const ConversationMetadataSchema = z.strictObject({
  conversationId: ConversationIdSchema,
  title: ConversationTitleSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  archived: z.boolean(),
  project: ConversationProjectSchema.nullable().default(null),
});
/** Every registered conversation in registry order, the one the owner last selected, and those that are working now. */
export const ConversationListSchema = z.strictObject({
  conversations: z.array(ConversationMetadataSchema),
  selectedConversationId: ConversationIdSchema.nullable(),
  working: z.array(ConversationIdSchema),
  projects: z.array(SidebarProjectSchema),
});
export type ConversationList = z.infer<typeof ConversationListSchema>;
export type ConversationMetadata = z.infer<typeof ConversationMetadataSchema>;
export const ConversationUpdateSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('rename'),
    conversationId: ConversationIdSchema,
    title: ConversationTitleSchema,
  }),
  z.strictObject({
    action: z.literal('archive'),
    conversationId: ConversationIdSchema,
    archived: z.boolean(),
  }),
  z.strictObject({
    action: z.literal('project'),
    conversationId: ConversationIdSchema,
    cwd: ConversationProjectSchema.shape.cwd.nullable(),
  }),
]);
export type ConversationUpdate = z.infer<typeof ConversationUpdateSchema>;

/** Terminal shape only: text arrives through the snapshot, never through the cancel reply. */
export const TurnCancelOutcomeSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('pending') }),
  z.strictObject({ status: z.literal('answered') }),
  z.strictObject({ status: z.literal('failed') }),
  z.strictObject({ status: z.literal('cancelled') }),
]);
export type TurnCancelOutcome = z.infer<typeof TurnCancelOutcomeSchema>;

export const TurnCancelInputSchema = z.strictObject({ conversationId: z.uuid(), requestId: z.uuid() });
export type TurnCancelInput = z.infer<typeof TurnCancelInputSchema>;

export const DequeueInputSchema = z.strictObject({
  conversationId: ConversationIdSchema,
  requestId: SubmissionSchema.shape.requestId,
});
export type DequeueInput = z.infer<typeof DequeueInputSchema>;

export const DequeueOutcomeSchema = z.strictObject({
  requestId: SubmissionSchema.shape.requestId,
  outcome: z.enum(['removed', 'already_placed', 'settled', 'not_found']),
});
export type DequeueOutcome = z.infer<typeof DequeueOutcomeSchema>;

export const ForkInputSchema = z.strictObject({
  conversationId: ConversationIdSchema,
  requestId: SubmissionSchema.shape.requestId,
  title: ConversationTitleSchema.optional(),
  select: z.boolean().optional(),
});
export type ForkInput = z.infer<typeof ForkInputSchema>;
