import { randomUUID } from 'node:crypto';
import type { ConversationDocToken, ToolExecutionApi } from '@earendil-works/pi-durable';
import {
  FOLLOWUP_TASK_TOOL,
  FollowupTaskResultSchema,
  INTERRUPT_AGENT_TOOL,
  InterruptAgentResultSchema,
  LIST_AGENTS_TOOL,
  ListAgentsResultSchema,
  SEND_MESSAGE_TOOL,
  SendMessageResultSchema,
  SPAWN_AGENT_TOOL,
  SpawnAgentArgumentsSchema,
  SpawnAgentDetailsSchema,
  SpawnAgentResultSchema,
  SUBAGENT_LIMITS,
  WAIT_AGENT_TOOL,
  WaitAgentDetailsSchema,
  WaitAgentResultSchema,
  type ForkTurns,
  type SubagentIsolation,
} from '@wivyn/protocol';
import { defineTool, type ModuleContext, type ModuleTool } from '../../runtime/module.js';
import type { createSubagentManager, SubagentState } from './background.js';
import { delegationKey } from './ledger-schema.js';
import type { TaskOrigin, TasksLedger } from './ledger.js';
import { ROOT_AGENT_PATH, validateTaskName } from './paths.js';
import {
  followupTaskParameters,
  interruptParameters,
  listAgentsParameters,
  resolveSubagentModelAndThinking,
  sendMessageParameters,
  spawnParameters,
  waitParameters,
} from './schemas.js';
import { resolveGitWorktreeSource } from './worktree.js';

export const ROOT_ONLY_V2_ERROR =
  'Subagent nesting is not enabled yet; only `/root` may call this tool.';

const ALLOWED_SPAWN_KEYS = new Set([
  'working_dir',
  'isolation',
  'task_name',
  'message',
  'fork_turns',
  'model',
  'reasoning_effort',
]);

type SubagentManager = ReturnType<typeof createSubagentManager>;

export type V2ToolsDeps = {
  readonly ctx: ModuleContext;
  readonly getLedger: () => TasksLedger | undefined;
  readonly subagentDoc: ConversationDocToken<SubagentState>;
  readonly manager: SubagentManager;
};

