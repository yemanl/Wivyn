import { randomUUID } from 'node:crypto';
import { ToolTask, type Conversation, type ToolRegistration } from '@earendil-works/pi-durable';
import {
  AGENT_BRANCH_TOOL,
  AgentBranchDetailsSchema,
  CLOSE_AGENT_TOOL,
  CloseAgentResultSchema,
  RESUME_AGENT_TOOL,
  ResumeAgentResultSchema,
  SEND_INPUT_TOOL,
  SendInputResultSchema,
  SPAWN_AGENT_TOOL,
  SpawnAgentDetailsSchema,
  SpawnAgentResultSchema,
  SUBAGENT_LIMITS,
  SUBAGENT_TOOLS,
  ThinkingLevelSchema,
  WAIT_AGENT_TOOL,
  WaitAgentDetailsSchema,
  WaitAgentResultSchema,
  type AgentMode,
  type AgentRole,
  type ModelSlot,
  type ThinkingLevel,
} from '@wivyn/protocol';
import { CODEMODE_TOOL_NAME } from '../../runtime/codemode-evidence.js';
import {
  defineDoc,
  defineModule,
  defineTool,
  effectOf,
  hook,
  isExploreSafe,
  type ModuleFactory,
  type ModuleTool,
  section,
  Type,
} from '../../runtime/module.js';
import { createSubagentManager, type SubagentState } from './background.js';
import { applyEditsDirectly, remapSubagentToolArgs } from './helpers.js';
import {
  openTasksLedger,
  type SubagentRecord,
  type TaskBriefingOptions,
  type TaskOrigin,
  type TasksLedger,
} from './ledger.js';
import { SUBAGENT_GUIDE } from './roles.js';
import { TurnWorkspaceManager, type WorkspaceFileEdit } from './workspace.js';

export type TaskModuleOptions = {
  /** Test-only override for `wait_agent` minimum timeout clamp (production default: 10_000 ms). */
  minWaitTimeoutMs?: number | undefined;
};

export type TaskApi = {
  onDispatch(listener: (task: SubagentRecord) => void): () => void;
  /** Whether `cwd` points inside an active LayerFS subagent workspace managed by this core instance. */
  isIsolatedWorkspace(cwd: string | null | undefined): boolean;
  /** List subagents owned by `ownerConversationId`, newest first. */
  listTasks(ownerConversationId: string, options?: { limit?: number }): SubagentRecord[];
  /** List active and unreported completed/errored subagents owned by `ownerConversationId`, filtered in SQL before LIMIT. */
  listActiveOrUnreportedTasks(
    ownerConversationId: string,
    options?: { limit?: number },
  ): { readonly tasks: SubagentRecord[]; readonly total: number };
  taskIdForReport(conversationId: string, requestId: string): string | undefined;
  /** Read-only cross-conversation subagent query with an exclusive (timestamp, ID) cursor in either time order. */
  listTasksForBriefing(options?: TaskBriefingOptions): SubagentRecord[];
  /** Get one subagent record if owned by `ownerConversationId`. */
  getTask(ownerConversationId: string, taskId: string): SubagentRecord | undefined;
  /** Shut down a subagent if owned by `ownerConversationId` (idempotent on shutdown agents). */
  stopTask(ownerConversationId: string, taskId: string): Promise<SubagentRecord | undefined>;
};

declare module '../../runtime/module.js' {
  interface ModuleApis {
    task: TaskApi;
  }
}

const DEPTH_LIMIT_ERROR = 'Agent depth limit reached. Solve the task yourself.';
const SUBAGENT_BLOCKED = 'This tool is not permitted for this subagent role.';
const WORKSPACE_UNAVAILABLE =
  'Isolated LayerFS workspace is unavailable; refusing project-bound file execution to prevent direct host access.';

const SUBAGENT_TOOL_SET = new Set<string>(SUBAGENT_TOOLS);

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

const SUBAGENT_SLOT_NAMES = new Set<ModelSlot>(['subagentDefault', 'subagentExplorer', 'subagentWorker']);

function roleToModelSlot(role: AgentRole): ModelSlot {
  switch (role) {
    case 'explorer':
      return 'subagentExplorer';
    case 'worker':
      return 'subagentWorker';
    case 'default':
      return 'subagentDefault';
  }
}

