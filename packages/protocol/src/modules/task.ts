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

export const TaskItemArgumentsSchema = z.strictObject({
  kind: TaskKindSchema,
  description: ConversationTitleSchema,
  prompt: SubmissionSchema.shape.message.refine(value => value.trim().length > 0),
});
export type TaskItemArguments = z.infer<typeof TaskItemArgumentsSchema>;

export const TaskArgumentsSchema = z.strictObject({
  kind: TaskKindSchema.optional(),
  description: ConversationTitleSchema.optional(),
  prompt: SubmissionSchema.shape.message.refine(value => value.trim().length > 0).optional(),
  tasks: z.array(TaskItemArgumentsSchema).min(1).max(TASK_LIMITS.maxBatch).optional(),
});
export type TaskArguments = z.infer<typeof TaskArgumentsSchema>;

export const TaskChildDetailsSchema = z.strictObject({
  conversationId: z.uuid(),
  kind: TaskKindSchema,
  description: z.string(),
  changedFiles: z.array(z.string()).optional(),
  conflictFiles: z.array(z.string()).optional(),
  error: z.string().optional(),
});
export type TaskChildDetails = z.infer<typeof TaskChildDetailsSchema>;

export const TaskDetailsSchema = z.strictObject({
  conversationId: z.uuid().optional(),
  kind: TaskKindSchema.optional(),
  changedFiles: z.array(z.string()).optional(),
  conflictFiles: z.array(z.string()).optional(),
  tasks: z.array(TaskChildDetailsSchema).optional(),
});
export type TaskDetails = z.infer<typeof TaskDetailsSchema>;