export function createV2SubagentTools(deps: V2ToolsDeps): ModuleTool[] {
  const { ctx, getLedger, subagentDoc, manager } = deps;
  const conversations = () => ctx.use('conversations');

  async function resolveCaller(
    api: ToolExecutionApi,
    callCtx: Parameters<ModuleTool['execute']>[2],
  ): Promise<{
    readonly isSubagent: boolean;
    readonly treeId: string;
    readonly ownerConversationId: string;
    readonly callerAgentId: string;
    readonly callerPath: string;
  }> {
    const sub = await api.snapshot(subagentDoc, api.conversationId, callCtx);
    if (sub?.isSubagent) {
      const ledgerRow =
        (sub.agentId ? getLedger()?.get(sub.agentId) : undefined) ??
        getLedger()?.getByChildNativeId(api.conversationId as number);
      const ownerConversationId =
        sub.parentConversationId ??
        ledgerRow?.ownerConversationId ??
        (await conversations().rootOf(api.conversationId));
      if (!ownerConversationId) throw new Error('Subagent parent conversation is not registered.');
      const treeId = sub.treeId ?? ledgerRow?.treeId ?? ownerConversationId;
      const callerAgentId = sub.agentId ?? ledgerRow?.id ?? String(api.conversationId);
      const callerPath = sub.agentPath ?? ledgerRow?.agentPath ?? `${ROOT_AGENT_PATH}/unknown`;
      return {
        isSubagent: true,
        treeId,
        ownerConversationId,
        callerAgentId,
        callerPath,
      };
    }

    const ownerConversationId = await conversations().idOf(api.conversationId);
    if (!ownerConversationId) throw new Error('This conversation is not registered.');
    return {
      isSubagent: false,
      treeId: ownerConversationId,
      ownerConversationId,
      callerAgentId: ownerConversationId,
      callerPath: ROOT_AGENT_PATH,
    };
  }

  async function delegation(api: ToolExecutionApi) {
    const source = await conversations().provenanceOf(api.conversationId, api.taskId);
    const requestId = source?.rootRequestId;
    return {
      parentRequestId: requestId ?? null,
      capture(agentId: string, submissionId: string): TaskOrigin {
        if (!ctx.has('proactivity')) return 'unknown';
        return ctx.use('proactivity').captureTasks([delegationKey(agentId, submissionId)], {
          owner: source?.provenance === 'owner',
          runId: source?.routine?.runId,
          taskId: source?.report?.taskId,
          ...(source?.report && requestId ? {
            turn: { conversationId: source.rootConversationId, requestId },
            contributors: source.report.contributors?.map(c => c.taskId),
          } : {}),
        });
      },
    };
  }

  const spawnTool: ModuleTool = {
    ...defineTool({
      name: SPAWN_AGENT_TOOL,
      description:
        'Spawn a new asynchronous subagent at `/root/<task_name>` and immediately receive `{ task_name, agent_path }`. ' +
        `Up to ${SUBAGENT_LIMITS.maxActiveSubagents} subagents may be actively running per conversation; idle subagents remain reusable via \`followup_task\`.`,
      parameters: spawnParameters,
      callers: ['model'],
      replay: 'safe',
      executionMode: 'parallel',
      async execute(rawArgs, api, callCtx) {
        type DetailsValue = Parameters<typeof api.details>[0];
        const caller = await resolveCaller(api, callCtx);
        if (caller.isSubagent) {
          return { isError: true, output: [{ type: 'text', text: ROOT_ONLY_V2_ERROR }] };
        }

        // Reject obsolete or unknown arguments (such as `mode` / `workspace_mode`) at the tool boundary
        // so an old isolation request can never silently become a shared edit.
        const rawRecord = rawArgs as Record<string, unknown>;
        const unexpectedKeys = Object.keys(rawRecord).filter(
          key => !ALLOWED_SPAWN_KEYS.has(key) && rawRecord[key] !== undefined,
        );
        if (unexpectedKeys.length > 0) {
          return {
            isError: true,
            output: [
              {
                type: 'text',
                text: `Unsupported \`spawn_agent\` argument(s): ${unexpectedKeys.join(', ')}. Use \`working_dir\` for another project and \`isolation: "shared" | "worktree"\` for worktree isolation.`,
              },
            ],
          };
        }

        const checkedName = validateTaskName(rawArgs.task_name ?? '');
        if (!checkedName.ok) {
          return { isError: true, output: [{ type: 'text', text: checkedName.error }] };
        }
        const taskName = checkedName.value;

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

        const parsedStrict = SpawnAgentArgumentsSchema.safeParse(rawArgs);
        if (!parsedStrict.success) {
          return {
            isError: true,
            output: [{ type: 'text', text: `Invalid \`spawn_agent\` arguments: ${parsedStrict.error.issues[0]?.message ?? 'schema_validation_failed'}` }],
          };
        }

        const forkTurns: ForkTurns = parsedStrict.data.fork_turns ?? 'all';
        const isolation: SubagentIsolation = parsedStrict.data.isolation ?? 'shared';

        const source = await delegation(api);
        const parentInfo = (await conversations().workspaces()).find(
          c => c.conversationId === caller.ownerConversationId,
        );
        let projectCwd = parentInfo?.project?.cwd ?? null;
        const requested = parsedStrict.data.working_dir;
        if (requested !== undefined) {
          try {
            projectCwd = await conversations().projectDirectory(requested);
          } catch {
            return { isError: true, output: [{ type: 'text', text: 'working_dir must be an existing absolute directory: ' + requested }] };
          }
        }

        if (isolation === 'worktree') {
          if (!projectCwd) {
            return {
              isError: true,
              output: [
                {
                  type: 'text',
                  text: 'isolation="worktree" requires a Git project directory (set working_dir or attach a Git project to the parent conversation).',
                },
              ],
            };
          }
          try {
            await resolveGitWorktreeSource(projectCwd);
          } catch (error) {
            const text = error instanceof Error ? error.message : String(error);
            return { isError: true, output: [{ type: 'text', text }] };
          }
        }

        const parentAgent = await api.agent(callCtx);
        const resolved = resolveSubagentModelAndThinking(ctx, {
          requestedModel: parsedStrict.data.model,
          requestedEffort: parsedStrict.data.reasoning_effort,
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

        const outreachOrigin = source.capture(identity.agentId, identity.childRequestId);

        try {
          const spawned = await manager.spawn({
            agentId: identity.agentId,
            childRequestId: identity.childRequestId,
            ownerConversationId: caller.ownerConversationId,
            treeId: caller.treeId,
            parentAgentPath: caller.callerPath,
            parentNativeId: api.conversationId,
            parentRequestId: source.parentRequestId,
            outreachOrigin,
            parentAgent,
            projectCwd,
            isolation,
            taskName,
            message,
            forkTurns,
            resolvedModel: resolved.model,
            resolvedThinking: resolved.thinking,
            parentApi: resolved.parentApi,
            childApi: resolved.childApi,
          });

          const isWorktree = spawned.record.isolation === 'worktree' && Boolean(spawned.record.worktreePath);
          const payload = SpawnAgentResultSchema.parse({
            task_name: spawned.taskName,
            agent_path: spawned.agentPath,
            ...(isWorktree
              ? { isolation: 'worktree' as const, worktree_path: spawned.record.worktreePath! }
              : {}),
          });
          const details = SpawnAgentDetailsSchema.parse({
            agent_id: spawned.record.id,
            task_name: spawned.taskName,
            agent_path: spawned.agentPath,
            conversationId: spawned.conversationId,
            fork_turns: forkTurns,
            ...(resolved.model?.modelId ? { model: resolved.model.modelId } : {}),
            ...(isWorktree
              ? {
                  isolation: 'worktree' as const,
                  worktree_path: spawned.record.worktreePath!,
                  ...(spawned.record.sourceRepoDir
                    ? { source_repo_dir: spawned.record.sourceRepoDir }
                    : {}),
                }
              : {}),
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
  };

  const sendMessageTool: ModuleTool = {
    ...defineTool({
      name: SEND_MESSAGE_TOOL,
      description:
        'Send a non-waking mailbox message to another agent (`target` resolved relative to your path or starting with `/root`). ' +
        'Steers an actively running recipient promptly; stays queued if idle without starting a new turn.',
      parameters: sendMessageParameters,
      callers: ['model'],
      replay: 'safe',
      executionMode: 'parallel',
      async execute(rawArgs, api, callCtx) {
        const caller = await resolveCaller(api, callCtx);
        const activeTurn = await conversations().activeTurnOf(api.conversationId);
        const messageId = await api.memo('sendMessageId', randomUUID(), callCtx);

        let capture: ((agentId: string, msgId: string) => void) | undefined;
        if (ctx.has('proactivity')) {
          if (caller.isSubagent) {
            const senderRow = getLedger()?.get(caller.callerAgentId);
            const senderTurnNumber = senderRow?.turnCount ?? 1;
            capture = (targetAgentId, msgId) => {
              ctx.use('proactivity').captureTasks([delegationKey(targetAgentId, msgId)], {
                taskTurn: {
                  ownerConversationId: caller.ownerConversationId,
                  agentId: caller.callerAgentId,
                  turnNumber: senderTurnNumber,
                },
              });
            };
          } else {
            const source = await delegation(api);
            capture = (targetAgentId, msgId) => {
              source.capture(targetAgentId, msgId);
            };
          }
        }

        const res = await manager.sendMessage({
          treeId: caller.treeId,
          callerAgentId: caller.callerAgentId,
          callerPath: caller.callerPath,
          target: rawArgs.target,
          message: rawArgs.message,
          originRequestId: activeTurn?.rootRequestId ?? null,
          messageId,
          capture,
        });
        if (!res.ok) {
          return { isError: true, output: [{ type: 'text', text: res.error }] };
        }
        const payload = SendMessageResultSchema.parse({ ok: true });
        return { output: [{ type: 'text', text: JSON.stringify(payload) }] };
      },
    }),
    effect: 'none',
  };

  const followupTaskTool: ModuleTool = {
    ...defineTool({
      name: FOLLOWUP_TASK_TOOL,
      description:
        'Assign a follow-up task to an existing subagent (`target` path; cannot target `/root`), preserving its history and model config. ' +
        'Starts a new turn if idle or queues behind an active turn.',
      parameters: followupTaskParameters,
      callers: ['model'],
      replay: 'safe',
      executionMode: 'parallel',
      async execute(rawArgs, api, callCtx) {
        const caller = await resolveCaller(api, callCtx);
        if (caller.isSubagent) {
          return { isError: true, output: [{ type: 'text', text: ROOT_ONLY_V2_ERROR }] };
        }

        const source = await delegation(api);
        const submissionId = await api.memo('followupSubmissionId', randomUUID(), callCtx);
        const res = await manager.followupTask({
          treeId: caller.treeId,
          ownerConversationId: caller.ownerConversationId,
          callerAgentId: caller.callerAgentId,
          callerPath: caller.callerPath,
          target: rawArgs.target,
          message: rawArgs.message,
          parentRequestId: source.parentRequestId,
          capture: source.capture,
          submissionId,
        });
        if (!res.ok) {
          return { isError: true, output: [{ type: 'text', text: res.error }] };
        }
        const payload = FollowupTaskResultSchema.parse({ ok: true, agent_path: res.agentPath });
        return { output: [{ type: 'text', text: JSON.stringify(payload) }] };
      },
    }),
    effect: 'unknown',
  };

  const waitTool: ModuleTool = {
    ...defineTool({
      name: WAIT_AGENT_TOOL,
      description:
        'Wait until your mailbox receives a new update (`FINAL_ANSWER` or `MESSAGE`), the turn is aborted, or `timeout_ms` expires. ' +
        'Updates enter your context as mailbox messages; `wait_agent` returns only `{ message, timed_out }`.',
      parameters: waitParameters,
      callers: ['model'],
      replay: 'safe',
      executionMode: 'parallel',
      async execute(rawArgs, api, callCtx) {
        type DetailsValue = Parameters<typeof api.details>[0];
        const caller = await resolveCaller(api, callCtx);
        const handle = await ctx.harness().conversation(api.conversationId, callCtx);
        if (!handle) {
          return {
            isError: true,
            output: [{ type: 'text', text: 'Caller conversation is unavailable.' }],
          };
        }

        const waited = await manager.waitMailbox({
          treeId: caller.treeId,
          recipientAgentId: caller.callerAgentId,
          conversationHandle: handle,
          timeoutMs: rawArgs.timeout_ms,
          abortSignal: callCtx.abortSignal,
        });
        if (!waited.ok) {
          return { isError: true, output: [{ type: 'text', text: waited.error }] };
        }

        const payload = WaitAgentResultSchema.parse({
          message: waited.message,
          timed_out: waited.timedOut,
        });
        const details = WaitAgentDetailsSchema.parse(payload) as DetailsValue;
        await api.details(details, callCtx);
        return {
          output: [{ type: 'text', text: JSON.stringify(payload) }],
          details,
        };
      },
    }),
    effect: 'none',
  };

  const interruptTool: ModuleTool = {
    ...defineTool({
      name: INTERRUPT_AGENT_TOOL,
      description:
        'Abort an active subagent turn cleanly (`interrupted`), keeping the agent reusable via `followup_task`. ' +
        'Cannot interrupt `/root` or self. Does not emit a `FINAL_ANSWER`.',
      parameters: interruptParameters,
      callers: ['model'],
      replay: 'safe',
      executionMode: 'parallel',
      async execute(rawArgs, api, callCtx) {
        const caller = await resolveCaller(api, callCtx);
        if (caller.isSubagent) {
          return { isError: true, output: [{ type: 'text', text: ROOT_ONLY_V2_ERROR }] };
        }

        const res = await manager.interruptAgent({
          treeId: caller.treeId,
          ownerConversationId: caller.ownerConversationId,
          callerPath: caller.callerPath,
          target: rawArgs.target,
        });
        if (!res.ok) {
          return { isError: true, output: [{ type: 'text', text: res.error }] };
        }
        const payload = InterruptAgentResultSchema.parse({ previous_status: res.previousStatus });
        return { output: [{ type: 'text', text: JSON.stringify(payload) }] };
      },
    }),
    effect: 'unknown',
  };

  const listTool: ModuleTool = {
    ...defineTool({
      name: LIST_AGENTS_TOOL,
      description:
        'List subagents in this conversation tree and their current statuses, optionally filtered by `path_prefix`.',
      parameters: listAgentsParameters,
      callers: ['model'],
      replay: 'safe',
      executionMode: 'parallel',
      async execute(rawArgs, api, callCtx) {
        const caller = await resolveCaller(api, callCtx);
        const res = manager.listAgents({
          treeId: caller.treeId,
          callerPath: caller.callerPath,
          pathPrefix: rawArgs.path_prefix,
        });
        if (!res.ok) {
          return { isError: true, output: [{ type: 'text', text: res.error }] };
        }
        const payload = ListAgentsResultSchema.parse({ agents: res.agents });
        return { output: [{ type: 'text', text: JSON.stringify(payload) }] };
      },
    }),
    effect: 'none',
  };

  return [
    spawnTool,
    sendMessageTool,
    followupTaskTool,
    waitTool,
    interruptTool,
    listTool,
  ];
}
