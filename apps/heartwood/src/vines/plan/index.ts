import { AgentDoc, ToolTask, type Conversation } from '@earendil-works/pi-durable';
import { plan as contract, PLAN_LIMITS, PLAN_TOOL, serve, VineError, type PlanState } from '@wivyn/accord';
import { BACKGROUND_CONTEXT as context, defineDoc, defineTool, defineVine, effectOf, hook, section, Type, type VineTool } from '@wivyn/vine';
import type { ConversationsApi } from '../conversations/index.js';
import type { TodoApi } from '../todo/index.js';
import { planningTools, workingTools } from './tools.js';

/**
 * Whether the conversation plans, the names planning took out of its `modelTools`, and `ready`, the plan handed in
 * since. Rewindable like the agent document it changes, so a fork has both as they were at its fork entry.
 */
const PlanDoc = defineDoc<{ on: boolean; removed: string[]; ready: string | null }>({
  kind: 'wivyn.plan', version: 1, scope: 'conversation', history: 'rewindable', fork: 'asOf',
  initial: () => ({ on: false, removed: [], ready: null }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

const PLANNING = [
  'The owner asked you to plan before doing. Until they start your plan you are offered only tools that change nothing: look, search and ask.',
  'Understand the task first. Then call plan_ready with the plan, in Markdown and in the owner\'s language: what you will change, where, and how you will check it. Give its steps too; they become the task list.',
  'Then stop. The owner either asks for changes, and you revise the plan and call plan_ready again, or starts the work.',
].join('\n');
const BLOCKED = 'Not while planning: this tool can change things, so it waits until the owner starts your plan. Hand the plan in with plan_ready.';

/**
 * Plan: planning before doing. While a conversation plans, the model is offered only the tools whose effect is `none`
 * (chosen by metadata, so a Vine's new tool needs nothing here) and a section says it plans; a call to any other tool,
 * such as one loaded later, is blocked. `plan_ready` hands the plan in, writes its steps to the task list and ends the
 * turn. Turning planning off offers every tool again; the window does that when the owner starts the plan.
 */
export default defineVine(ctx => {
  const conversations = () => ctx.use<ConversationsApi>('conversations');

  async function announce(native: Conversation['id']) {
    const conversationId = await conversations().idOf(native);
    if (conversationId) ctx.emit('changed', { conversationId });
  }

  /**
   * Turn planning on or off for one conversation in one commit: the plan state and the agent's `modelTools` change
   * together. Off gives back only the names planning took out; names other writers added since stay.
   */
  async function change(conversation: Conversation, on: boolean) {
    const hidden = on ? ctx.tools().filter(tool => effectOf(tool) !== 'none').map(tool => tool.name) : [];
    const state = await conversation.commit(async tx => {
      const plan = await tx.doc(PlanDoc, conversation.id);
      if (plan.on !== on) {
        const agent = await tx.doc(AgentDoc, conversation.id);
        const next = on ? planningTools(agent.modelTools, hidden) : { modelTools: workingTools(agent.modelTools, plan.removed), removed: [] };
        if (next.modelTools === undefined) delete agent.modelTools; else agent.modelTools = next.modelTools;
        plan.on = on;
        plan.removed = next.removed;
        plan.ready = null;
      }
      return { on: plan.on, ready: plan.ready };
    }, context);
    await announce(conversation.id);
    return state;
  }

  const ready: VineTool = {
    ...defineTool({
      name: PLAN_TOOL,
      description: 'Hand your plan to the owner: the plan in Markdown and its steps in order. Ends your turn; the owner starts the plan or asks for changes.',
      parameters: Type.Object({
        plan: Type.String({ minLength: 1, maxLength: PLAN_LIMITS.plan, description: 'The plan in Markdown, in the owner\'s language: what you will change, where, and how you will check it.' }),
        steps: Type.Array(Type.String({ minLength: 1, maxLength: PLAN_LIMITS.step }), { minItems: 1, maxItems: PLAN_LIMITS.steps, description: 'The steps in order, each a short imperative sentence. They become the task list.' }),
      }),
      // Offered only while planning, through the `modelTools` planning writes.
      deferred: true,
      replay: 'safe',
      async execute({ steps }, call, context) {
        const on = await call.commit(async tx => {
          const plan = await tx.doc(PlanDoc, call.conversationId);
          if (plan.on) plan.ready = call.callId;
          return plan.on;
        }, context);
        if (!on) return { isError: true, output: [{ type: 'text', text: 'Planning is off, so there is no plan to hand in. Carry on with the work.' }] };
        await ctx.use<TodoApi>('todo').write(call, steps.map(content => ({ content, status: 'pending' })), context);
        await announce(call.conversationId);
        return { output: [{ type: 'text', text: 'The plan is with the owner. They will start it or ask for changes.' }], control: { terminate: true } };
      },
    }),
    effect: 'none',
  };

  return {
    name: 'plan',
    description: 'plan_ready: plan first. While a conversation plans, Wivyn only looks, then hands in a plan for the owner to start.',
    requires: ['todo'],
    sections: [section('plan', async (input, context) => (await input.read.snapshot(PlanDoc, input.conversationId, context))?.on ? PLANNING : undefined)],
    tools: [ready],
    hooks: [hook(ToolTask, {
      beforeTool: async (call, api, context) => {
        if (effectOf(ctx.tool(call.name)) === 'none') return undefined;
        return (await api.snapshot(PlanDoc, api.conversationId, context))?.on ? { block: BLOCKED } : undefined;
      },
    })],
    methods: serve(contract, {
      async read({ conversationId }): Promise<PlanState> {
        const conversation = await conversations().resolve(conversationId);
        const saved = await ctx.harness().snapshot(PlanDoc, conversation.id, context);
        return { conversationId, on: saved?.on ?? false, ready: saved?.ready ?? null };
      },
      async set({ conversationId, on }): Promise<PlanState> {
        const conversation = await conversations().resolve(conversationId);
        if ((await conversations().turns(conversationId)).some(turn => turn.status === 'pending')) throw new VineError('conversation_busy');
        return { conversationId, ...await change(conversation, on) };
      },
    }),
    /** Off, the Vine can no longer give a planning conversation its tools back, so it does so now. */
    async retire() {
      for (const { conversationId } of await conversations().list()) {
        const conversation = await conversations().resolve(conversationId);
        if ((await ctx.harness().snapshot(PlanDoc, conversation.id, context))?.on) await change(conversation, false);
      }
    },
  };
});
