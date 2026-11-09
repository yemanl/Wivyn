import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { ConversationIdSchema } from './conversations/schemas.js';
/** The tool Wivyn writes its task list with. */
export const TODO_TOOL = 'todo_write';
export const TODO_LIMITS = { items: 50, content: 300 } as const;

/** One step of a task: what to do, and whether it waits, is under way or is done. */
export const TodoSchema = z.strictObject({
  content: z.string().trim().min(1).max(TODO_LIMITS.content),
  status: z.enum(['pending', 'in_progress', 'completed']),
});
export type Todo = z.infer<typeof TodoSchema>;
export const TodoListSchema = z.array(TodoSchema).max(TODO_LIMITS.items);

/**
 * Todo, Wivyn's task list for a conversation. `read` gives the list as Wivyn last wrote it (empty before the first
 * `todo_write`); `changed` says a conversation's list was written. Errors: `unknown_conversation`.
 */
export const todo = defineContract({
  name: 'todo',
  methods: {
    read: { input: z.strictObject({ conversationId: ConversationIdSchema }), output: z.strictObject({ conversationId: ConversationIdSchema, todos: TodoListSchema }) },
  },
  events: {
    changed: z.strictObject({ conversationId: ConversationIdSchema }),
  },
});
