import { randomUUID } from 'node:crypto';
import { configure, type ToolRegistration } from '@earendil-works/pi-durable';
import { TASK_LIMITS, TASK_TOOL, TaskDetailsSchema, type TaskKind } from '@wivyn/protocol';
import {
  BACKGROUND_CONTEXT,
  defineDoc,
  defineModule,
  defineTool,
  isExploreSafe,
  section,
  Type,
  type ModuleTool,
} from '../../runtime/module.js';

type SubagentState = {
  role: TaskKind | null;
  parentConversationId: string | null;
  parentPlanning: boolean;
};

const SubagentDoc = defineDoc<SubagentState>({
  kind: 'wivyn.subagent',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ role: null, parentConversationId: null, parentPlanning: false }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

const INSTRUCTIONS: Record<TaskKind, string> = {
  explore: 'You are a read-only exploration subagent Wivyn started to investigate one question. You can read and search, never modify files or control processes. '
    + 'Work autonomously: nobody can answer questions here. Finish with one concise report containing your findings, exact file paths with line numbers, and anything still uncertain.',
  general: 'You are an execution subagent Wivyn started for one self-contained task. Work autonomously: nobody can answer questions here. '
    + 'Complete the task, verify the result, and finish with one concise report: what you did, the files you changed, and anything left undone.',
};

const GUIDE = [
  'Use task to delegate a self-contained slice of work to a subagent so broad exploration or independent multi-step work stays out of this conversation\'s context.',
  '- explore: read-only codebase search and investigation ("where is X handled", "how does Y work"). Safe during planning.',
  '- general: an independent multi-step task that may edit files or run commands (unavailable while planning).',
  'Call several task tools in one turn to run them in parallel. A subagent sees nothing of this conversation, so state all needed context and expected deliverables in prompt.',
  'Summarize what matters for the owner; do not spawn a subagent for a single file you can read directly.',
].join('\n');

const SUBAGENT_BLOCKED = 'This tool is not permitted for this subagent role.';

const parameters = Type.Object({
  kind: Type.Union([Type.Literal('explore'), Type.Literal('general')], {
    description: 'explore: read and search only. general: working tools except task and owner prompts.',
  }),
  description: Type.String({
    minLength: 1,
    maxLength: TASK_LIMITS.description,
    description: 'Short label (3–8 words) shown in the trace.',
  }),
  prompt: Type.String({
    minLength: 1,
    maxLength: TASK_LIMITS.prompt,
    description: 'Complete instructions, context, and what the subagent should report back.',
  }),
});

export default defineModule(ctx => {
  const conversations = () => ctx.use('conversations');

  const isPermittedForSubagent = (role: TaskKind, parentPlanning: boolean, tool: ModuleTool | undefined): boolean => {
    if (!tool || tool.name === TASK_TOOL || tool.waitsOnOwner) return false;
    const owner=ctx.toolModule(tool.name);
    if(owner?.rootOnly || owner?.name==='memory' && tool.name!=='memory_recall')return false;
    if (role === 'explore' || parentPlanning) return isExploreSafe(tool);
    return true;
  };

  const toolsFor = (kind: TaskKind, parentPlanning: boolean, offered: readonly ToolRegistration[]) =>
    offered.filter(item => isPermittedForSubagent(kind, parentPlanning, ctx.tool(item.name)));

  const taskTool: ModuleTool = {
    ...defineTool({
      name: TASK_TOOL,
      description: 'Run a single-level subagent in an isolated child conversation and return its final report. '
        + '`explore` is strictly read-only; `general` can use working tools. Multiple calls in one turn run in parallel.',
      parameters,
      replay: 'safe',
      executionMode: 'parallel',
      async execute({ kind, description, prompt }, api, callCtx) {
        const selfSubagent = await api.snapshot(SubagentDoc, api.conversationId, callCtx);
        if (selfSubagent?.role !== null && selfSubagent?.role !== undefined) {
          return { isError: true, output: [{ type: 'text', text: 'Subagents cannot spawn nested subagents.' }] };
        }

        const parentPlanning = ctx.has('plan') ? await ctx.use('plan').isPlanning(api.conversationId) : false;
        if (parentPlanning && kind !== 'explore') {
          return {
            isError: true,
            output: [{ type: 'text', text: 'Not while planning: `task` may only run with `kind: "explore"` until the owner starts your plan.' }],
          };
        }

        const parent = await conversations().idOf(api.conversationId);
        if (!parent) throw new Error('This conversation is not registered.');

        // Stable across crash-recovery reruns so the same child conversation and requestId are reused idempotently.
        const requestId = await api.memo('request', randomUUID(), callCtx);
        const offeredTools = toolsFor(kind, parentPlanning, (await api.agent(callCtx)).tools);

        const child = await api.commit(async tx => {
          const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0]?.id;
          const native = existing ?? (await tx.createConversation({ ownership: { kind: 'task', taskId: api.taskId } })).id;
          if (!existing) {
            await configure(tx, native, { tools: offeredTools, instructions: INSTRUCTIONS[kind] });
          }
          const subDoc = await tx.doc(SubagentDoc, native);
          subDoc.role = kind;
          subDoc.parentConversationId = parent;
          subDoc.parentPlanning = parentPlanning;
          const conversationId = await conversations().child(tx, native, {
            parent,
            title: description.trim(),
            requestId,
            message: prompt,
          });
          return { native, conversationId };
        }, callCtx);

        const details = TaskDetailsSchema.parse({ conversationId: child.conversationId, kind });
        await api.details(details, callCtx);

        const handle = await api.conversation(child.native, callCtx);
        if (!handle) throw new Error('Subagent conversation is unavailable.');

        const cleanupOnAbort = async () => {
          await handle.abort(BACKGROUND_CONTEXT).catch(() => {});
          if (ctx.has('processes')) {
            await ctx.use('processes').killForChild(child.conversationId).catch(() => {});
          }
        };

        const onAbort = () => { void cleanupOnAbort(); };
        callCtx.abortSignal?.addEventListener('abort', onAbort, { once: true });
        try {
          if (callCtx.abortSignal?.aborted) {
            await cleanupOnAbort();
            throw new Error('Subagent cancelled.');
          }
          const submission = await handle.submit({ type: 'input', content: prompt, requestId }, callCtx);
          const outcome = await submission.wait(callCtx);
          if (outcome.status !== 'done') {
            if (outcome.reason === 'aborted' && ctx.has('processes')) {
              await ctx.use('processes').killForChild(child.conversationId).catch(() => {});
            }
            throw new Error(`The subagent stopped without an answer (${outcome.reason}).`);
          }
          const { messages } = await conversations().messages(child.conversationId);
          const answer = messages.filter(m => m.role === 'wivyn').at(-1)?.text;
          return {
            output: [{ type: 'text', text: answer || 'The subagent finished without an answer.' }],
            details,
          };
        } catch (error) {
          if (callCtx.abortSignal?.aborted) {
            await cleanupOnAbort();
          }
          throw error;
        } finally {
          callCtx.abortSignal?.removeEventListener('abort', onAbort);
        }
      },
    }),
    effect: 'unknown',
    allowInPlan: args => args.kind === 'explore',
  };

  return {
    name: 'task',
    description: 'task: single-level explore and general subagents in isolated child conversations.',
    tools: [taskTool],
    sections: [section('task', input => input.agent.tools.some(t => t.name === TASK_TOOL) ? GUIDE : undefined)],
    wraps: [{
      all: true,
      wrap: (tool: ModuleTool): ModuleTool => ({
        ...tool,
        async execute(args, call, callCtx) {
          const sub = await call.snapshot(SubagentDoc, call.conversationId, callCtx);
          if (sub?.role) {
            if (!isPermittedForSubagent(sub.role, sub.parentPlanning, ctx.tool(tool.name))) {
              return { isError: true, output: [{ type: 'text', text: SUBAGENT_BLOCKED }] };
            }
            const result = await tool.execute(args, call, callCtx);
            if (result.control?.addTools?.length) {
              const safeAdded = result.control.addTools.filter((name: string) => isPermittedForSubagent(sub.role!, sub.parentPlanning, ctx.tool(name)));
              return { ...result, control: { ...result.control, addTools: safeAdded } };
            }
            return result;
          }
          return tool.execute(args, call, callCtx);
        },
      }),
    }],
  };
});