function isWorkspaceBoundFileTool(tool: ModuleTool | undefined): boolean {
  if (!tool) return false;
  return effectOf(tool) === 'files' || WORKSPACE_BOUND_FILE_TOOLS.has(tool.name);
}

const SubagentDoc = defineDoc<SubagentState>({
  kind: 'wivyn.subagent',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ role: null, parentConversationId: null, parentPlanning: false }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

const agentTypeParam = Type.Union(
  [Type.Literal('default'), Type.Literal('explorer'), Type.Literal('worker')],
  {
    description:
      'Role for the new agent: `default` (general working agent), `explorer` (read-only codebase search/investigation, safe while planning), or `worker` (execution and production changes with explicit file ownership). Defaults to `default`.',
  },
);

const thinkingEffortParam = Type.Union(
  [
    Type.Literal('off'),
    Type.Literal('minimal'),
    Type.Literal('low'),
    Type.Literal('medium'),
    Type.Literal('high'),
    Type.Literal('xhigh'),
    Type.Literal('max'),
    Type.Literal('ultra'),
  ],
  {
    description: 'Optional reasoning/thinking effort override for the spawned agent.',
  },
);

const modeParam = Type.Union([Type.Literal('apply'), Type.Literal('dry_run')], {
  description:
    'Project-bound `default`/`worker` agents only: `apply` (default) 3-way merges clean LayerFS edits on completion; `dry_run` stages edits on a LayerFS branch for explicit `agent_branch` apply/discard.',
});

const spawnParameters = Type.Object({
  message: Type.String({
    minLength: 1,
    maxLength: SUBAGENT_LIMITS.message,
    description: 'Initial task prompt and deliverables for the subagent.',
  }),
  agent_type: Type.Optional(agentTypeParam),
  fork_context: Type.Optional(
    Type.Boolean({
      description:
        'When true, copy sanitized prior parent user/assistant conversation messages (without raw tool payloads or reasoning blocks) into the child before its initial prompt. Defaults to false.',
    }),
  ),
  model: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 200,
      description:
        'Optional configured gateway model ID or configured subagent model slot (`subagentDefault`, `subagentExplorer`, `subagentWorker`). Omit to use the role slot or inherit the parent model.',
    }),
  ),
  reasoning_effort: Type.Optional(thinkingEffortParam),
  mode: Type.Optional(modeParam),
});

const sendInputParameters = Type.Object({
  target: Type.String({
    minLength: 1,
    maxLength: 128,
    description: 'Agent ID returned by `spawn_agent`.',
  }),
  message: Type.String({
    minLength: 1,
    maxLength: SUBAGENT_LIMITS.message,
    description: 'Follow-up message to send to the agent.',
  }),
  interrupt: Type.Optional(
    Type.Boolean({
      description:
        'When true, aborts any active turn on the target agent and starts this message immediately. When false or omitted, queues behind an active turn or starts a new turn if idle.',
    }),
  ),
});

const waitParameters = Type.Object({
  targets: Type.Array(Type.String({ minLength: 1, maxLength: 128 }), {
    minItems: 1,
    maxItems: SUBAGENT_LIMITS.maxTargets,
    description: 'Non-empty list of agent IDs to wait for.',
  }),
  timeout_ms: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: SUBAGENT_LIMITS.maxWaitTimeoutMs,
      description:
        `Maximum time in milliseconds to wait before timing out (default ${SUBAGENT_LIMITS.defaultWaitTimeoutMs}, clamped to ${SUBAGENT_LIMITS.minWaitTimeoutMs}..${SUBAGENT_LIMITS.maxWaitTimeoutMs}).`,
    }),
  ),
});

const closeParameters = Type.Object({
  target: Type.String({
    minLength: 1,
    maxLength: 128,
    description: 'Agent ID to close (`shutdown`), releasing its concurrency slot and LayerFS mount.',
  }),
});

const resumeParameters = Type.Object({
  id: Type.String({
    minLength: 1,
    maxLength: 128,
    description: 'Previously closed (`shutdown`) agent ID to reopen.',
  }),
});

const agentBranchParameters = Type.Object({
  action: Type.Union([Type.Literal('apply'), Type.Literal('discard')], {
    description: 'Whether to apply the staged LayerFS branch to the host project or discard it.',
  }),
  branch: Type.String({
    minLength: 1,
    maxLength: 64,
    description: 'The staged LayerFS branch ID returned by a `dry_run` subagent.',
  }),
});

