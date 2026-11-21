import { z } from 'zod';
import { ConversationTitleSchema, SubmissionSchema } from './conversations/schemas.js';

/**
 * `task` (WIVYN-109): Wivyn delegates a self-contained slice of work to a single-level Pi Durable child conversation.
 * `explore` gets read-only tools selected by metadata; `general` gets working tools except `task` and `waitsOnOwner`.
 */
export const TASK_TOOL = 'task';
export const TASK_LIMITS = { description: 100, prompt: 4_000 } as const;

export const TaskKindSchema = z.enum(['explore', 'general']);
export type TaskKind = z.infer<typeof TaskKindSchema>;

export const TaskArgumentsSchema = z.strictObject({
  kind: TaskKindSchema,
  description: ConversationTitleSchema,
  prompt: SubmissionSchema.shape.message.refine(value => value.trim().length > 0),
});
export type TaskArguments = z.infer<typeof TaskArgumentsSchema>;

export const TaskDetailsSchema = z.strictObject({
  conversationId: z.uuid(),
  kind: TaskKindSchema,
  changedFiles: z.array(z.string()).optional(),
  conflictFiles: z.array(z.string()).optional(),
});
export type TaskDetails = z.infer<typeof TaskDetailsSchema>;
