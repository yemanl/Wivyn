import { z } from 'zod';
import { ConversationIdSchema, ConversationTitleSchema, SubmissionSchema } from '../conversation.js';

/**
 * `task` (WIVYN-68): Wivyn hands a self-contained piece of work to a subagent, which runs in a child conversation and
 * answers once. `explore` gets only the tools that change nothing; `general` gets every tool. Neither gets `task` or a
 * tool that waits on the owner.
 */
export const TASK_TOOL = 'task';
/** A description is the child conversation's title; the prompt is its first message. */
export const TASK_LIMITS = { description: 100, prompt: 4_000 } as const;
export const TaskKindSchema = z.enum(['explore', 'general']);
export type TaskKind = z.infer<typeof TaskKindSchema>;

/** The `task` call's arguments as Wivyn writes them. */
export const TaskArgumentsSchema = z.object({
  kind: TaskKindSchema,
  description: ConversationTitleSchema,
  prompt: SubmissionSchema.shape.message,
});

/** What a `task` call records as its details from the moment it starts: the child conversation the window can read. */
export const TaskDetailsSchema = z.object({ conversationId: ConversationIdSchema, kind: TaskKindSchema });
export type TaskDetails = z.infer<typeof TaskDetailsSchema>;
