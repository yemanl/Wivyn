import { AgentDoc, ToolTask, type Conversation, type ToolExecutionApi } from '@earendil-works/pi-durable';
import {
  plan as contract,
  PLAN_LIMITS,
  PLAN_TOOL,
  serve,
  ModuleError,
  type PlanState,
  type Todo,
} from '@wivyn/protocol';
import {
  BACKGROUND_CONTEXT as context,
  defineDoc,
  defineTool,
  defineModule,
  effectOf,
  hook,
  isExploreSafe,
  section,
  Type,
  type ModuleTool,
} from '../../runtime/module.js';
import { planningTools, workingTools } from './tools.js';

type CommitTx = Parameters<Parameters<ToolExecutionApi['commit']>[0]>[0];

export type PlanApi = {
  /** Whether the native conversation is currently in Plan Mode. */
  isPlanning(native: Conversation['id']): Promise<boolean>;
  /** Active plan state and authoritative markdown text (when an executing or handed-in plan is active). */
  activePlan(native: Conversation['id']): Promise<{ on: boolean; ready: string | null; text: string | null }>;
  /**
   * Reconciles an executing plan atomically inside the same transaction as `todo_write`:
   * retires the plan when all todos are completed/cleared OR when the todo list is completely
   * replaced with unrelated tasks (abandonment/supersession). Returns `true` if plan state changed.
   */
  reconcileTodosInTx(
    tx: CommitTx,
    native: Conversation['id'],
    todos: readonly Todo[],
  ): Promise<boolean>;
  /** Clears inherited plan state on a newly forked subagent conversation (subagents inherit read-only independently via `SubagentDoc.parentPlanning`). */
  clearInTx(tx: CommitTx, native: Conversation['id']): Promise<void>;
  /** Emits the plan `changed` event after an atomic transaction updated `PlanDoc`. */
  notifyChanged(native: Conversation['id']): Promise<void>;
};

declare module '../../runtime/module.js' {
  interface ModuleApis {
    plan: PlanApi;
  }
}

