import type { TaskBriefingOptions, TaskOrigin } from './ledger.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { configure, ToolTask, type Conversation, type ToolRegistration } from '@earendil-works/pi-durable';
import { TASK_LIMITS, TASK_TOOL, TaskDetailsSchema, type TaskKind, type TaskMode } from '@wivyn/protocol';
import { CODEMODE_TOOL_NAME } from '../../runtime/codemode-evidence.js';
import {
  BACKGROUND_CONTEXT,
  defineDoc,
  defineModule,
  defineTool,
  effectOf,
  hook,
  isExploreSafe,
  type ModuleTool,
  section,
  Type,
} from '../../runtime/module.js';
import {
  createBackgroundTaskManager,
  formatDispatchResult,
  formatTaskDetail,
  formatTaskList,
  type SubagentState,
} from './background.js';
import {
  applyEditsDirectly,
  buildTaskDetailsPayload,
  type ChildOutcome,
  formatWorkspaceNotes,
  remapSubagentToolArgs,
} from './helpers.js';
import { type BackgroundTaskRecord, openTasksLedger, type TasksLedger } from './ledger.js';
import {
  TurnWorkspaceManager,
  type WorkspaceFileEdit,
  type WorkspaceLease,
} from './workspace.js';

export type TaskApi = {
  onDispatch(listener: (task: BackgroundTaskRecord) => void): () => void;
  /** Whether `cwd` points inside an active LayerFS subagent workspace managed by this core instance. */
  isIsolatedWorkspace(cwd: string | null | undefined): boolean;
  /** List background tasks owned by `ownerConversationId`, newest first. */
  listTasks(ownerConversationId: string, options?: { limit?: number }): BackgroundTaskRecord[];
  /** List queued/running and unreported finished/failed background tasks owned by `ownerConversationId`, filtered in SQL before LIMIT. */
  listActiveOrUnreportedTasks(
    ownerConversationId: string,
    options?: { limit?: number },
  ): { readonly tasks: BackgroundTaskRecord[]; readonly total: number };
  taskIdForReport(conversationId: string, requestId: string): string | undefined;
  /** Read-only cross-conversation task query with an exclusive (timestamp, ID) cursor in either time order. */
  listTasksForBriefing(options?: TaskBriefingOptions): BackgroundTaskRecord[];
  /** Get one background task if owned by `ownerConversationId`. */
  getTask(ownerConversationId: string, taskId: string): BackgroundTaskRecord | undefined;
  /** Stop a background task if owned by `ownerConversationId` (idempotent on terminal tasks). */
  stopTask(ownerConversationId: string, taskId: string): Promise<BackgroundTaskRecord | undefined>;
};

declare module '../../runtime/module.js' {
  interface ModuleApis {
    task: TaskApi;
  }
}

