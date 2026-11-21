import { z } from 'zod';
import { ConversationTitleSchema, SubmissionSchema } from './conversations/schemas.js';

/**
 * `task` (WIVYN-109): Wivyn delegates a self-contained slice of work to a single-level Pi Durable child conversation.
 * `explore` gets read-only tools selected by metadata; `general` gets working tools except `task` and `waitsOnOwner`.
 */
export const TASK_TOOL = 'task';
export const TASK_LIMITS = { description: 100, prompt: 4_000, maxBatch: 8 } as const;

export const TaskKindSchema = z.enum(['explore', 'general']);
export type TaskKind = z.infer<typeof TaskKindSchema>;

export const TaskModeSchema = z.enum(['apply', 'dry_run']);
export type TaskMode = z.infer<typeof TaskModeSchema>;

export const TaskBranchActionSchema = z.enum(['apply', 'discard']);
export type TaskBranchAction = z.infer<typeof TaskBranchActionSchema>;

export const TaskItemArgumentsSchema = z.strictObject({
  kind: TaskKindSchema,
  description: ConversationTitleSchema,
  prompt: SubmissionSchema.shape.message.refine(value => value.trim().length > 0),
  mode: TaskModeSchema.optional(),
});
export type TaskItemArguments = z.infer<typeof TaskItemArgumentsSchema>;

export const TaskArgumentsSchema = z.strictObject({
  kind: TaskKindSchema.optional(),
  description: ConversationTitleSchema.optional(),
  prompt: SubmissionSchema.shape.message.refine(value => value.trim().length > 0).optional(),
  mode: TaskModeSchema.optional(),
  tasks: z.array(TaskItemArgumentsSchema).min(1).max(TASK_LIMITS.maxBatch).optional(),
  action: TaskBranchActionSchema.optional(),
  branch: z.string().min(1).max(64).optional(),
});
export type TaskArguments = z.infer<typeof TaskArgumentsSchema>;

export const TaskChildDetailsSchema = z.strictObject({
  conversationId: z.uuid(),
  kind: TaskKindSchema,
  description: z.string(),
  changedFiles: z.array(z.string()).optional(),
  mergedFiles: z.array(z.string()).optional(),
  conflictFiles: z.array(z.string()).optional(),
  stagedBranch: z.string().optional(),
  error: z.string().optional(),
});
export type TaskChildDetails = z.infer<typeof TaskChildDetailsSchema>;

export const TaskDetailsSchema = z.strictObject({
  conversationId: z.uuid().optional(),
  kind: TaskKindSchema.optional(),
  changedFiles: z.array(z.string()).optional(),
  mergedFiles: z.array(z.string()).optional(),
  conflictFiles: z.array(z.string()).optional(),
  stagedBranch: z.string().optional(),
  action: TaskBranchActionSchema.optional(),
  branch: z.string().optional(),
  tasks: z.array(TaskChildDetailsSchema).optional(),
});
export type TaskDetails = z.infer<typeof TaskDetailsSchema>;
