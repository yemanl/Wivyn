import type { Context } from '@earendil-works/chord/context';
import type { ConversationId, ToolExecutionApi } from '@earendil-works/pi-durable';
import { serve, todo as contract, TODO_LIMITS, TODO_TOOL, type Todo } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, defineDoc, defineTool, defineModule, section, Type, type ModuleTool } from '../../runtime/module.js';

type CommitTx = Parameters<Parameters<ToolExecutionApi['commit']>[0]>[0];

/** What other Modules get from `use('todo')`. */
export type TodoApi = {
  /** Replace the task list inside an existing transaction so peer documents (e.g. `PlanDoc`) commit atomically. */
  writeInTx(tx: CommitTx, native: ConversationId, todos: readonly Todo[]): Promise<void>;
  /** Notify subscribers that `native`'s task list changed after an atomic commit. */
  notifyChanged(native: ConversationId): Promise<void>;
  /** Replace the task list of the conversation a tool call runs in, from inside that call, and tell the window. */
  write(call: Pick<ToolExecutionApi, 'conversationId' | 'commit'>, todos: readonly Todo[], context: Context): Promise<void>;
  /** Read the current durable task list for a native Pi Durable conversation. */
  read(native: ConversationId): Promise<readonly Todo[]>;
};

declare module '../../runtime/module.js' {
  interface ModuleApis { todo: TodoApi }
}

/**
 * The conversation's task list. Its history is kept, so a conversation forked at an earlier turn starts with the list
 * as it was then.
 */
const TodoDoc = defineDoc<{ todos: Todo[] }>({
  kind: 'wivyn.todo', version: 1, scope: 'conversation', history: 'rewindable', fork: 'asOf',
  initial: () => ({ todos: [] }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

const parameters = Type.Object({
  todos: Type.Array(Type.Object({
    content: Type.String({ minLength: 1, maxLength: TODO_LIMITS.content, description: 'One step, as a short imperative sentence.' }),
    status: Type.Enum({ pending: 'pending', in_progress: 'in_progress', completed: 'completed' } as const),
  }), { maxItems: TODO_LIMITS.items, description: 'The whole list in order; it replaces the previous one.' }),
});

const marks: Record<Todo['status'], string> = { pending: '[ ]', in_progress: '[>]', completed: '[x]' };

/** What Wivyn reads back: the count done and the list. */
export function todoSummary(todos: readonly Todo[]): string {
  if (!todos.length) return 'The task list is empty.';
  const done = todos.filter(item => item.status === 'completed').length;
  return [`Task list updated: ${done}/${todos.length} done.`, ...todos.map(item => `${marks[item.status]} ${item.content}`)].join('\n');
}

const GUIDE = [
  'For a task of three or more steps, write the steps with todo_write before you start, so the owner can follow along.',
  'Keep exactly one step in_progress while you work. Mark it completed as soon as it is done, then start the next.',
  'Each call replaces the whole list: send every step, in order, with its status. Add steps you discover; remove steps that no longer apply.',
  'Skip the list for a question, a single edit or anything that takes one or two steps.',
].join('\n');

/**
 * Todo: Wivyn's visible plan for a multi-step task. `todo_write` replaces the conversation's list, kept in its Pi
 * Durable document, so it survives a restart; `read` gives it to the window and `changed` says it was written. Other
 * Modules write the list through its `api`, as the plan Module does with a plan's steps.
 */
export default defineModule(ctx => {
  const conversations = () => ctx.use('conversations');

  const api: TodoApi = {
    async writeInTx(tx, native, todos) {
      (await tx.doc(TodoDoc, native)).todos = [...todos];
    },
    async notifyChanged(native) {
      const conversationId = await conversations().idOf(native);
      if (conversationId) ctx.emit('changed', { conversationId });
    },
    async write(call, todos, context) {
      await call.commit(async tx => {
        await api.writeInTx(tx, call.conversationId, todos);
      }, context);
      await api.notifyChanged(call.conversationId);
    },
    async read(native) {
      const saved = await ctx.harness().snapshot(TodoDoc, native, BACKGROUND_CONTEXT);
      return saved?.todos ?? [];
    },
  };

  const write: ModuleTool = {
    ...defineTool({
      name: TODO_TOOL,
      description: 'Write your task list for this conversation: every step in order with its status (pending, in_progress, completed). '
        + 'The owner sees it above the composer. Each call replaces the previous list.',
      parameters,
      replay: 'safe',
      async execute({ todos }, call, context) {
        let planRetired = false;
        await call.commit(async tx => {
          await api.writeInTx(tx, call.conversationId, todos);
          if (ctx.has('plan')) {
            planRetired = await ctx.use('plan').reconcileTodosInTx(tx, call.conversationId, todos);
          }
        }, context);
        await api.notifyChanged(call.conversationId);
        if (planRetired && ctx.has('plan')) {
          await ctx.use('plan').notifyChanged(call.conversationId);
        }
        return { output: [{ type: 'text', text: todoSummary(todos) }] };
      },
    }),
    effect: 'none',
    mutatesState: true,
  };

  return {
    name: 'todo',
    description: 'todo_write: Wivyn keeps a task list for multi-step work, shown above the composer.',
    sections: [section('todo', input => input.agent.tools.some(tool => tool.name === TODO_TOOL) ? GUIDE : undefined)],
    tools: [write],
    api,
    methods: serve(contract, {
      async read({ conversationId }) {
        const conversation = await conversations().resolve(conversationId);
        const saved = await ctx.harness().snapshot(TodoDoc, conversation.id, BACKGROUND_CONTEXT);
        return { conversationId, todos: saved?.todos ?? [] };
      },
    }),
  };
});
