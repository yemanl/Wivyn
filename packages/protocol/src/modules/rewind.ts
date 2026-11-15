import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { SubmissionSchema } from './conversations/schemas.js';

export const REWIND_LIMITS = {
  files: 500,
} as const;

const PathSchema = z.string().min(1).max(4096);

export const RewindModeSchema = z.enum(['conversation_and_files', 'conversation_only']);
export type RewindMode = z.infer<typeof RewindModeSchema>;

export const RewindConflictDecisionSchema = z.enum(['overwrite', 'skip']);
export type RewindConflictDecision = z.infer<typeof RewindConflictDecisionSchema>;

export const RewindPreviewFileSchema = z.strictObject({
  path: PathSchema,
  displayPath: PathSchema,
  action: z.enum(['restore', 'delete']),
  status: z.enum(['clean', 'conflict', 'incomplete']),
  reason: z.enum(['external_edit', 'missing_baseline', 'untrackable_path']).optional(),
});
export type RewindPreviewFile = z.infer<typeof RewindPreviewFileSchema>;

export const RewindPreviewInputSchema = z.strictObject({
  conversationId: z.uuid(),
  requestId: SubmissionSchema.shape.requestId,
});
export type RewindPreviewInput = z.infer<typeof RewindPreviewInputSchema>;

export const RewindPreviewSchema = z.strictObject({
  conversationId: z.uuid(),
  requestId: SubmissionSchema.shape.requestId,
  previewToken: z.string().min(16).max(128),
  undoneTurns: z.number().int().positive(),
  files: z.array(RewindPreviewFileSchema).max(REWIND_LIMITS.files),
  hasUnknownEffects: z.boolean(),
  hasRunningProcesses: z.boolean(),
});
export type RewindPreview = z.infer<typeof RewindPreviewSchema>;

export const RewindApplyInputSchema = z.strictObject({
  operationId: z.uuid(),
  conversationId: z.uuid(),
  requestId: SubmissionSchema.shape.requestId,
  previewToken: z.string().min(16).max(128),
  mode: RewindModeSchema,
  eraseMind: z.boolean().optional(),
  conflictDecisions: z.record(PathSchema, RewindConflictDecisionSchema).optional(),
});
export type RewindApplyInput = z.infer<typeof RewindApplyInputSchema>;

export const RewindApplyResultSchema = z.strictObject({
  operationId: z.uuid(),
  forkedConversationId: z.uuid(),
  restored: z.array(PathSchema).max(REWIND_LIMITS.files),
  deleted: z.array(PathSchema).max(REWIND_LIMITS.files),
  skipped: z.array(PathSchema).max(REWIND_LIMITS.files),
});
export type RewindApplyResult = z.infer<typeof RewindApplyResultSchema>;

export const rewind = defineContract({
  name: 'rewind',
  methods: {
    preview: { input: RewindPreviewInputSchema, output: RewindPreviewSchema },
    apply: { input: RewindApplyInputSchema, output: RewindApplyResultSchema },
  },
});