function normalizeStepKey(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Whether the conversation plans, the names planning took out of its `modelTools`, `ready` (the plan
 * call ID handed in since), the authoritative plan markdown `text`, and its originating `steps` so
 * completion, clearing, abandonment, or unrelated todo replacement retires the plan atomically.
 * Rewindable like the agent document it changes, so a fork has both as they were at its fork entry.
 */
const PlanDoc = defineDoc<{
  on: boolean;
  removed: string[];
  ready: string | null;
  text?: string | null;
  steps?: string[];
}>({
  kind: 'wivyn.plan',
  version: 1,
  scope: 'conversation',
  history: 'rewindable',
  fork: 'asOf',
  initial: () => ({ on: false, removed: [], ready: null, text: null, steps: [] }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

const PLANNING = [
  'The owner asked you to plan before doing. Until they start your plan you may only inspect, search, ask, or run read-only subagents (`spawn_agent` with default `mode: "shared"` spawns read-only subagents while planning; `mode: "dry_run"` and `followup_task` to writable subagents are blocked).',
  "Understand the task first. Then call plan_ready with the plan, in Markdown and in the owner's language: what you will change, where, and how you will check it. Give its steps too; they become the task list.",
  'Then stop. The owner either asks for changes, and you revise the plan and call plan_ready again, or starts the work.',
].join('\n');
const BLOCKED =
  'Not while planning: this tool can change things, so it waits until the owner starts your plan. Use read-only tools (or `spawn_agent` for read-only investigation), then hand the plan in with plan_ready.';

/**
 * Plan: planning before doing. While a conversation plans, the model is offered only the tools whose effect is `none`
 * (chosen by metadata, so a Module's new tool needs nothing here) and a section says it plans; a call to any other tool,
 * such as one loaded later, is blocked. `plan_ready` hands the plan in, writes its steps to the task list and ends the
 * turn. Turning planning off offers every tool again; the window does that when the owner starts the plan.
 */
export default defineModule(ctx => {
  const conversations = () => ctx.use('conversations');

  async function announce(native: Conversation['id']) {
    const conversationId = await conversations().idOf(native);
    if (conversationId) ctx.emit('changed', { conversationId });
  }

  const isOfferedInPlan = (tool: ModuleTool) =>
    tool.name === PLAN_TOOL ||
    isExploreSafe(tool) ||
    Boolean(tool.waitsOnOwner && effectOf(tool) === 'none') ||
    Boolean(tool.allowInPlan);

  const isAllowedInPlanCall = (tool: ModuleTool | undefined, args: Record<string, unknown>) =>
    Boolean(
      tool &&
        (tool.name === PLAN_TOOL ||
          isExploreSafe(tool) ||
          (tool.waitsOnOwner && effectOf(tool) === 'none') ||
          tool.allowInPlan?.(args)),
    );

  /**
   * Turn planning on or off for one conversation in one commit: the plan state and the agent's `modelTools` change
   * together. Off gives back only the names planning took out; names other writers added since stay.
   */
  async function change(conversation: Conversation, on: boolean) {
    const hidden = on
      ? ctx
          .tools()
          .filter(tool => !isOfferedInPlan(tool))
          .map(tool => tool.name)
      : [];
    const state = await conversation.commit(async tx => {
      const plan = await tx.doc(PlanDoc, conversation.id);
      if (plan.on !== on) {
        const agent = await tx.doc(AgentDoc, conversation.id);
        const next = on
          ? planningTools(agent.modelTools, hidden)
          : { modelTools: workingTools(agent.modelTools, plan.removed), removed: [] };
        if (next.modelTools === undefined) delete agent.modelTools;
        else agent.modelTools = next.modelTools;
        const hadReadyPlan = plan.ready !== null;
        plan.on = on;
        plan.removed = next.removed;
        plan.ready = null;
        if (on) {
          // Starting a new planning session supersedes any previous handed-in plan.
          plan.text = null;
          plan.steps = [];
        } else if (!hadReadyPlan) {
          // Leaving plan mode without handing in a plan abandons any prior plan text.
          plan.text = null;
          plan.steps = [];
        }
      }
      return { on: plan.on, ready: plan.ready };
    }, context);
    await announce(conversation.id);
    return state;
  }

  const ready: ModuleTool = {
    ...defineTool({
      name: PLAN_TOOL,
      description:
        'Hand your plan to the owner: the plan in Markdown and its steps in order. Ends your turn; the owner starts the plan or asks for changes.',
      parameters: Type.Object({
        plan: Type.String({
          minLength: 1,
          maxLength: PLAN_LIMITS.plan,
          description:
            "The plan in Markdown, in the owner's language: what you will change, where, and how you will check it.",
        }),
        steps: Type.Array(Type.String({ minLength: 1, maxLength: PLAN_LIMITS.step }), {
          minItems: 1,
          maxItems: PLAN_LIMITS.steps,
          description: 'The steps in order, each a short imperative sentence. They become the task list.',
        }),
      }),
      // Offered only while planning, through the `modelTools` planning writes.
      callers: ['model'],
      deferred: true,
      replay: 'safe',
      async execute({ plan: planText, steps }, call, context) {
        const todoItems: Todo[] = steps.map(content => ({ content, status: 'pending' }));
        const on = await call.commit(async tx => {
          const plan = await tx.doc(PlanDoc, call.conversationId);
          if (plan.on) {
            plan.ready = call.callId;
            plan.text = planText;
            plan.steps = steps.map(normalizeStepKey).filter(Boolean);
            await ctx.use('todo').writeInTx(tx, call.conversationId, todoItems);
          }
          return plan.on;
        }, context);
        if (!on)
          return {
            isError: true,
            output: [
              {
                type: 'text',
                text: 'Planning is off, so there is no plan to hand in. Carry on with the work.',
              },
            ],
          };
        await ctx.use('todo').notifyChanged(call.conversationId);
        await announce(call.conversationId);
        return {
          output: [
            { type: 'text', text: 'The plan is with the owner. They will start it or ask for changes.' },
          ],
          control: { terminate: true },
        };
      },
    }),
    effect: 'none',
    mutatesState: true,
  };

  return {
    name: 'plan',
    description:
      'plan_ready: plan first. While a conversation plans, Wivyn only looks, then hands in a plan for the owner to start.',
    api: {
      isPlanning: async native => Boolean((await ctx.harness().snapshot(PlanDoc, native, context))?.on),
      activePlan: async native => {
        const saved = await ctx.harness().snapshot(PlanDoc, native, context);
        return {
          on: saved?.on ?? false,
          ready: saved?.ready ?? null,
          text: saved?.text ?? null,
        };
      },
      async reconcileTodosInTx(tx, native, todos) {
        const plan = await tx.doc(PlanDoc, native);
        if (plan.on || !plan.text) return false;
        const allDoneOrCleared = todos.length === 0 || todos.every(item => item.status === 'completed');
        let replacedByUnrelatedTask = false;
        if (!allDoneOrCleared && plan.steps && plan.steps.length > 0) {
          const originating = new Set(plan.steps.map(normalizeStepKey).filter(Boolean));
          if (originating.size > 0) {
            const hasOverlap = todos.some(item => {
              if (item.status === 'completed') return false;
              const key = normalizeStepKey(item.content);
              if (originating.has(key)) return true;
              // A numbered step may be elaborated during execution. Require
              // both its explicit step label and a shared term in the work.
              const label = /^step \d+: /.exec(key)?.[0];
              if (!label) return false;
              const terms = new Set(key.slice(label.length).split(' '));
              return [...originating].some(step => step.startsWith(label) &&
                step.slice(label.length).split(' ').some(term => term.length >= 4 && terms.has(term)));
            });
            if (!hasOverlap) replacedByUnrelatedTask = true;
          }
        }
        if (!allDoneOrCleared && !replacedByUnrelatedTask) return false;
        plan.text = null;
        plan.steps = [];
        return true;
      },
      async clearInTx(tx, native) {
        const plan = await tx.doc(PlanDoc, native);
        plan.on = false;
        plan.removed = [];
        plan.ready = null;
        plan.text = null;
        plan.steps = [];
      },
      notifyChanged: announce,
    } satisfies PlanApi,
    sections: [
      section('plan', async (input, context) =>
        (await input.read.snapshot(PlanDoc, input.conversationId, context))?.on ? PLANNING : undefined,
      ),
    ],
    tools: [ready],
    wraps: [
      {
        all: true,
        wrap: (tool: ModuleTool): ModuleTool => ({
          ...tool,
          async execute(args, call, callCtx) {
            const planning = Boolean((await call.snapshot(PlanDoc, call.conversationId, callCtx))?.on);
            if (planning && !isAllowedInPlanCall(tool, (args ?? {}) as Record<string, unknown>)) {
              return { isError: true, output: [{ type: 'text', text: BLOCKED }] };
            }
            const result = await tool.execute(args, call, callCtx);
            if (planning && result.control?.addTools?.length) {
              const safeAdded = result.control.addTools.filter((name: string) =>
                isExploreSafe(ctx.tool(name)),
              );
              return { ...result, control: { ...result.control, addTools: safeAdded } };
            }
            return result;
          },
        }),
      },
    ],
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call, api, context) => {
          const args = (call.arguments ?? {}) as Record<string, unknown>;
          if (isAllowedInPlanCall(ctx.tool(call.name), args)) return undefined;
          return (await api.snapshot(PlanDoc, api.conversationId, context))?.on
            ? { block: BLOCKED }
            : undefined;
        },
      }),
    ],
    methods: serve(contract, {
      async read({ conversationId }): Promise<PlanState> {
        const conversation = await conversations().resolve(conversationId);
        const saved = await ctx.harness().snapshot(PlanDoc, conversation.id, context);
        return { conversationId, on: saved?.on ?? false, ready: saved?.ready ?? null };
      },
      async set({ conversationId, on }): Promise<PlanState> {
        const conversation = await conversations().resolve(conversationId);
        if ((await conversations().turns(conversationId)).some(turn => turn.status === 'pending'))
          throw new ModuleError('conversation_busy');
        return { conversationId, ...(await change(conversation, on)) };
      },
    }),
  };
});
