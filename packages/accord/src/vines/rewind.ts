import { z } from 'zod';
import { defineContract } from '../contract.js';
import { ConversationIdSchema, SubmissionSchema } from '../conversation.js';

const PathSchema = z.string().min(1).max(4096);
export const REWIND_LIMITS = { files: 500 } as const;

/** A turn to go back to just before: it and every turn after it are undone. */
export const RewindTargetSchema = z.strictObject({ conversationId: ConversationIdSchema, requestId: SubmissionSchema.shape.requestId });

/**
 * What going back would do. `turns`: how many turns are undone. `files`: each file put back as it was, or deleted
 * because it did not exist then; files already as they were are left out. `missed`: files those turns changed that
 * cannot be put back. `incomplete`: those turns may have changed files no one saw, such as through a shell outside Git.
 */
export const RewindPlanSchema = z.strictObject({
  turns: z.number().int().positive(),
  files: z.array(z.strictObject({ path: PathSchema, action: z.enum(['restore', 'delete']) })).max(REWIND_LIMITS.files),
  missed: z.array(PathSchema).max(REWIND_LIMITS.files),
  incomplete: z.boolean(),
});
export type RewindPlan = z.infer<typeof RewindPlanSchema>;

/** Go back with the files, the conversation or both; at least one. */
export const RewindInputSchema = RewindTargetSchema.extend({ files: z.boolean(), conversation: z.boolean() })
  .refine(input => input.files || input.conversation, { message: 'Choose the files, the conversation or both' });

/** Files put back, files that could not be written, and the new conversation when the conversation went back. */
export const RewindResultSchema = z.strictObject({
  restored: z.array(PathSchema).max(REWIND_LIMITS.files),
  failed: z.array(PathSchema).max(REWIND_LIMITS.files),
  conversationId: ConversationIdSchema.nullable(),
});
export type RewindResult = z.infer<typeof RewindResultSchema>;

/**
 * Rewind: go back to just before one of the owner's messages. The files go back to how they were before that turn,
 * as far as they were seen; the conversation goes back as a new conversation forked from just before the message,
 * and the original stays. Errors: `unknown_conversation`, `unknown_request`, `conversation_busy`.
 */
export const rewind = defineContract({
  name: 'rewind',
  methods: {
    preview: { input: RewindTargetSchema, output: RewindPlanSchema },
    rewind: { input: RewindInputSchema, output: RewindResultSchema },
  },
});
