import { randomUUID } from 'node:crypto';
import { configure, type ToolRegistration } from '@earendil-works/pi-durable';
import { TASK_LIMITS, TASK_TOOL, TaskDetailsSchema, type TaskKind } from '@wivyn/accord';
import { defineTool, defineVine, effectOf, section, Type, type VineTool } from '@wivyn/vine';
import type { ConversationsApi } from '../conversations/index.js';

/** What a subagent is told on top of the prompt every conversation has. */
const INSTRUCTIONS: Record<TaskKind, string> = {
  explore: 'You are a subagent Wivyn started to look into one question. You can read and search, not change anything. '
    + 'Work on your own: nobody will answer a question here. End with one answer that has what was asked: the findings, '
    + 'file paths with line numbers, and what you could not find or are unsure of.',
  general: 'You are a subagent Wivyn started for one task. Work on your own: nobody will answer a question here. Do the task, '
    + 'check the result, then end with one answer: what you did, the files you changed, and anything left undone.',
};

const GUIDE = [
  'Use task to hand a self-contained piece of work to a subagent; its reading stays out of this conversation.',
  '- explore: broad searches and questions about code or files ("where is X handled", "how does Y work"). It can only read and search.',
  '- general: an independent task of several steps, which may change files.',
  'Start several in one reply to run them in parallel. A subagent sees nothing of this conversation: the prompt must say everything it needs and what to report.',
  'The owner does not see its answer, so tell them what matters. Do not use it for a file you can simply read yourself.',
].join('\n');

const parameters = Type.Object({
  kind: Type.Union([Type.Literal('explore'), Type.Literal('general')], { description: 'explore: read and search only. general: every tool; may change files.' }),
  description: Type.String({ minLength: 1, maxLength: TASK_LIMITS.description, description: 'Three to six words on what the subagent does, shown to the owner.' }),
  prompt: Type.String({ minLength: 1, maxLength: TASK_LIMITS.prompt, description: 'The whole task: what to do, what is known, and what to report.' }),
});

/**
 * Task: subagents. Each `task` call runs a child conversation that its tool call owns, so stopping the turn stops it,
 * and returns the child's answer. The child starts with this conversation's agent and Vines, so it has the same prompt
 * sections and memory; `explore` keeps only the tools whose effect is `none`, neither kind gets a tool that waits on
 * the owner, and neither gets `task`, so there is one level. The child is registered with the conversations Vine as a child: readable, never listed.
 */
export default defineVine(ctx => {
  const conversations = () => ctx.use<ConversationsApi>('conversations');

  /**
   * The tools a subagent of `kind` gets, chosen by their metadata from those this conversation offers: none that waits
   * on the owner, since nobody answers a subagent, and for `explore` only those whose effect is `none`.
   */
  const toolsFor = (kind: TaskKind, offered: readonly ToolRegistration[]) => offered.filter(tool => {
    const registered = ctx.tool(tool.name);
    return tool.name !== TASK_TOOL && !registered?.waitsOnOwner && (kind === 'general' || effectOf(registered) === 'none');
  });

  const task: VineTool = {
    ...defineTool({
      name: TASK_TOOL,
      description: 'Run a subagent on a self-contained task and get its answer. kind explore can only read and search; kind general can use every tool. '
        + 'Several task calls in one reply run at the same time.',
      parameters,
      replay: 'safe',
      executionMode: 'parallel',
      async execute({ kind, description, prompt }, api, context) {
        const parent = await conversations().idOf(api.conversationId);
        if (!parent) throw new Error('this conversation is not registered');
        // Kept across a rerun after a restart, so the same child gets the same message once.
        const requestId = await api.memo('request', randomUUID(), context);
        const tools = toolsFor(kind, (await api.agent(context)).tools);
        const child = await api.commit(async tx => {
          const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0]?.id;
          const native = existing ?? (await tx.createConversation({ ownership: { kind: 'task', taskId: api.taskId } })).id;
          if (!existing) await configure(tx, native, { tools, instructions: INSTRUCTIONS[kind] });
          return { native, conversationId: await conversations().child(tx, native, { parent, title: description, requestId, message: prompt }) };
        }, context);
        const details = TaskDetailsSchema.parse({ conversationId: child.conversationId, kind });
        await api.details(details, context);
        const handle = await api.conversation(child.native, context);
        if (!handle) throw new Error('the subagent conversation is gone');
        const settled = await (await handle.submit({ type: 'input', content: prompt, requestId }, context)).wait(context);
        if (settled.status !== 'done') throw new Error(`the subagent stopped without an answer (${settled.reason})`);
        const answer = (await conversations().messages(child.conversationId)).messages.filter(message => message.role === 'wivyn').at(-1)?.text;
        return { output: [{ type: 'text', text: answer || 'The subagent finished without an answer.' }], details };
      },
    }),
    effect: 'unknown',
  };

  return {
    name: 'task',
    description: 'task: subagents that explore or work on their own in a child conversation.',
    tools: [task],
    // Only where task is offered: a subagent, which has no task tool, is not told about it.
    sections: [section('task', input => input.agent.tools.some(tool => tool.name === TASK_TOOL) ? GUIDE : undefined)],
  };
});