export function taskModule(options: TaskModuleOptions = {}): ModuleFactory {
  return defineModule(ctx => {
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
      role: AgentRole,
      parentPlanning: boolean,
      tool: ModuleTool | undefined,
    ): boolean => {
      if (!tool || SUBAGENT_TOOL_SET.has(tool.name) || tool.waitsOnOwner) return false;
      const owner = ctx.toolModule(tool.name);
      if (owner?.rootOnly || (owner?.name === 'memory' && tool.name !== 'memory_recall')) return false;
      if (tool.name === CODEMODE_TOOL_NAME) return true;
      if (role === 'explorer' || parentPlanning) return isExploreSafe(tool);
      return true;
    };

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

    const toolsFor = (
      role: AgentRole,
      parentPlanning: boolean,
      offered: readonly ToolRegistration[],
    ) => offered.filter(item => isPermittedForSubagent(role, parentPlanning, ctx.tool(item.name)));

    const manager = createSubagentManager({
      ctx,
      getLedger: () => ledger,
      subagentDoc: SubagentDoc,
      workspaces,
      childMounts,
      applyHostEdits,
      toolsFor,
      minWaitTimeoutMs: options.minWaitTimeoutMs,
    });

    function resolveSubagentModelAndThinking(params: {
      role: AgentRole;
      requestedModel?: string | undefined;
      requestedEffort?: ThinkingLevel | undefined;
      parentModel: { provider: string; modelId: string } | undefined;
      parentThinking: string | undefined;
    }):
      | {
          ok: true;
          model: { provider: string; modelId: string } | undefined;
          thinking: ThinkingLevel;
        }
      | { ok: false; error: string } {
      const modelsApi = ctx.has('models') ? ctx.use('models') : undefined;
      const trimmedRequested = params.requestedModel?.trim();
      let resolvedModel = params.parentModel;
      let overriddenModel = false;

      if (trimmedRequested) {
        if (!modelsApi) {
          return { ok: false, error: `Model "${trimmedRequested}" is not configured.` };
        }
        const direct = modelsApi.resolveConfiguredModel(trimmedRequested);
        if (direct) {
          resolvedModel = direct;
          overriddenModel = true;
        } else if (SUBAGENT_SLOT_NAMES.has(trimmedRequested as ModelSlot)) {
          const fromSlot = modelsApi.slotModel(trimmedRequested as ModelSlot);
          if (!fromSlot) {
            return {
              ok: false,
              error: `Model slot "${trimmedRequested}" is not configured with an available gateway model.`,
            };
          }
          resolvedModel = fromSlot;
          overriddenModel = true;
        } else {
          const available = modelsApi.configuredModelIds();
          const hint = available.length > 0 ? ` Configured models: ${available.join(', ')}.` : '';
          return {
            ok: false,
            error: `Model "${trimmedRequested}" is not configured.${hint}`,
          };
        }
      } else if (modelsApi) {
        const slotChoice = modelsApi.slotModel(roleToModelSlot(params.role));
        if (slotChoice) {
          resolvedModel = slotChoice;
          overriddenModel = slotChoice.modelId !== params.parentModel?.modelId;
        } else if (params.parentModel) {
          resolvedModel = modelsApi.modelFor(params.parentModel);
        }
      }

      const parentParsedThinking = ThinkingLevelSchema.safeParse(params.parentThinking);
      const fallbackThinking = overriddenModel
        ? undefined
        : parentParsedThinking.success
          ? parentParsedThinking.data
          : undefined;
      const preferredThinking = params.requestedEffort ?? fallbackThinking;
      const resolvedThinking: ThinkingLevel = modelsApi
        ? modelsApi.thinkingFor(resolvedModel, preferredThinking)
        : (preferredThinking ?? 'off');

      return { ok: true, model: resolvedModel, thinking: resolvedThinking };
    }

    const spawnTool: ModuleTool = {
      ...defineTool({
        name: SPAWN_AGENT_TOOL,
        description:
          'Spawn a new asynchronous subagent (`default`, `explorer`, or `worker`) and immediately receive `{ agent_id, nickname }`. ' +
          'Completed agents remain open and count toward the 6-agent concurrency limit until `close_agent` is called.',
        parameters: spawnParameters,
        callers: ['model'],
        replay: 'safe',
        executionMode: 'parallel',
        async execute(rawArgs, api, callCtx) {
          type DetailsValue = Parameters<typeof api.details>[0];
          const selfSubagent = await api.snapshot(SubagentDoc, api.conversationId, callCtx);
          if (selfSubagent?.role !== null && selfSubagent?.role !== undefined) {
            return { isError: true, output: [{ type: 'text', text: DEPTH_LIMIT_ERROR }] };
          }

          const message = rawArgs.message?.trim() ?? '';
          if (!message || message.length > SUBAGENT_LIMITS.message) {
            return {
              isError: true,
              output: [
                {
                  type: 'text',
                  text: `\`message\` must be a non-empty string (1-${SUBAGENT_LIMITS.message} characters).`,
                },
              ],
            };
          }

          const role: AgentRole = rawArgs.agent_type ?? 'default';
          const mode: AgentMode = rawArgs.mode ?? 'apply';
          const forkContext = Boolean(rawArgs.fork_context);

          const parent = await conversations().idOf(api.conversationId);
          if (!parent) throw new Error('This conversation is not registered.');

          const parentPlanning = ctx.has('plan') ? await ctx.use('plan').isPlanning(api.conversationId) : false;
          if (parentPlanning && role !== 'explorer') {
            return {
              isError: true,
              output: [
                {
                  type: 'text',
                  text: 'Not while planning: `spawn_agent` may only spawn `agent_type: "explorer"` until the owner starts your plan.',
                },
              ],
            };
          }

          const activeTurn = await conversations().activeTurnOf(api.conversationId);
          const rootRequestId = activeTurn?.rootRequestId ?? null;
          const parentInfo = (await conversations().workspaces()).find(c => c.conversationId === parent);
          const projectCwd = parentInfo?.project?.cwd ?? null;

          if (mode === 'dry_run' && (role === 'explorer' || !projectCwd)) {
            return {
              isError: true,
              output: [
                {
                  type: 'text',
                  text: 'dry_run requires a default or worker agent with an attached project.',
                },
              ],
            };
          }

          const parentAgent = await api.agent(callCtx);
          const resolved = resolveSubagentModelAndThinking({
            role,
            requestedModel: rawArgs.model,
            requestedEffort: rawArgs.reasoning_effort,
            parentModel: parentAgent.model,
            parentThinking: parentAgent.thinkingLevel,
          });
          if (!resolved.ok) {
            return { isError: true, output: [{ type: 'text', text: resolved.error }] };
          }

          const identity = await api.memo(
            'spawnIdentity',
            { agentId: randomUUID(), childRequestId: randomUUID() },
            callCtx,
          );

          const origin = await conversations().provenanceOf(api.conversationId, api.taskId);
          const outreachOrigin: TaskOrigin = origin?.routine
            ? `routine:${origin.routine.automationId}`
            : origin?.report
              ? manager.getTask(parent, origin.report.taskId)?.outreachOrigin ?? 'unknown'
              : origin?.provenance === 'owner'
                ? 'owner'
                : 'unknown';

          if (ctx.has('proactivity')) {
            ctx.use('proactivity').captureTasks([identity.agentId], {
              owner: origin?.provenance === 'owner',
              runId: origin?.routine?.runId,
              taskId: origin?.report?.taskId,
            });
          }

          try {
            const spawned = await manager.spawn({
              agentId: identity.agentId,
              childRequestId: identity.childRequestId,
              ownerConversationId: parent,
              parentNativeId: api.conversationId,
              parentRequestId: rootRequestId,
              outreachOrigin,
              parentPlanning,
              parentAgent,
              projectCwd,
              role,
              message,
              forkContext,
              mode,
              resolvedModel: resolved.model,
              resolvedThinking: resolved.thinking,
            });

            const payload = SpawnAgentResultSchema.parse({
              agent_id: spawned.record.id,
              nickname: spawned.nickname,
            });
            const details = SpawnAgentDetailsSchema.parse({
              agent_id: spawned.record.id,
              conversationId: spawned.conversationId,
              role,
              nickname: spawned.nickname,
              mode,
            }) as DetailsValue;
            await api.details(details, callCtx);
            return {
              output: [{ type: 'text', text: JSON.stringify(payload) }],
              details,
            };
          } catch (error) {
            const text = error instanceof Error ? error.message : String(error);
            return { isError: true, output: [{ type: 'text', text }] };
          }
        },
      }),
      effect: 'unknown',
      allowInPlan: args => args.agent_type === 'explorer',
    };

    const sendInputTool: ModuleTool = {
      ...defineTool({
        name: SEND_INPUT_TOOL,
        description:
          'Send a follow-up message to an existing open subagent, preserving its full conversation history and workspace. ' +
          'Set `interrupt: true` to abort a running turn and redirect immediately; omit or set `false` to queue behind a running turn.',
        parameters: sendInputParameters,
        callers: ['model'],
        replay: 'safe',
        executionMode: 'parallel',
        async execute(rawArgs, api, callCtx) {
          const selfSubagent = await api.snapshot(SubagentDoc, api.conversationId, callCtx);
          if (selfSubagent?.role !== null && selfSubagent?.role !== undefined) {
            return { isError: true, output: [{ type: 'text', text: DEPTH_LIMIT_ERROR }] };
          }

          const parent = await conversations().idOf(api.conversationId);
          if (!parent) throw new Error('This conversation is not registered.');

          const target = rawArgs.target.trim();
          const message = rawArgs.message.trim();
          if (!target || !message) {
            return {
              isError: true,
              output: [{ type: 'text', text: '`target` and non-empty `message` are required.' }],
            };
          }

          const parentPlanning = ctx.has('plan') ? await ctx.use('plan').isPlanning(api.conversationId) : false;
          const submissionId = await api.memo('sendInputSubmissionId', randomUUID(), callCtx);
          const result = await manager.sendInput({
            ownerConversationId: parent,
            target,
            message,
            interrupt: Boolean(rawArgs.interrupt),
            parentPlanning,
            submissionId,
          });
          if (!result.ok) {
            return { isError: true, output: [{ type: 'text', text: result.error }] };
          }
          const payload = SendInputResultSchema.parse({ submission_id: result.submissionId });
          return { output: [{ type: 'text', text: JSON.stringify(payload) }] };
        },
      }),
      effect: 'unknown',
      allowInPlan: () => true,
    };

    const waitTool: ModuleTool = {
      ...defineTool({
        name: WAIT_AGENT_TOOL,
        description:
          'Wait until any targeted subagent reaches a final status (`completed`, `errored`, `shutdown`, `not_found`), ' +
          'or until `timeout_ms` expires. Returns immediately if any target is already final.',
        parameters: waitParameters,
        callers: ['model'],
        replay: 'safe',
        executionMode: 'parallel',
        async execute(rawArgs, api, callCtx) {
          type DetailsValue = Parameters<typeof api.details>[0];
          const selfSubagent = await api.snapshot(SubagentDoc, api.conversationId, callCtx);
          if (selfSubagent?.role !== null && selfSubagent?.role !== undefined) {
            return { isError: true, output: [{ type: 'text', text: DEPTH_LIMIT_ERROR }] };
          }

          const parent = await conversations().idOf(api.conversationId);
          if (!parent) throw new Error('This conversation is not registered.');

          const targets = rawArgs.targets.map(item => item.trim()).filter(Boolean);
          if (targets.length === 0) {
            return {
              isError: true,
              output: [{ type: 'text', text: '`targets` must contain at least one agent ID.' }],
            };
          }
          if (rawArgs.timeout_ms !== undefined && rawArgs.timeout_ms <= 0) {
            return {
              isError: true,
              output: [{ type: 'text', text: 'timeout_ms must be greater than zero' }],
            };
          }

          const waited = await manager.waitAgents({
            ownerConversationId: parent,
            targets,
            timeoutMs: rawArgs.timeout_ms,
            abortSignal: callCtx.abortSignal,
          });
          if (waited.aborted) {
            return {
              isError: true,
              output: [{ type: 'text', text: 'Wait interrupted because the parent turn was aborted.' }],
            };
          }

          const payload = WaitAgentResultSchema.parse({
            status: waited.status,
            timed_out: waited.timedOut,
          });

          const conversationIds = [
            ...new Set(
              waited.records
                .map(r => r.childConversationId)
                .filter((id): id is string => Boolean(id)),
            ),
          ];
          const changedFiles = [
            ...new Set(
              waited.records
                .filter(r => !r.workspaceReport?.stagedBranch)
                .flatMap(r => r.workspaceReport?.changedFiles ?? []),
            ),
          ];
          const mergedFiles = [
            ...new Set(
              waited.records
                .filter(r => !r.workspaceReport?.stagedBranch)
                .flatMap(r => r.workspaceReport?.mergedFiles ?? []),
            ),
          ];
          const conflictFiles = [
            ...new Set(waited.records.flatMap(r => r.workspaceReport?.conflictFiles ?? [])),
          ];
          const stagedBranches = [
            ...new Set(
              waited.records
                .map(r => r.workspaceReport?.stagedBranch)
                .filter((branch): branch is string => Boolean(branch)),
            ),
          ];

          const details = WaitAgentDetailsSchema.parse({
            status: payload.status,
            timed_out: payload.timed_out,
            ...(conversationIds.length ? { conversationIds } : {}),
            ...(changedFiles.length ? { changedFiles } : {}),
            ...(mergedFiles.length ? { mergedFiles } : {}),
            ...(conflictFiles.length ? { conflictFiles } : {}),
            ...(stagedBranches.length ? { stagedBranches } : {}),
          }) as DetailsValue;
          await api.details(details, callCtx);

          return {
            output: [{ type: 'text', text: JSON.stringify(payload) }],
            details,
          };
        },
      }),
      effect: 'none',
      allowInPlan: () => true,
    };

    const closeTool: ModuleTool = {
      ...defineTool({
        name: CLOSE_AGENT_TOOL,
        description:
          'Close a subagent (`shutdown`), aborting any running turn, releasing its concurrency slot, and cleaning up any open LayerFS mount. ' +
          'Returns `{ previous_status }`.',
        parameters: closeParameters,
        callers: ['model'],
        replay: 'safe',
        executionMode: 'parallel',
        async execute(rawArgs, api, callCtx) {
          const selfSubagent = await api.snapshot(SubagentDoc, api.conversationId, callCtx);
          if (selfSubagent?.role !== null && selfSubagent?.role !== undefined) {
            return { isError: true, output: [{ type: 'text', text: DEPTH_LIMIT_ERROR }] };
          }

          const parent = await conversations().idOf(api.conversationId);
          if (!parent) throw new Error('This conversation is not registered.');

          const target = rawArgs.target.trim();
          const closed = await manager.closeAgent(parent, target);
          if (!closed.ok) {
            return { isError: true, output: [{ type: 'text', text: closed.error }] };
          }
          const payload = CloseAgentResultSchema.parse({ previous_status: closed.previousStatus });
          return { output: [{ type: 'text', text: JSON.stringify(payload) }] };
        },
      }),
      effect: 'unknown',
      allowInPlan: () => true,
    };

    const resumeTool: ModuleTool = {
      ...defineTool({
        name: RESUME_AGENT_TOOL,
        description:
          'Reopen a previously closed (`shutdown`) subagent so `send_input` can continue it, subject to depth and concurrency limits.',
        parameters: resumeParameters,
        callers: ['model'],
        replay: 'safe',
        executionMode: 'parallel',
        async execute(rawArgs, api, callCtx) {
          const selfSubagent = await api.snapshot(SubagentDoc, api.conversationId, callCtx);
          if (selfSubagent?.role !== null && selfSubagent?.role !== undefined) {
            return { isError: true, output: [{ type: 'text', text: DEPTH_LIMIT_ERROR }] };
          }

          const parent = await conversations().idOf(api.conversationId);
          if (!parent) throw new Error('This conversation is not registered.');

          const parentPlanning = ctx.has('plan') ? await ctx.use('plan').isPlanning(api.conversationId) : false;
          const resumed = await manager.resumeAgent({
            ownerConversationId: parent,
            id: rawArgs.id.trim(),
            parentPlanning,
          });
          if (!resumed.ok) {
            return { isError: true, output: [{ type: 'text', text: resumed.error }] };
          }
          const payload = ResumeAgentResultSchema.parse({ status: resumed.status });
          return { output: [{ type: 'text', text: JSON.stringify(payload) }] };
        },
      }),
      effect: 'unknown',
      allowInPlan: () => true,
    };

    const agentBranchTool: ModuleTool = {
      ...defineTool({
        name: AGENT_BRANCH_TOOL,
        description:
          'Apply or discard a staged `dry_run` LayerFS branch produced by a project-bound subagent.',
        parameters: agentBranchParameters,
        callers: ['model'],
        replay: 'safe',
        executionMode: 'parallel',
        async execute(rawArgs, api, callCtx) {
          type DetailsValue = Parameters<typeof api.details>[0];
          const selfSubagent = await api.snapshot(SubagentDoc, api.conversationId, callCtx);
          if (selfSubagent?.role !== null && selfSubagent?.role !== undefined) {
            return { isError: true, output: [{ type: 'text', text: DEPTH_LIMIT_ERROR }] };
          }

          const parent = await conversations().idOf(api.conversationId);
          if (!parent) throw new Error('This conversation is not registered.');

          const parentPlanning = ctx.has('plan') ? await ctx.use('plan').isPlanning(api.conversationId) : false;
          const activeTurn = await conversations().activeTurnOf(api.conversationId);
          const rootRequestId = activeTurn?.rootRequestId ?? null;
          const branch = rawArgs.branch.trim();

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

          try {
            if (rawArgs.action === 'discard') {
              const dropped = workspaces.discardStagedBranch(branch);
              const details = AgentBranchDetailsSchema.parse({ action: 'discard', branch }) as DetailsValue;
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
            const details = AgentBranchDetailsSchema.parse({
              action: 'apply',
              branch,
              ...(applied.changedFiles.length ? { changedFiles: applied.changedFiles } : {}),
            }) as DetailsValue;
            await api.details(details, callCtx);
            const summary = applied.changedFiles.length
              ? `Applied staged LayerFS branch \`${branch}\` (${applied.description}) to host: ${applied.changedFiles.join(', ')}.`
              : `Applied staged LayerFS branch \`${branch}\` (${applied.description}): no file changes.`;
            return { output: [{ type: 'text', text: summary }], details };
          } catch (error) {
            const text = error instanceof Error ? error.message : String(error);
            return { isError: true, output: [{ type: 'text', text }] };
          }
        },
      }),
      effect: 'unknown',
      allowInPlan: args => args.action === 'discard',
    };

    return {
      name: 'task',
      description:
        'Multi-agent subagent system (Codex V1 parity: spawn_agent, send_input, wait_agent, close_agent, resume_agent) with LayerFS workspace isolation and agent_branch.',
      api: {
        isIsolatedWorkspace: cwd => workspaces.isManagedMountPath(cwd),
        onDispatch: manager.onDispatch,
        listTasks: (ownerConversationId, opts) => manager.listTasks(ownerConversationId, opts),
        listActiveOrUnreportedTasks: (ownerConversationId, opts) =>
          ledger ? ledger.listActiveOrUnreportedByOwner(ownerConversationId, opts) : { tasks: [], total: 0 },
        taskIdForReport(conversationId, requestId) {
          const task = ledger?.getByReportRequestId(requestId);
          return task?.ownerConversationId === conversationId ? task.id : undefined;
        },
        listTasksForBriefing: opts => manager.listTasksForBriefing(opts),
        getTask: (ownerConversationId, taskId) => manager.getTask(ownerConversationId, taskId),
        stopTask: (ownerConversationId, taskId) => manager.stopTask(ownerConversationId, taskId),
      } satisfies TaskApi,
      async start() {
        ledger = await openTasksLedger(ctx.directory, ctx.now);
        manager.start();
      },
      ready() {
        manager.ready();
      },
      async stop() {
        await manager.stop();
        await workspaces.cleanupAll();
        ledger?.close();
        ledger = undefined;
      },
      contributes: {
        'conversations.preResume': () => manager.prepareRecovery(),
        'conversations.legacyReport': lookup => manager.resolveLegacyReport(lookup),
      },
      tools: [spawnTool, sendInputTool, waitTool, closeTool, resumeTool, agentBranchTool],
      sections: [
        section('task', input =>
          input.agent.tools.some(t => t.name === SPAWN_AGENT_TOOL) ? SUBAGENT_GUIDE : undefined,
        ),
      ],
      hooks: [
        hook(ToolTask, {
          beforeTool: async (call, api, callCtx) => {
            const sub = await api.snapshot(SubagentDoc, api.conversationId, callCtx);
            if (!sub?.role) return undefined;
            if (SUBAGENT_TOOL_SET.has(call.name)) {
              return { block: DEPTH_LIMIT_ERROR };
            }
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
              if (SUBAGENT_TOOL_SET.has(tool.name)) {
                return { isError: true, output: [{ type: 'text', text: DEPTH_LIMIT_ERROR }] };
              }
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
}

export default taskModule();
