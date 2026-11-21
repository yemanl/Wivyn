import { randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { configure, type Conversation, type ToolRegistration } from '@earendil-works/pi-durable';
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
import {
  remapHostPathToWorkspace,
  TurnWorkspaceManager,
  type WorkspaceFileEdit,
  type WorkspaceLease,
} from './workspace.js';

export type TaskApi = {
  /** Whether `cwd` points inside an active LayerFS subagent workspace managed by this core instance. */
  isIsolatedWorkspace(cwd: string | null | undefined): boolean;
};

declare module '../../runtime/module.js' {
  interface ModuleApis { task: TaskApi }
}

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
  general: 'You are an execution subagent Wivyn started for one self-contained task in an isolated LayerFS workspace. '
    + 'Work autonomously using relative paths inside your current working directory: nobody can answer questions here. '
    + 'Your non-conflicting file changes are automatically merged back to the host project when you finish. '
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
  const workspaces = new TurnWorkspaceManager(() => ctx.directory);
  const childMounts = new Map<Conversation['id'], { projectCwd: string; mountPath: string }>();

  const applyDirectly = async (projectCwd: string, edits: readonly WorkspaceFileEdit[]): Promise<void> => {
    for (const edit of edits) {
      const target = join(projectCwd, edit.relPath);
      if (edit.action === 'delete') {
        await rm(target, { force: true });
      } else {
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, edit.content, { mode: edit.mode || 0o644 });
        if (edit.mode) await chmod(target, edit.mode).catch(() => {});
      }
    }
  };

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

        const parentInfo = (await conversations().workspaces()).find(c => c.conversationId === parent);
        const projectCwd = parentInfo?.project?.cwd ?? null;
        const activeTurn = await conversations().activeTurnOf(api.conversationId);
        const rootRequestId = activeTurn?.rootRequestId ?? null;

        // Stable across crash-recovery reruns so the same child conversation and requestId are reused idempotently.
        const requestId = await api.memo('request', randomUUID(), callCtx);
        const offeredTools = toolsFor(kind, parentPlanning, (await api.agent(callCtx)).tools);

        let lease: WorkspaceLease | null = null;
        if (kind === 'general' && projectCwd) {
          const branch = `t-${randomBytes(4).toString('hex')}`;
          lease = await workspaces.acquire({
            turnKey: `${parent}:${rootRequestId ?? requestId}`,
            projectCwd,
            branch,
          });
        }

        const childCwd = lease?.mountPath ?? projectCwd ?? undefined;
        try {
          const child = await api.commit(async tx => {
            const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0]?.id;
            const native = existing ?? (await tx.createConversation({ ownership: { kind: 'task', taskId: api.taskId } })).id;
            if (!existing) {
              await configure(tx, native, {
                tools: offeredTools,
                instructions: INSTRUCTIONS[kind],
                ...(childCwd ? { cwd: childCwd } : {}),
              });
            } else if (childCwd) {
              await configure(tx, native, { cwd: childCwd });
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

          const encodeDetails = (input: {
            conversationId: string;
            kind: TaskKind;
            changedFiles?: string[];
            conflictFiles?: string[];
          }): Record<string, string | string[]> => {
            const parsed = TaskDetailsSchema.parse(input);
            return {
              conversationId: parsed.conversationId,
              kind: parsed.kind,
              ...(parsed.changedFiles ? { changedFiles: parsed.changedFiles } : {}),
              ...(parsed.conflictFiles ? { conflictFiles: parsed.conflictFiles } : {}),
            };
          };

          let details = encodeDetails({ conversationId: child.conversationId, kind });
          await api.details(details, callCtx);

          const handle = await api.conversation(child.native, callCtx);
          if (!handle) throw new Error('Subagent conversation is unavailable.');
          if (lease) {
            childMounts.set(child.native, { projectCwd: lease.projectCwd, mountPath: lease.mountPath });
          }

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

            let conflictReport = '';
            if (lease) {
              const applied = await lease.finalize(async edits => {
                if (ctx.has('changes') && rootRequestId) {
                  await ctx.use('changes').applySubagentChanges({
                    rootConversationId: parent,
                    rootRequestId,
                    projectCwd: lease!.projectCwd,
                    edits,
                  });
                } else {
                  await applyDirectly(lease!.projectCwd, edits);
                }
              });

              if (applied.changedFiles.length || applied.conflictFiles.length) {
                details = encodeDetails({
                  conversationId: child.conversationId,
                  kind,
                  ...(applied.changedFiles.length ? { changedFiles: applied.changedFiles } : {}),
                  ...(applied.conflictFiles.length ? { conflictFiles: applied.conflictFiles } : {}),
                });
                await api.details(details, callCtx);
              }
              if (applied.conflictFiles.length) {
                conflictReport = `\n\n[LayerFS merge conflicts — NOT written to host, please resolve manually]\n${applied.conflictDetails.join('\n')}`;
              }
            }

            const { messages } = await conversations().messages(child.conversationId);
            const answer = messages.filter(m => m.role === 'wivyn').at(-1)?.text;
            return {
              output: [{ type: 'text', text: (answer || 'The subagent finished without an answer.') + conflictReport }],
              details,
            };
          } catch (error) {
            if (callCtx.abortSignal?.aborted) {
              await cleanupOnAbort();
            }
            throw error;
          } finally {
            childMounts.delete(child.native);
            callCtx.abortSignal?.removeEventListener('abort', onAbort);
          }
        } finally {
          if (lease) await lease.release();
        }
      },
    }),
    effect: 'unknown',
    allowInPlan: args => args.kind === 'explore',
  };

  return {
    name: 'task',
    description: 'task: single-level explore and general subagents with LayerFS 2.0 parallel workspace isolation.',
    api: {
      isIsolatedWorkspace: cwd => workspaces.isManagedMountPath(cwd),
    } satisfies TaskApi,
    async stop() {
      await workspaces.cleanupAll();
    },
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
            const mount = childMounts.get(call.conversationId);
            let effectiveArgs = args;
            if (mount && args && typeof args === 'object' && !Array.isArray(args)) {
              const obj = args as Record<string, unknown>;
              const remapped: Record<string, unknown> = { ...obj };
              let changed = false;
              for (const key of ['path', 'cwd'] as const) {
                if (typeof obj[key] === 'string') {
                  const next = remapHostPathToWorkspace(obj[key], mount.projectCwd, mount.mountPath);
                  if (next !== obj[key]) {
                    remapped[key] = next;
                    changed = true;
                  }
                }
              }
              if (changed) effectiveArgs = remapped;
            }
            const result = await tool.execute(effectiveArgs, call, callCtx);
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
