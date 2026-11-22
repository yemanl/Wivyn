import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { SubmissionSchema } from './conversations/schemas.js';

export const CHANGES_LIMITS = {
  filesPerTurn: 500,
} as const;

export const TurnChangedFileSchema = z.strictObject({
  path: z.string().min(1).max(4096),
  displayPath: z.string().min(1).max(4096),
  action: z.enum(['created', 'modified', 'deleted']),
  addedLines: z.number().int().nonnegative(),
  removedLines: z.number().int().nonnegative(),
  viaSubagent: z.boolean().default(false),
  incompleteBaseline: z.boolean().default(false),
});
export type TurnChangedFile = z.infer<typeof TurnChangedFileSchema>;

export const TurnChangesSummarySchema = z.strictObject({
  requestId: SubmissionSchema.shape.requestId,
  files: z.array(TurnChangedFileSchema).max(CHANGES_LIMITS.filesPerTurn),
  hasUnknownEffects: z.boolean(),
});
export type TurnChangesSummary = z.infer<typeof TurnChangesSummarySchema>;

export const ConversationChangesSchema = z.strictObject({
  conversationId: z.uuid(),
  turns: z.array(TurnChangesSummarySchema).max(500),
});
export type ConversationChanges = z.infer<typeof ConversationChangesSchema>;

export const TurnFileDiffSchema = z.strictObject({
  path: z.string().min(1).max(4096),
  displayPath: z.string().min(1).max(4096),
  action: z.enum(['created', 'modified', 'deleted']),
  addedLines: z.number().int().nonnegative(),
  removedLines: z.number().int().nonnegative(),
  viaSubagent: z.boolean().default(false),
  status: z.enum(['ok', 'binary', 'too_large', 'unavailable', 'untrackable']),
  diff: z.string().nullable(),
  truncated: z.boolean().default(false),
});
export type TurnFileDiff = z.infer<typeof TurnFileDiffSchema>;

export const TurnChangesDiffSchema = z.strictObject({
  conversationId: z.uuid(),
  requestId: SubmissionSchema.shape.requestId,
  hasUnknownEffects: z.boolean(),
  files: z.array(TurnFileDiffSchema).max(CHANGES_LIMITS.filesPerTurn),
});
export type TurnChangesDiff = z.infer<typeof TurnChangesDiffSchema>;

export const changes = defineContract({
  name: 'changes',
  methods: {
    list: {
      input: z.strictObject({ conversationId: z.uuid() }),
      output: ConversationChangesSchema,
    },
    diff: {
      input: z.strictObject({ conversationId: z.uuid(), requestId: SubmissionSchema.shape.requestId }),
      output: TurnChangesDiffSchema,
    },
  },
  events: {
    changed: z.strictObject({ conversationId: z.uuid(), requestId: SubmissionSchema.shape.requestId }),
  },
});
