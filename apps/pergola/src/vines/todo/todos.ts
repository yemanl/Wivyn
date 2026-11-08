import { TodoListSchema, type Todo } from '@wivyn/accord';
import type { ToolItem } from '@/trace/describe';

/** The list a `todo_write` call wrote; null while its arguments are incomplete or not a list. */
export function todosOf(item: ToolItem): Todo[] | null {
  const args = item.arguments;
  const todos = args && typeof args === 'object' && !Array.isArray(args) ? args['todos'] : undefined;
  const parsed = TodoListSchema.safeParse(todos);
  return parsed.success ? parsed.data : null;
}

/** How far the list is: the steps done, the steps in all, and the step under way, else the next one waiting. */
export function progressOf(todos: readonly Todo[]) {
  return {
    done: todos.filter(item => item.status === 'completed').length,
    total: todos.length,
    current: todos.find(item => item.status === 'in_progress') ?? todos.find(item => item.status === 'pending'),
  };
}
