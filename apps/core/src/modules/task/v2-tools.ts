import { randomUUID } from 'node:crypto';
import type { ConversationDocToken, ToolExecutionApi } from '@earendil-works/pi-durable';
import {
  AGENT_BRANCH_TOOL,
  AgentBranchDetailsSchema,
  FOLLOWUP_TASK_TOOL,
  FollowupTaskResultSchema,
  INTERRUPT_AGENT_TOOL,
  InterruptAgentResultSchema,
  LIST_AGENTS_TOOL,
  ListAgentsResultSchema,
  SEND_MESSAGE_TOOL,
  SendMessageResultSchema,
  SPAWN_AGENT_TOOL,
  SpawnAgentDetailsSchema,
  SpawnAgentResultSchema,
  SUBAGENT_LIMITS,
  WAIT_AGENT_TOOL,
  WaitAgentDetailsSchema,
  WaitAgentResultSchema,
  type AgentWorkspaceMode,
  type ForkTurns,
} from '@wivyn/protocol';
import { defineTool, type ModuleContext, type ModuleTool } from '../../runtime/module.js';
import type { createSubagentManager, SubagentState } from './background.js';
import type { TaskOrigin, TasksLedger } from './ledger.js';
import { ROOT_AGENT_PATH, validateTaskName } from './paths.js';
import {
  agentBranchParameters,
  followupTaskParameters,
  formatBranchRejection,
  interruptParameters,
  listAgentsParameters,
  resolveSubagentModelAndThinking,
  sendMessageParameters,
  spawnParameters,
  waitParameters,
} from './schemas.js';
import { recoverApplications } from './storage-recovery.js';
import type { TurnWorkspaceManager, WorkspaceFileEdit } from './workspace.js';

export const ROOT_ONLY_V2_ERROR =
  'Subagent nesting is not enabled yet; only `/root` may call this tool.';

type SubagentManager = ReturnType<typeof createSubagentManager>;

export type V2ToolsDeps = {
  readonly ctx: ModuleContext;
  readonly getLedger: () => TasksLedger | undefined;
  readonly subagentDoc: ConversationDocToken<SubagentState>;
  readonly manager: SubagentManager;
  readonly workspaces: TurnWorkspaceManager;
  readonly applyHostEdits: (
    parent: string,
    rootRequestId: string | null,
    projectCwd: string,
    edits: readonly WorkspaceFileEdit[],
    options?: { alreadyLocked?: boolean },
  ) => Promise<void>;
};

