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
  '- general: an independent multi-step task that may edit files or run commands in an isolated LayerFS workspace (unavailable while planning).',
  'When launching 2 or more independent subagents in parallel, pass them together in a single `task` call via `tasks: [{ kind, description, prompt }, ...]` so they run concurrently on a shared LayerFS snapshot across all model providers.',
  'A subagent sees nothing of this conversation, so state all needed context and expected deliverables in prompt.',
  'Summarize what matters for the owner; do not spawn a subagent for a single file you can read directly.',
].join('\n');

const SUBAGENT_BLOCKED = 'This tool is not permitted for this subagent role.';

const singleTaskItem = Type.Object({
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

const parameters = Type.Object({
  kind: Type.Optional(singleTaskItem.properties.kind),
  description: Type.Optional(singleTaskItem.properties.description),
  prompt: Type.Optional(singleTaskItem.properties.prompt),
  tasks: Type.Optional(Type.Array(singleTaskItem, {
    minItems: 1,
    maxItems: TASK_LIMITS.maxBatch,
    description: 'Launch multiple independent subagents concurrently in one call (shared LayerFS snapshot for general tasks). Preferred whenever delegating 2+ parallel tasks.',
  })),
});

type TaskItemInput = { kind: TaskKind; description: string; prompt: string };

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
      description: 'Run one or more single-level subagents in isolated child conversations and return their reports. '
        + '`explore` is strictly read-only; `general` gets working tools in an isolated LayerFS workspace. '
        + 'Pass `tasks: [...]` to run multiple subagents concurrently in a single call on a shared LayerFS snapshot.',
      parameters,
      replay: 'safe',
      executionMode: 'parallel',
      async execute(rawArgs, api, callCtx) {
        const selfSubagent = await api.snapshot(SubagentDoc, api.conversationId, callCtx);
        if (selfSubagent?.role !== null && selfSubagent?.role !== undefined) {
          return { isError: true, output: [{ type: 'text', text: 'Subagents cannot spawn nested subagents.' }] };
        }

        const isBatch = Array.isArray(rawArgs.tasks) && rawArgs.tasks.length > 0;
        let items: TaskItemInput[];
        if (isBatch) {
          items = rawArgs.tasks!;
        } else if (rawArgs.kind && rawArgs.description && rawArgs.prompt) {
          items = [{ kind: rawArgs.kind, description: rawArgs.description, prompt: rawArgs.prompt }];
        } else {
          return {
            isError: true,
            output: [{ type: 'text', text: 'Provide either `tasks: [{ kind, description, prompt }, ...]` or single-task `kind`, `description`, and `prompt`.' }],
          };
        }

        const parentPlanning = ctx.has('plan') ? await ctx.use('plan').isPlanning(api.conversationId) : false;
        if (parentPlanning && items.some(item => item.kind !== 'explore')) {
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
        const agentTools = (await api.agent(callCtx)).tools;

        // Stable across crash-recovery reruns so child conversations and requestIds are reused idempotently.
        const requestIds: string[] = isBatch
          ? await api.memo('batchRequests', items.map(() => randomUUID()), callCtx)
          : [await api.memo('request', randomUUID(), callCtx)];
        const batchKey = isBatch
          ? await api.memo('batchKey', randomUUID(), callCtx)
          : requestIds[0]!;
        const turnKey = `${parent}:${rootRequestId ?? batchKey}`;

        // 1. Acquire isolated LayerFS workspaces concurrently so all `general` subagents in this batch share one snapshot.
        const leases: Array<WorkspaceLease | null> = new Array(items.length).fill(null);
        try {
          await Promise.all(items.map(async (item, index) => {
            if (item.kind === 'general' && projectCwd) {
              const branch = `t-${randomBytes(4).toString('hex')}`;
              leases[index] = await workspaces.acquire({ turnKey, projectCwd, branch });
            }
          }));

          // 2. Atomically create or reuse all child conversations in one commit (avoids concurrent scan races).
          const children = await api.commit(async tx => {
            const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, items.length)).items.map(c => c.id);
            const result: Array<{ native: Conversation['id']; conversationId: string }> = [];
            for (let i = 0; i < items.length; i++) {
              const item = items[i]!;
              const childCwd = leases[i]?.mountPath ?? projectCwd ?? undefined;
              const offeredTools = toolsFor(item.kind, parentPlanning, agentTools);
              const existingNative = existing[i];
              const native = existingNative ?? (await tx.createConversation({ ownership: { kind: 'task', taskId: api.taskId } })).id;
              if (!existingNative) {
                await configure(tx, native, {
                  tools: offeredTools,
                  instructions: INSTRUCTIONS[item.kind],
                  ...(childCwd ? { cwd: childCwd } : {}),
                });
              } else if (childCwd) {
                await configure(tx, native, { cwd: childCwd });
              }
              const subDoc = await tx.doc(SubagentDoc, native);
              subDoc.role = item.kind;
              subDoc.parentConversationId = parent;
              subDoc.parentPlanning = parentPlanning;
              const conversationId = await conversations().child(tx, native, {
                parent,
                title: item.description.trim(),
                requestId: requestIds[i]!,
                message: item.prompt,
              });
              result.push({ native, conversationId });
            }
            return result;
          }, callCtx);

          type ChildOutcome = {
            conversationId: string;
            kind: TaskKind;
            description: string;
            changedFiles?: string[];
            conflictFiles?: string[];
            text?: string;
            conflictReport?: string;
            error?: string;
          };

          const childStates: ChildOutcome[] = items.map((item, i) => ({
            conversationId: children[i]!.conversationId,
            kind: item.kind,
            description: item.description.trim(),
          }));

          type DetailsValue = Parameters<typeof api.details>[0];
          const buildDetails = (): DetailsValue => {
            if (!isBatch) {
              const single = childStates[0]!;
              const parsed = TaskDetailsSchema.parse({
                conversationId: single.conversationId,
                kind: single.kind,
                ...(single.changedFiles?.length ? { changedFiles: single.changedFiles } : {}),
                ...(single.conflictFiles?.length ? { conflictFiles: single.conflictFiles } : {}),
              });
              return {
                conversationId: parsed.conversationId ?? single.conversationId,
                kind: parsed.kind ?? single.kind,
                ...(parsed.changedFiles ? { changedFiles: parsed.changedFiles } : {}),
                ...(parsed.conflictFiles ? { conflictFiles: parsed.conflictFiles } : {}),
              };
            }
            const allChanged = [...new Set(childStates.flatMap(c => c.changedFiles ?? []))];
            const allConflicts = [...new Set(childStates.flatMap(c => c.conflictFiles ?? []))];
            const parsed = TaskDetailsSchema.parse({
              ...(childStates[0] ? { conversationId: childStates[0].conversationId } : {}),
              ...(allChanged.length ? { changedFiles: allChanged } : {}),
              ...(allConflicts.length ? { conflictFiles: allConflicts } : {}),
              tasks: childStates.map(c => ({
                conversationId: c.conversationId,
                kind: c.kind,
                description: c.description,
                ...(c.changedFiles?.length ? { changedFiles: c.changedFiles } : {}),
                ...(c.conflictFiles?.length ? { conflictFiles: c.conflictFiles } : {}),
                ...(c.error ? { error: c.error } : {}),
              })),
            });
            return parsed as DetailsValue;
          };

          await api.details(buildDetails(), callCtx);

          const runChild = async (index: number): Promise<void> => {
            const item = items[index]!;
            const child = children[index]!;
            const lease = leases[index];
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
              const submission = await handle.submit({ type: 'input', content: item.prompt, requestId: requestIds[index]! }, callCtx);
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
                      projectCwd: lease.projectCwd,
                      edits,
                    });
                  } else {
                    await applyDirectly(lease.projectCwd, edits);
                  }
                });

                if (applied.changedFiles.length) childStates[index]!.changedFiles = applied.changedFiles;
                if (applied.conflictFiles.length) childStates[index]!.conflictFiles = applied.conflictFiles;
                if (applied.changedFiles.length || applied.conflictFiles.length) {
                  await api.details(buildDetails(), callCtx);
                }
                if (applied.conflictFiles.length) {
                  conflictReport = `\n\n[LayerFS merge conflicts — NOT written to host, please resolve manually]\n${applied.conflictDetails.join('\n')}`;
                }
              }

              const { messages } = await conversations().messages(child.conversationId);
              const answer = messages.filter(m => m.role === 'wivyn').at(-1)?.text;
              childStates[index]!.text = answer || 'The subagent finished without an answer.';
              childStates[index]!.conflictReport = conflictReport;
            } catch (error) {
              if (callCtx.abortSignal?.aborted) {
                await cleanupOnAbort();
              }
              if (!isBatch) throw error;
              childStates[index]!.error = error instanceof Error ? error.message : String(error);
              await api.details(buildDetails(), callCtx);
            } finally {
              childMounts.delete(child.native);
              callCtx.abortSignal?.removeEventListener('abort', onAbort);
            }
          };

          // 3. Execute all subagents concurrently.
          if (!isBatch) {
            await runChild(0);
            const single = childStates[0]!;
            return {
              output: [{ type: 'text', text: (single.text ?? '') + (single.conflictReport ?? '') }],
              details: buildDetails(),
            };
          }

          await Promise.all(items.map((_, index) => runChild(index)));
          const allFailed = childStates.every(c => Boolean(c.error));
          const sections = childStates.map((c, idx) => {
            const header = `### [${idx + 1}/${childStates.length}] ${c.description} (${c.kind})`;
            if (c.error) return `${header}\n[Error] ${c.error}`;
            return `${header}\n${c.text ?? ''}${c.conflictReport ?? ''}`;
          });
          return {
            ...(allFailed ? { isError: true } : {}),
            output: [{ type: 'text', text: sections.join('\n\n') }],
            details: buildDetails(),
          };
        } finally {
          await Promise.all(leases.map(lease => lease ? lease.release() : Promise.resolve()));
        }
      },
    }),
    effect: 'unknown',
    allowInPlan: args => {
      if (Array.isArray(args.tasks) && args.tasks.length > 0) {
        return args.tasks.every((item: { kind?: unknown }) => item?.kind === 'explore');
      }
      return args.kind === 'explore';
    },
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
