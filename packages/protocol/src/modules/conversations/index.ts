import { z } from 'zod';
import { defineContract } from '../../wire/contract.js';
import { AdmissionSchema, ConversationIdSchema, ConversationListSchema, ConversationMetadataSchema, ConversationUpdateSchema, ConversationProjectSchema, DequeueInputSchema, DequeueOutcomeSchema, ForkInputSchema, ProjectUpdateSchema, SidebarProjectSchema, SnapshotSchema, SubmissionSchema, TurnCancelInputSchema, TurnCancelOutcomeSchema } from './schemas.js';
import { TranscriptPageSchema } from './transcript.js';

const conversation = z.strictObject({ conversationId: ConversationIdSchema });

/**
 * Conversations: the registry, admission, the transcript and the owner's selection. Admission is idempotent by
 * request ID, so a submit whose reply was lost is resent unchanged. Errors: `unknown_conversation`,
 * `request_id_conflict`, `conversation_archived`, `conversation_busy`, `agent_not_configured`, `unknown_request`.
 */
export const conversations = defineContract({
  name: 'conversations',
  methods: {
    list: { input: z.strictObject({}), output: ConversationListSchema },
    select: { input: conversation, output: z.null() },
    create: { input: conversation.extend({ cwd: ConversationProjectSchema.shape.cwd.optional() }), output: ConversationMetadataSchema },
    project: { input: ProjectUpdateSchema, output: z.array(SidebarProjectSchema) },
    update: { input: ConversationUpdateSchema, output: ConversationMetadataSchema },
    snapshot: { input: conversation.extend({ page: TranscriptPageSchema.optional() }), output: SnapshotSchema },
    submit: { input: SubmissionSchema, output: AdmissionSchema },
    cancel: { input: TurnCancelInputSchema, output: z.strictObject({ requestId: z.uuid(), outcome: TurnCancelOutcomeSchema }) },
    dequeue: { input: DequeueInputSchema, output: DequeueOutcomeSchema },
    fork: { input: ForkInputSchema, output: ConversationMetadataSchema },
  },
  events: {
    /** The list changed: created, renamed, archived, a new turn, a new title, a conversation started or stopped working. */
    changed: conversation,
    projectsChanged: z.strictObject({}),
  },
});

export * from './schemas.js';
export * from './transcript.js';