type TaskItemInput = {
  kind: TaskKind;
  description: string;
  prompt: string;
  mode?: TaskMode | undefined;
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

function childInstructions(item: Pick<TaskItemInput, 'kind' | 'mode'>, isolated: boolean): string {
  if (item.kind === 'explore') {
    return 'Investigate the question autonomously. Read and search only. Never modify files or control processes. ' +
      'Report findings, exact file paths with line numbers, and remaining uncertainty.';
  }
  const workspace = !isolated
    ? 'No project is attached. You have no isolated workspace. File edits take effect directly.'
    : 'Use relative paths inside your isolated LayerFS workspace. ' + (item.mode === 'dry_run'
      ? 'Changes stay staged for explicit apply or discard by the parent.'
      : 'Non-conflicting changes merge back to the host project when you finish.');
  return 'Complete this self-contained task autonomously. ' + workspace +
    ' Verify the result and report your changes, files and any unfinished work.';
}

const GUIDE = [
  "Use task to delegate a self-contained slice of work to a subagent so broad exploration or independent multi-step work stays out of this conversation's context.",
  '- explore: read-only codebase search and investigation ("where is X handled", "how does Y work"). Safe during planning.',
  '- general: independent execution with working tools, unavailable while planning. Without a project, edits are direct.',
  'Group parallel tasks in one call using tasks: [{ kind, description, prompt, mode? }]. With a project, general tasks share a base snapshot and each works in its own LayerFS workspace. Clean edits merge automatically by default.',
  'For competing project solutions, use mode "dry_run" on general tasks. Review results, then pass action "apply" or "discard" with the staged branch ID. External effects are not staged.',
  'Pass background: true to run explore tasks (or project-less general tasks) asynchronously and receive a completion report later; manage them with action "list", "get", or "stop" (with taskId).',
  'A subagent sees nothing of this conversation, so state all needed context and expected deliverables in prompt.',
  'Summarize what matters for the owner; do not spawn a subagent for a single file you can read directly.',
].join('\n');

const SUBAGENT_BLOCKED = 'This tool is not permitted for this subagent role.';
const WORKSPACE_UNAVAILABLE =
  'Isolated LayerFS workspace is unavailable; refusing project-bound file execution to prevent direct host access.';

const WORKSPACE_BOUND_FILE_TOOLS = new Set([
  'read',
  'write',
  'edit',
  'bash',
  'grep',
  'find',
  'lsp',
  'process_start',
]);

function isWorkspaceBoundFileTool(tool: ModuleTool | undefined): boolean {
  if (!tool) return false;
  return effectOf(tool) === 'files' || WORKSPACE_BOUND_FILE_TOOLS.has(tool.name);
}

const modeSchema = Type.Union([Type.Literal('apply'), Type.Literal('dry_run')], {
  description:
    'Project-bound general tasks only. apply (default) merges clean edits. dry_run stages workspace edits for later apply or discard.',
});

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
  mode: Type.Optional(modeSchema),
});

const parameters = Type.Object({
  kind: Type.Optional(singleTaskItem.properties.kind),
  description: Type.Optional(singleTaskItem.properties.description),
  prompt: Type.Optional(singleTaskItem.properties.prompt),
  mode: Type.Optional(modeSchema),
  background: Type.Optional(
    Type.Boolean({
      description:
        'Run asynchronously in the background and report back when finished. Allowed for explore tasks and project-less general tasks.',
    }),
  ),
  tasks: Type.Optional(
    Type.Array(singleTaskItem, {
      minItems: 1,
      maxItems: TASK_LIMITS.maxBatch,
      description:
        'Launch multiple independent subagents concurrently in one call (shared LayerFS snapshot for general tasks). Preferred whenever delegating 2+ parallel tasks.',
    }),
  ),
  action: Type.Optional(
    Type.Union(
      [
        Type.Literal('list'),
        Type.Literal('get'),
        Type.Literal('stop'),
        Type.Literal('apply'),
        Type.Literal('discard'),
      ],
      {
        description:
          'Manage background tasks (`list`, `get`, `stop`) or apply/discard a staged `dry_run` LayerFS branch (`apply`, `discard`).',
      },
    ),
  ),
  taskId: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 64,
      description: 'Background task ID for `action: "get"` or `action: "stop"`.',
    }),
  ),
  branch: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 64,
      description: 'The staged LayerFS branch ID returned by a previous `dry_run` subagent.',
    }),
  ),
});