export function createV2SubagentTools(deps: V2ToolsDeps): ModuleTool[] {
  const { ctx, getLedger, subagentDoc, manager, workspaces, applyHostEdits } = deps;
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
    readonly callerPlanning: boolean;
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
      const liveParentPlanning =
        ctx.has('plan') && sub.parentNativeId !== null
          ? await ctx.use('plan').isPlanning(sub.parentNativeId as typeof api.conversationId)
          : false;
      return {
        isSubagent: true,
        treeId,
        ownerConversationId,
        callerAgentId,
        callerPath,
        callerPlanning: Boolean(sub.parentPlanning || liveParentPlanning),
      };
    }

    const ownerConversationId = await conversations().idOf(api.conversationId);
    if (!ownerConversationId) throw new Error('This conversation is not registered.');
    const callerPlanning = ctx.has('plan')
      ? await ctx.use('plan').isPlanning(api.conversationId)
      : false;
    return {
      isSubagent: false,
      treeId: ownerConversationId,
      ownerConversationId,
      callerAgentId: ownerConversationId,
      callerPath: ROOT_AGENT_PATH,
      callerPlanning,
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

        const mode: AgentWorkspaceMode = rawArgs.mode ?? 'shared';
        const forkTurns: ForkTurns = rawArgs.fork_turns ?? 'all';

        if (caller.callerPlanning && mode === 'dry_run') {
          return {
            isError: true,
            output: [
              {
                type: 'text',
                text: 'Not while planning: cannot spawn a `dry_run` subagent until the owner starts your plan.',
              },
            ],
          };
        }

        const activeTurn = await conversations().activeTurnOf(api.conversationId);
        const rootRequestId = activeTurn?.rootRequestId ?? null;
        const parentInfo = (await conversations().workspaces()).find(
          c => c.conversationId === caller.ownerConversationId,
        );
        const projectCwd = parentInfo?.project?.cwd ?? null;

        if (mode === 'dry_run' && !projectCwd) {
          return {
            isError: true,
            output: [
              {
                type: 'text',
                text: '`mode: "dry_run"` requires an attached project directory.',
              },
            ],
          };
        }

        const parentAgent = await api.agent(callCtx);
        const resolved = resolveSubagentModelAndThinking(ctx, {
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
        const reportTaskIds = (() => {
          if (!origin?.report) return [];
          const ids = new Set<string>();
          if (origin.report.contributors?.length) {
            for (const c of origin.report.contributors) ids.add(c.taskId);
          } else if (origin.rootRequestId && getLedger()) {
            for (const id of getLedger()!.getTaskIdsByReportRequestId(origin.rootRequestId)) {
              if (getLedger()!.get(id)?.ownerConversationId === caller.ownerConversationId) {
                ids.add(id);
              }
            }
          }
          if (ids.size === 0) ids.add(origin.report.taskId);
          return [...ids];
        })();
        const outreachOrigin: TaskOrigin = (() => {
          if (origin?.routine) return `routine:${origin.routine.automationId}`;
          if (reportTaskIds.length > 0) {
            const origins = reportTaskIds.map(
              id => manager.getTask(caller.ownerConversationId, id)?.outreachOrigin ?? 'unknown',
            );
            const routineOrigin = origins.find(o => o.startsWith('routine:'));
            if (routineOrigin) return routineOrigin;
            if (origins.every(o => o === 'owner')) return 'owner';
            return 'unknown';
          }
          return origin?.provenance === 'owner' ? 'owner' : 'unknown';
        })();

        if (ctx.has('proactivity')) {
          if (reportTaskIds.length > 0) {
            for (const taskId of reportTaskIds) {
              ctx.use('proactivity').captureTasks([identity.agentId], {
                owner: false,
                runId: origin?.routine?.runId,
                taskId,
              });
            }
          } else {
            ctx.use('proactivity').captureTasks([identity.agentId], {
              owner: origin?.provenance === 'owner',
              runId: origin?.routine?.runId,
              taskId: origin?.report?.taskId,
            });
          }
        }

        try {
          const spawned = await manager.spawn({
            agentId: identity.agentId,
            childRequestId: identity.childRequestId,
            ownerConversationId: caller.ownerConversationId,
            treeId: caller.treeId,
            parentAgentPath: caller.callerPath,
            parentNativeId: api.conversationId,
            parentRequestId: rootRequestId,
            outreachOrigin,
            parentPlanning: caller.callerPlanning,
            parentAgent,
            projectCwd,
            taskName,
            message,
            forkTurns,
            mode,
            resolvedModel: resolved.model,
            resolvedThinking: resolved.thinking,
            parentApi: resolved.parentApi,
            childApi: resolved.childApi,
          });

          const payload = SpawnAgentResultSchema.parse({
            task_name: spawned.taskName,
            agent_path: spawned.agentPath,
          });
          const details = SpawnAgentDetailsSchema.parse({
            agent_id: spawned.record.id,
            task_name: spawned.taskName,
            agent_path: spawned.agentPath,
            conversationId: spawned.conversationId,
            mode,
            fork_turns: forkTurns,
            ...(resolved.model?.modelId ? { model: resolved.model.modelId } : {}),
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
    allowInPlan: args => args.mode !== 'dry_run',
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
        const res = await manager.sendMessage({
          treeId: caller.treeId,
          callerAgentId: caller.callerAgentId,
          callerPath: caller.callerPath,
          target: rawArgs.target,
          message: rawArgs.message,
          originRequestId: activeTurn?.rootRequestId ?? null,
          messageId,
        });
        if (!res.ok) {
          return { isError: true, output: [{ type: 'text', text: res.error }] };
        }
        const payload = SendMessageResultSchema.parse({ ok: true });
        return { output: [{ type: 'text', text: JSON.stringify(payload) }] };
      },
    }),
    effect: 'none',
    allowInPlan: () => true,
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

        const activeTurn = await conversations().activeTurnOf(api.conversationId);
        const submissionId = await api.memo('followupSubmissionId', randomUUID(), callCtx);
        const res = await manager.followupTask({
          treeId: caller.treeId,
          ownerConversationId: caller.ownerConversationId,
          callerAgentId: caller.callerAgentId,
          callerPath: caller.callerPath,
          target: rawArgs.target,
          message: rawArgs.message,
          callerPlanning: caller.callerPlanning,
          parentRequestId: activeTurn?.rootRequestId ?? null,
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
    allowInPlan: () => true,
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
    allowInPlan: () => true,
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
    allowInPlan: () => true,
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
        const caller = await resolveCaller(api, callCtx);
        if (caller.isSubagent) {
          return { isError: true, output: [{ type: 'text', text: ROOT_ONLY_V2_ERROR }] };
        }

        const activeTurn = await conversations().activeTurnOf(api.conversationId);
        const rootRequestId = activeTurn?.rootRequestId ?? null;
        const branch = rawArgs.branch.trim();

        if (rawArgs.action === 'apply' && caller.callerPlanning) {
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

        const ledger = getLedger();
        if (!ledger) {
          return { isError: true, output: [{ type: 'text', text: 'Subagent ledger is not open.' }] };
        }

        try {
          if (rawArgs.action === 'discard') {
            const dropped = ledger.discardStagedBranch(branch, caller.ownerConversationId);
            if (!dropped.ok) {
              return {
                isError: true,
                output: [{ type: 'text', text: formatBranchRejection(branch, dropped.reason) }],
              };
            }
            const details = AgentBranchDetailsSchema.parse({ action: 'discard', branch }) as DetailsValue;
            await api.details(details, callCtx);
            return {
              output: [
                {
                  type: 'text',
                  text: `Discarded staged LayerFS branch \`${branch}\` (${dropped.record.description}, ${dropped.record.edits.length} staged file(s)). Host project was not modified.`,
                },
              ],
              details,
            };
          }

          const publishApplication = async (
            description: string,
            applied: { changedFiles: string[]; mergedFiles: string[] },
          ) => {
            const details = AgentBranchDetailsSchema.parse({
              action: 'apply',
              branch,
              ...(applied.changedFiles.length ? { changedFiles: applied.changedFiles } : {}),
              ...(applied.mergedFiles.length ? { mergedFiles: applied.mergedFiles } : {}),
            }) as DetailsValue;
            await api.details(details, callCtx);
            const mergedNote = applied.mergedFiles.length
              ? ` (auto-merged: ${applied.mergedFiles.join(', ')})`
              : '';
            const summary = applied.changedFiles.length
              ? `Applied staged LayerFS branch \`${branch}\` (${description}) to host: ${applied.changedFiles.join(', ')}${mergedNote}.`
              : `Applied staged LayerFS branch \`${branch}\` (${description}): no file changes.`;
            return { output: [{ type: 'text' as const, text: summary }], details };
          };

          const applicationId = JSON.stringify([caller.ownerConversationId, api.taskId, api.callId]);
          const prior = ledger.application(branch, caller.ownerConversationId);
          if (prior?.applied && prior.applicationId === applicationId) {
            return await publishApplication(ledger.getStagedBranch(branch)!.description, prior.outcome);
          }

          const owner = await conversations().resolve(caller.ownerConversationId);
          const afterEntry =
            (await owner.entries({ order: 'descending' }, 1, undefined, callCtx)).items[0]?.id ?? null;
          const claimed = ledger.claimStagedBranchForApply(branch, caller.ownerConversationId);
          if (!claimed.ok) {
            return {
              isError: true,
              output: [{ type: 'text', text: formatBranchRejection(branch, claimed.reason) }],
            };
          }

          let applied: Awaited<ReturnType<typeof workspaces.applyStagedEdits>>;
          try {
            applied = await workspaces.applyStagedEdits({
              projectCwd: claimed.record.projectCwd,
              branchLabel: claimed.record.description,
              edits: claimed.record.edits,
              beforeApply: (outcome, edits) =>
                ledger.prepareApplication(
                  branch,
                  caller.ownerConversationId,
                  applicationId,
                  rootRequestId,
                  afterEntry,
                  outcome,
                  edits,
                ),
              baselines: claimed.record.baselines,
              applyCleanEdits: (edits, applyOpts) =>
                applyHostEdits(
                  caller.ownerConversationId,
                  rootRequestId,
                  claimed.record.projectCwd,
                  edits,
                  applyOpts,
                ),
            });
          } catch (applyErr) {
            if (ledger.application(branch, caller.ownerConversationId)) {
              await recoverApplications(ledger, branch);
            } else {
              ledger.releaseStagedBranchClaim(branch);
            }
            throw applyErr;
          }

          if (applied.conflictFiles.length > 0) {
            ledger.releaseStagedBranchClaim(branch);
            const details = AgentBranchDetailsSchema.parse({
              action: 'apply',
              branch,
              conflictFiles: applied.conflictFiles,
            }) as DetailsValue;
            await api.details(details, callCtx);
            return {
              isError: true,
              output: [
                {
                  type: 'text',
                  text:
                    `Could not apply staged LayerFS branch \`${branch}\` (${claimed.record.description}) because host files diverged with conflicts (${applied.conflictFiles.join(', ')}). Host project was not modified.\n\n` +
                    applied.conflictDetails.join('\n'),
                },
              ],
              details,
            };
          }

          ledger.completeStagedBranchApply(branch, caller.ownerConversationId, applicationId);
          return await publishApplication(claimed.record.description, applied);
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          return { isError: true, output: [{ type: 'text', text }] };
        }
      },
    }),
    effect: 'unknown',
    allowInPlan: args => args.action === 'discard',
  };

  return [
    spawnTool,
    sendMessageTool,
    followupTaskTool,
    waitTool,
    interruptTool,
    listTool,
    agentBranchTool,
  ];
}