export default defineModule(ctx => {
  const conversations = () => ctx.use('conversations');
  const workspaces = new TurnWorkspaceManager(() => ctx.directory, ctx.now);
  const childMounts = new Map<Conversation['id'], { projectCwd: string; mountPath: string }>();
  let ledger: TasksLedger | undefined;

  const applyHostEdits = async (
    parent: string,
    rootRequestId: string | null,
    projectCwd: string,
    edits: readonly WorkspaceFileEdit[],
  ): Promise<void> => {
    if (ctx.has('changes') && rootRequestId) {
      await ctx.use('changes').applySubagentChanges({
        rootConversationId: parent,
        rootRequestId,
        projectCwd,
        edits,
      });
    } else {
      await applyEditsDirectly(projectCwd, edits);
    }
  };

  const isPermittedForSubagent = (
    role: TaskKind,
    parentPlanning: boolean,
    tool: ModuleTool | undefined,
  ): boolean => {
    if (!tool || tool.name === TASK_TOOL || tool.waitsOnOwner) return false;
    const owner = ctx.toolModule(tool.name);
    if (owner?.rootOnly || (owner?.name === 'memory' && tool.name !== 'memory_recall')) return false;
    if (tool.name === CODEMODE_TOOL_NAME) return true;
    if (role === 'explore' || parentPlanning) return isExploreSafe(tool);
    return true;
  };

  /**
   * Resolves the active LayerFS workspace mount for a subagent conversation (M1).
   * Restores from durable `SubagentDoc` if the live mount is still active, and reports
   * `{ required: true, mount: undefined }` when a project-bound child's workspace is unavailable.
   */
  const resolveChildWorkspaceMount = (
    conversationId: Conversation['id'],
    sub: SubagentState,
  ): {
    readonly required: boolean;
    readonly mount: { projectCwd: string; mountPath: string } | undefined;
  } => {
    if (!sub.workspaceProjectCwd) {
      return { required: false, mount: childMounts.get(conversationId) };
    }
    const live = childMounts.get(conversationId);
    if (live && workspaces.isManagedMountPath(live.mountPath)) {
      return { required: true, mount: live };
    }
    if (sub.workspaceMountPath && workspaces.isManagedMountPath(sub.workspaceMountPath)) {
      const restored = { projectCwd: sub.workspaceProjectCwd, mountPath: sub.workspaceMountPath };
      childMounts.set(conversationId, restored);
      return { required: true, mount: restored };
    }
    return { required: true, mount: undefined };
  };

  const toolsFor = (kind: TaskKind, parentPlanning: boolean, offered: readonly ToolRegistration[]) =>
    offered.filter(item => isPermittedForSubagent(kind, parentPlanning, ctx.tool(item.name)));

  const background = createBackgroundTaskManager({
    ctx,
    getLedger: () => ledger,
    subagentDoc: SubagentDoc,
    toolsFor,
    childInstructions,
  });

  const taskTool: ModuleTool = {
    ...defineTool({
      name: TASK_TOOL,
      description:
        'Run one subagent or a parallel batch. Explore is read-only. General tasks edit directly without a project. ' +
        'With a project, general tasks use separate LayerFS workspaces and auto-merge clean edits unless dry_run stages them for explicit apply or discard.',
      parameters,
      callers: ['model'],
      replay: 'safe',
      executionMode: 'parallel',
      async execute(rawArgs, api, callCtx) {
        type DetailsValue = Parameters<typeof api.details>[0];

        const selfSubagent = await api.snapshot(SubagentDoc, api.conversationId, callCtx);
        if (selfSubagent?.role !== null && selfSubagent?.role !== undefined) {
          return {
            isError: true,
            output: [{ type: 'text', text: 'Subagents cannot spawn nested subagents.' }],
          };
        }

        const parent = await conversations().idOf(api.conversationId);
        if (!parent) throw new Error('This conversation is not registered.');

        const parentPlanning = ctx.has('plan') ? await ctx.use('plan').isPlanning(api.conversationId) : false;
        const activeTurn = await conversations().activeTurnOf(api.conversationId);
        const rootRequestId = activeTurn?.rootRequestId ?? null;

        if (rawArgs.action === 'list') {
          const listed = ledger ? ledger.listActiveFirstByOwner(parent) : background.listTasks(parent);
          return {
            output: [{ type: 'text', text: formatTaskList(listed) }],
          };
        }

        if (rawArgs.action === 'get') {
          const taskId = rawArgs.taskId?.trim();
          if (!taskId) {
            return {
              isError: true,
              output: [{ type: 'text', text: '`taskId` is required when `action` is `"get"`.' }],
            };
          }
          const task = background.getTask(parent, taskId);
          if (!task) {
            return {
              isError: true,
              output: [{ type: 'text', text: `Background task \`${taskId}\` not found.` }],
            };
          }
          return {
            output: [{ type: 'text', text: formatTaskDetail(task) }],
          };
        }

        if (rawArgs.action === 'stop') {
          const taskId = rawArgs.taskId?.trim();
          if (!taskId) {
            return {
              isError: true,
              output: [{ type: 'text', text: '`taskId` is required when `action` is `"stop"`.' }],
            };
          }
          const stoppedTask = await background.stopTask(parent, taskId);
          if (!stoppedTask) {
            return {
              isError: true,
              output: [{ type: 'text', text: `Background task \`${taskId}\` not found.` }],
            };
          }
          const text =
            stoppedTask.status === 'stopped'
              ? `Stopped background task \`${stoppedTask.id}\` (${stoppedTask.description}).`
              : `Background task \`${stoppedTask.id}\` is already \`${stoppedTask.status}\`.`;
          return {
            output: [{ type: 'text', text }],
          };
        }

        if (rawArgs.action) {
          const branch = rawArgs.branch?.trim();
          if (!branch) {
            return {
              isError: true,
              output: [{ type: 'text', text: '`branch` is required when `action` is set.' }],
            };
          }
          if (rawArgs.action === 'apply' && parentPlanning) {
            return {
              isError: true,
              output: [
                {
                  type: 'text',
                  text: 'Not while planning: cannot apply staged LayerFS branches until the owner starts your plan.',
                },
              ],
            };
          }
          if (rawArgs.action === 'discard') {
            const dropped = workspaces.discardStagedBranch(branch);
            const details = TaskDetailsSchema.parse({ action: 'discard', branch }) as DetailsValue;
            await api.details(details, callCtx);
            return {
              output: [
                {
                  type: 'text',
                  text: `Discarded staged LayerFS branch \`${branch}\` (${dropped.description}, ${dropped.discardedFiles} staged file(s)). Host project was not modified.`,
                },
              ],
              details,
            };
          }
          const applied = await workspaces.applyStagedBranch(branch, (projectCwd, edits) =>
            applyHostEdits(parent, rootRequestId, projectCwd, edits),
          );
          const details = TaskDetailsSchema.parse({
            action: 'apply',
            branch,
            ...(applied.changedFiles.length ? { changedFiles: applied.changedFiles } : {}),
          }) as DetailsValue;
          await api.details(details, callCtx);
          const summary = applied.changedFiles.length
            ? `Applied staged LayerFS branch \`${branch}\` (${applied.description}) to host: ${applied.changedFiles.join(', ')}.`
            : `Applied staged LayerFS branch \`${branch}\` (${applied.description}): no file changes.`;
          return { output: [{ type: 'text', text: summary }], details };
        }

        const isBatch = Array.isArray(rawArgs.tasks) && rawArgs.tasks.length > 0;
        let items: TaskItemInput[];
        if (isBatch) {
          items = rawArgs.tasks!;
        } else if (rawArgs.kind && rawArgs.description && rawArgs.prompt) {
          items = [
            {
              kind: rawArgs.kind,
              description: rawArgs.description,
              prompt: rawArgs.prompt,
              mode: rawArgs.mode,
            },
          ];
        } else {
          return {
            isError: true,
            output: [
              {
                type: 'text',
                text: 'Provide either `tasks: [{ kind, description, prompt, mode? }, ...]`, single-task `kind`/`description`/`prompt`, or `action` + `branch`.',
              },
            ],
          };
        }

        items = items.map(item => ({
          ...item,
          description: item.description.trim(),
        }));
        if (items.some(item => item.description.length === 0 || item.description.length > TASK_LIMITS.description)) {
          return {
            isError: true,
            output: [
              {
                type: 'text',
                text: `Each task requires a non-empty \`description\` (1-${TASK_LIMITS.description} characters after trimming).`,
              },
            ],
          };
        }
        if (items.some(item => item.prompt.trim().length === 0 || item.prompt.length > TASK_LIMITS.prompt)) {
          return {
            isError: true,
            output: [
              {
                type: 'text',
                text: `Each task requires a non-empty \`prompt\` (1-${TASK_LIMITS.prompt} characters).`,
              },
            ],
          };
        }

        if (parentPlanning && items.some(item => item.kind !== 'explore')) {
          return {
            isError: true,
            output: [
              {
                type: 'text',
                text: 'Not while planning: `task` may only run with `kind: "explore"` until the owner starts your plan.',
              },
            ],
          };
        }

        const parentInfo = (await conversations().workspaces()).find(c => c.conversationId === parent);
        const projectCwd = parentInfo?.project?.cwd ?? null;
        if (rawArgs.background) {
          if (!parentInfo || parentInfo.origin === 'pulse' || activeTurn?.origin === 'pulse') {
            return {
              isError: true,
              output: [
                {
                  type: 'text',
                  text: 'Background tasks are only supported in owner conversations, not pulse conversations. Omit `background: true` to run synchronously.',
                },
              ],
            };
          }
          if (rawArgs.mode === 'dry_run' || items.some(item => item.mode === 'dry_run')) {
            return {
              isError: true,
              output: [
                {
                  type: 'text',
                  text: 'Background tasks do not support `mode: "dry_run"`. Omit `background: true` to run dry_run synchronously.',
                },
              ],
            };
          }
          if (projectCwd && items.some(item => item.kind === 'general')) {
            return {
              isError: true,
              output: [
                {
                  type: 'text',
                  text: 'Background `general` tasks are not supported when a project is attached. Use `kind: "explore"` for background tasks in a project, or omit `background: true`.',
                },
              ],
            };
          }
          const parentAgent = await api.agent(callCtx);
          const identities = await api.memo(
            'backgroundTasks',
            items.map(() => ({ taskId: randomUUID(), childRequestId: randomUUID() })),
            callCtx,
          );
          const origin = await conversations().provenanceOf(api.conversationId, api.taskId);
          const outreachOrigin: TaskOrigin = origin?.routine
            ? `routine:${origin.routine.automationId}`
            : origin?.report
              ? background.getTask(parent, origin.report.taskId)?.outreachOrigin ?? 'unknown'
              : origin?.provenance === 'owner' ? 'owner' : 'unknown';
          if (ctx.has('proactivity')) {
            ctx.use('proactivity').captureTasks(identities.map(i => i.taskId), {
              owner: origin?.provenance === 'owner',
              runId: origin?.routine?.runId,
              taskId: origin?.report?.taskId,
            });
          }
          const dispatched = await background.dispatch({
            outreachOrigin,
            ownerConversationId: parent,
            parentRequestId: rootRequestId,
            parentPlanning,
            parentAgent,
            projectCwd,
            items: items.map((item, i) => ({
              taskId: identities[i]!.taskId,
              childRequestId: identities[i]!.childRequestId,
              kind: item.kind,
              description: item.description,
              prompt: item.prompt,
            })),
          });
          let details: DetailsValue | undefined;
          if (dispatched.every(row => Boolean(row.childConversationId))) {
            details = buildTaskDetailsPayload(
              isBatch,
              dispatched.map(row => ({
                conversationId: row.childConversationId!,
                kind: row.kind,
                description: row.description,
              })),
            ) as DetailsValue;
            await api.details(details, callCtx);
          }
          const allFailed = dispatched.every(row => row.status === 'failed');
          return {
            ...(allFailed ? { isError: true } : {}),
            output: [{ type: 'text', text: formatDispatchResult(dispatched) }],
            ...(details ? { details } : {}),
          };
        }

        if (items.some(item => item.mode === 'dry_run' && (item.kind !== 'general' || !projectCwd))) {
          return {
            isError: true,
            output: [{ type: 'text', text: 'dry_run requires a general task with an attached project. No tasks started.' }],
          };
        }
        const agentTools = (await api.agent(callCtx)).tools;

        const requestIds: string[] = isBatch
          ? await api.memo('batchRequests', items.map(() => randomUUID()), callCtx)
          : [await api.memo('request', randomUUID(), callCtx)];
        const batchKey = isBatch ? await api.memo('batchKey', randomUUID(), callCtx) : requestIds[0]!;
        const turnKey = `${parent}:${rootRequestId ?? batchKey}`;

        // An uncommitted LayerFS overlay belongs to its live mount. Forking or mounting
        // a branch again cannot establish that it still contains the child's writes.
        const prior = await api.commit(async tx => {
          const owned = await tx.scanConversations({ ownerTaskId: api.taskId }, items.length);
          for (const child of owned.items) {
            const sub = await tx.doc(SubagentDoc, child.id);
            if (sub.workspaceBranch || sub.workspaceProjectCwd) return owned.items.map(c => c.id);
          }
          return [];
        }, callCtx);
        if (prior.length) {
          await Promise.all(prior.map(async id => {
            const child = await api.conversation(id, callCtx);
            await child?.abort(BACKGROUND_CONTEXT);
          }));
          return {
            isError: true,
            output: [{
              type: 'text',
              text: 'Subagent interrupted. Its original LayerFS workspace could not be recovered. Staged edits are unverified.',
            }],
          };
        }

        const leases: Array<WorkspaceLease | null> = new Array(items.length).fill(null);
        try {
          await Promise.all(
            items.map(async (item, index) => {
              if (item.kind === 'general' && projectCwd) {
                const branch = await api.memo('workspaceBranch-' + index, 't-' + randomBytes(4).toString('hex'), callCtx);
                leases[index] = await workspaces.acquire({ turnKey, projectCwd, branch });
              }
            }),
          );

          const children = await api.commit(async tx => {
            const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, items.length)).items.map(
              c => c.id,
            );
            const result: Array<{ native: Conversation['id']; conversationId: string }> = [];
            for (let i = 0; i < items.length; i++) {
              const item = items[i]!;
              const childCwd = leases[i]?.mountPath ?? projectCwd ?? undefined;
              const offeredTools = toolsFor(item.kind, parentPlanning, agentTools);
              const existingNative = existing[i];
              const native =
                existingNative ??
                (await tx.createConversation({ ownership: { kind: 'task', taskId: api.taskId } })).id;
              if (!existingNative) {
                await configure(tx, native, {
                  tools: offeredTools,
                  instructions: childInstructions(item, Boolean(leases[i])),
                  ...(childCwd ? { cwd: childCwd } : {}),
                });
              } else if (childCwd) {
                await configure(tx, native, { cwd: childCwd });
              }
              const subDoc = await tx.doc(SubagentDoc, native);
              subDoc.role = item.kind;
              subDoc.parentConversationId = parent;
              subDoc.parentPlanning = parentPlanning;
              subDoc.workspaceProjectCwd = leases[i]?.projectCwd ?? null;
              subDoc.workspaceBranch = leases[i]?.branch ?? null;
              subDoc.workspaceMountPath = leases[i]?.mountPath ?? null;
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

          // Install live mounts immediately after child creation/configuration before any child runs (M1).
          for (let i = 0; i < children.length; i++) {
            const lease = leases[i];
            if (lease) {
              childMounts.set(children[i]!.native, {
                projectCwd: lease.projectCwd,
                mountPath: lease.mountPath,
              });
            }
          }

          const childStates: ChildOutcome[] = items.map((item, i) => ({
            conversationId: children[i]!.conversationId,
            kind: item.kind,
            description: item.description.trim(),
          }));

          const publishDetails = async () => {
            const details = buildTaskDetailsPayload(isBatch, childStates) as DetailsValue;
            await api.details(details, callCtx);
            return details;
          };

          await publishDetails();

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

            const onAbort = () => {
              void cleanupOnAbort();
            };
            callCtx.abortSignal?.addEventListener('abort', onAbort, { once: true });

            try {
              if (callCtx.abortSignal?.aborted) {
                await cleanupOnAbort();
                throw new Error('Subagent cancelled.');
              }
              const submission = await handle.submit(
                { type: 'input', content: item.prompt, requestId: requestIds[index]! },
                callCtx,
              );
              const outcome = await submission.wait(callCtx);
              if (outcome.status !== 'done') {
                if (outcome.reason === 'aborted' && ctx.has('processes')) {
                  await ctx.use('processes').killForChild(child.conversationId).catch(() => {});
                }
                throw new Error(`The subagent stopped without an answer (${outcome.reason}).`);
              }
              const childResult = await conversations().requestResult(
                child.conversationId,
                requestIds[index]!,
              );
              if (childResult.status !== 'answered') {
                const detail = childResult.truncation
                  ? `length_${childResult.truncation}`
                  : childResult.status;
                throw new Error(`The subagent stopped without an answer (${detail}).`);
              }

              let notes: string[] = [];
              if (lease) {
                const applied = await lease.finalize(
                  edits => applyHostEdits(parent, rootRequestId, lease.projectCwd, edits),
                  { dryRun: item.mode === 'dry_run', label: item.description.trim() },
                );
                const state = childStates[index]!;
                if (applied.changedFiles.length) state.changedFiles = applied.changedFiles;
                if (applied.mergedFiles.length) state.mergedFiles = applied.mergedFiles;
                if (applied.conflictFiles.length) state.conflictFiles = applied.conflictFiles;
                if (applied.stagedBranch) state.stagedBranch = applied.stagedBranch;
                if (
                  applied.changedFiles.length ||
                  applied.mergedFiles.length ||
                  applied.conflictFiles.length ||
                  applied.stagedBranch
                ) {
                  await publishDetails();
                }
                notes = formatWorkspaceNotes(applied);
              }

              childStates[index]!.text =
                childResult.reply || 'The subagent finished without an answer.';
              childStates[index]!.suffixReport = notes.length ? `\n\n${notes.join('\n\n')}` : '';
            } catch (error) {
              if (callCtx.abortSignal?.aborted) await cleanupOnAbort();
              if (!isBatch) throw error;
              childStates[index]!.error = error instanceof Error ? error.message : String(error);
              await publishDetails();
            } finally {
              childMounts.delete(child.native);
              callCtx.abortSignal?.removeEventListener('abort', onAbort);
            }
          };

          if (!isBatch) {
            await runChild(0);
            const single = childStates[0]!;
            return {
              output: [{ type: 'text', text: (single.text ?? '') + (single.suffixReport ?? '') }],
              details: buildTaskDetailsPayload(false, childStates) as DetailsValue,
            };
          }

          await Promise.all(items.map((_, index) => runChild(index)));
          const allFailed = childStates.every(c => Boolean(c.error));
          const sections = childStates.map((c, idx) => {
            const modeTag = items[idx]?.mode === 'dry_run' ? ' · dry_run' : '';
            const header = `### [${idx + 1}/${childStates.length}] ${c.description} (${c.kind}${modeTag})`;
            return c.error ? `${header}\n[Error] ${c.error}` : `${header}\n${c.text ?? ''}${c.suffixReport ?? ''}`;
          });
          return {
            ...(allFailed ? { isError: true } : {}),
            output: [{ type: 'text', text: sections.join('\n\n') }],
            details: buildTaskDetailsPayload(true, childStates) as DetailsValue,
          };
        } finally {
          await Promise.all(leases.map(lease => (lease ? lease.release() : Promise.resolve())));
        }
      },
    }),
    effect: 'unknown',
    allowInPlan: args => {
      if (args.action === 'list' || args.action === 'get' || args.action === 'stop') return true;
      if (args.action === 'discard') return true;
      if (args.action === 'apply') return false;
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
      onDispatch: background.onDispatch,
      listTasks: (ownerConversationId, options) => background.listTasks(ownerConversationId, options),
      listActiveOrUnreportedTasks: (ownerConversationId, options) =>
        ledger ? ledger.listActiveOrUnreportedByOwner(ownerConversationId, options) : { tasks: [], total: 0 },
      taskIdForReport(conversationId, requestId) {
        const task = ledger?.getByReportRequestId(requestId);
        return task?.ownerConversationId === conversationId ? task.id : undefined;
      },
      listTasksForBriefing: options => background.listTasksForBriefing(options),
      getTask: (ownerConversationId, taskId) => background.getTask(ownerConversationId, taskId),
      stopTask: (ownerConversationId, taskId) => background.stopTask(ownerConversationId, taskId),
    } satisfies TaskApi,
    async start() {
      ledger = await openTasksLedger(ctx.directory, ctx.now);
      background.start();
    },
    ready() {
      background.ready();
    },
    async stop() {
      await background.stop();
      await workspaces.cleanupAll();
      ledger?.close();
      ledger = undefined;
    },
    contributes: {
      'conversations.preResume': () => background.prepareRecovery(),
      'conversations.legacyReport': lookup => background.resolveLegacyReport(lookup),
    },
    tools: [taskTool],
    sections: [
      section('task', input => (input.agent.tools.some(t => t.name === TASK_TOOL) ? GUIDE : undefined)),
    ],
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call, api, callCtx) => {
          const sub = await api.snapshot(SubagentDoc, api.conversationId, callCtx);
          if (!sub?.role) return undefined;
          const targetTool = ctx.tool(call.name);
          if (!isPermittedForSubagent(sub.role, sub.parentPlanning, targetTool)) {
            return { block: SUBAGENT_BLOCKED };
          }
          if (isWorkspaceBoundFileTool(targetTool)) {
            const ws = resolveChildWorkspaceMount(api.conversationId, sub);
            if (ws.required && !ws.mount) {
              return { block: WORKSPACE_UNAVAILABLE };
            }
          }
          return undefined;
        },
      }),
    ],
    wraps: [
      {
        all: true,
        wrap: (tool: ModuleTool): ModuleTool => ({
          ...tool,
          async execute(args, call, callCtx) {
            const sub = await call.snapshot(SubagentDoc, call.conversationId, callCtx);
            if (!sub?.role) return tool.execute(args, call, callCtx);
            const targetTool = ctx.tool(tool.name);
            if (!isPermittedForSubagent(sub.role, sub.parentPlanning, targetTool)) {
              return { isError: true, output: [{ type: 'text', text: SUBAGENT_BLOCKED }] };
            }
            const ws = resolveChildWorkspaceMount(call.conversationId, sub);
            if (ws.required && !ws.mount && isWorkspaceBoundFileTool(targetTool)) {
              return { isError: true, output: [{ type: 'text', text: WORKSPACE_UNAVAILABLE }] };
            }
            const effectiveArgs = remapSubagentToolArgs(args, ws.mount);
            const result = await tool.execute(effectiveArgs, call, callCtx);
            if (!result.control?.addTools?.length) return result;
            const safeAdded = result.control.addTools.filter((name: string) =>
              isPermittedForSubagent(sub.role!, sub.parentPlanning, ctx.tool(name)),
            );
            return { ...result, control: { ...result.control, addTools: safeAdded } };
          },
        }),
      },
    ],
  };
});
