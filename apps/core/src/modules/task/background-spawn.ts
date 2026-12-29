import { randomBytes } from 'node:crypto';
import type { ModelThinkingLevel } from '@earendil-works/pi-ai';
import type {
  Agent,
  Conversation,
  ConversationDocToken,
  Submission,
  ToolRegistration,
} from '@earendil-works/pi-durable';
import {
  SUBAGENT_LIMITS,
  type AgentMode,
  type AgentRole,
  type ThinkingLevel,
} from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, type ModuleContext } from '../../runtime/module.js';
import { extractForkedParentMessages, FORKED_CONTEXT_ENTRY_KIND } from './fork-context.js';
import { renderSubagentReportMessage } from './helpers.js';
import type { SubagentRecord, TaskOrigin, TasksLedger } from './ledger.js';
import { childInstructions, deriveShortDescription, pickNickname } from './roles.js';
import type { TurnWorkspaceManager, WorkspaceLease } from './workspace.js';

export type SubagentState = {
  role: AgentRole | null;
  parentConversationId: string | null;
  parentPlanning: boolean;
  workspaceProjectCwd?: string | null;
  workspaceMountPath?: string | null;
  workspaceBranch?: string | null;
};

export type SpawnAgentInput = {
  agentId: string;
  childRequestId: string;
  ownerConversationId: string;
  parentNativeId: Conversation['id'];
  parentRequestId: string | null;
  outreachOrigin: TaskOrigin;
  parentPlanning: boolean;
  parentAgent: Agent;
  projectCwd: string | null;
  role: AgentRole;
  message: string;
  forkContext: boolean;
  mode: AgentMode;
  resolvedModel: { provider: string; modelId: string } | undefined;
  resolvedThinking: ThinkingLevel;
};

export type SpawnAgentOutcome = {
  readonly record: SubagentRecord;
  readonly conversationId: string;
  readonly nickname: string;
};

export async function spawnSubagent(
  deps: {
    readonly ctx: ModuleContext;
    readonly getLedger: () => TasksLedger | undefined;
    readonly isStopped: () => boolean;
    readonly subagentDoc: ConversationDocToken<SubagentState>;
    readonly workspaces: TurnWorkspaceManager;
    readonly activeLeases: Map<string, WorkspaceLease>;
    readonly childMounts: Map<Conversation['id'], { projectCwd: string; mountPath: string }>;
    readonly toolsFor: (
      role: AgentRole,
      parentPlanning: boolean,
      offered: readonly ToolRegistration[],
    ) => ToolRegistration[];
    readonly withOwnerLock: <T>(ownerId: string, fn: () => Promise<T>) => Promise<T>;
    readonly withAgentLock: <T>(agentId: string, fn: () => Promise<T>) => Promise<T>;
    readonly notifyDispatch: (row: SubagentRecord) => void;
    readonly notifyStatusChange: (agentId: string) => void;
    readonly releaseLeaseFor: (
      agentId: string,
      childNativeId: Conversation['id'] | null,
      row?: SubagentRecord,
    ) => Promise<void>;
    readonly deliverPendingOutbox: (agentId?: string) => Promise<void>;
    readonly watchSubmission: (
      agentId: string,
      turnNumber: number,
      childConversationId: string,
      childRequestId: string,
      submission: Submission,
    ) => void;
  },
  input: SpawnAgentInput,
): Promise<SpawnAgentOutcome> {
  const {
    ctx,
    getLedger,
    isStopped,
    subagentDoc,
    workspaces,
    activeLeases,
    childMounts,
    toolsFor,
    withOwnerLock,
    withAgentLock,
    notifyDispatch,
    notifyStatusChange,
    releaseLeaseFor,
    deliverPendingOutbox,
    watchSubmission,
  } = deps;
  const conversations = () => ctx.use('conversations');

  if (!getLedger()) throw new Error('Subagent ledger is not open.');

  const needsLayerFS =
    Boolean(input.projectCwd) && (input.role === 'default' || input.role === 'worker');
  if (input.mode === 'dry_run' && !needsLayerFS) {
    throw new Error('dry_run requires a default or worker agent with an attached project.');
  }

  let acquiredLease: WorkspaceLease | null = null;
  let pendingRow!: SubagentRecord;
  let nickname = '';

  await withOwnerLock(input.ownerConversationId, async () => {
    const ledger = getLedger();
    if (!ledger) throw new Error('Subagent ledger is not open.');

    const existing = ledger.get(input.agentId);
    if (existing) {
      pendingRow = existing;
      nickname =
        existing.nickname ?? pickNickname(ledger.usedNicknamesByOwner(input.ownerConversationId));
      return;
    }

    if (ledger.countOpenByOwner(input.ownerConversationId) >= SUBAGENT_LIMITS.maxThreads) {
      throw new Error(
        `Agent concurrency limit reached (${SUBAGENT_LIMITS.maxThreads} open agents). ` +
          'Call close_agent on completed or idle agents before spawning another.',
      );
    }

    if (needsLayerFS && input.projectCwd) {
      const turnKey = `${input.ownerConversationId}:${input.parentRequestId ?? 'session'}`;
      const branch = `t-${randomBytes(4).toString('hex')}`;
      acquiredLease = await workspaces.acquire({
        turnKey,
        projectCwd: input.projectCwd,
        branch,
      });
    }

    try {
      nickname = pickNickname(ledger.usedNicknamesByOwner(input.ownerConversationId));
      const description = deriveShortDescription(input.message, input.role, nickname);
      pendingRow = ledger.insertPending({
        id: input.agentId,
        ownerConversationId: input.ownerConversationId,
        parentRequestId: input.parentRequestId,
        outreachOrigin: input.outreachOrigin,
        childRequestId: input.childRequestId,
        role: input.role,
        nickname,
        description,
        prompt: input.message,
        mode: input.mode,
        modelId: input.resolvedModel?.modelId ?? null,
        thinkingLevel: input.resolvedThinking,
        workspaceProjectCwd: acquiredLease?.projectCwd ?? null,
        workspaceBranch: acquiredLease?.branch ?? null,
        workspaceHandle: acquiredLease?.workspaceHandle ?? null,
        workspaceMountPath: acquiredLease?.mountPath ?? null,
        workspaceHomeDir: acquiredLease?.homeDir ?? null,
      });
    } catch (error) {
      if (acquiredLease) {
        await acquiredLease.release().catch(() => {});
        acquiredLease = null;
      }
      throw error;
    }
    notifyDispatch(pendingRow);
  });

  if (acquiredLease) activeLeases.set(input.agentId, acquiredLease);

  return withAgentLock(input.agentId, async () => {
    const ledger = getLedger();
    if (!ledger) throw new Error('Subagent ledger is not open.');
    const current = ledger.get(input.agentId);
    if (!current) throw new Error(`Subagent ${input.agentId} disappeared.`);
    if (current.status !== 'pending_init') {
      return {
        record: current,
        conversationId: current.childConversationId ?? input.agentId,
        nickname: current.nickname ?? nickname,
      };
    }

    let childNativeId = current.childNativeId as Conversation['id'] | null;
    let childConversationId = current.childConversationId;
    try {
      const lease = activeLeases.get(input.agentId);

      if (childNativeId === null || !childConversationId) {
        const existing = await conversations().findBackgroundChild(input.agentId);
        if (existing) {
          childNativeId = existing.nativeId;
          childConversationId = existing.conversationId;
        } else {
          const forkedMessages = input.forkContext
            ? await (async () => {
                const parentHandle = await ctx
                  .harness()
                  .conversation(input.parentNativeId, BACKGROUND_CONTEXT);
                if (!parentHandle) return [];
                const classified = await conversations().classifyNativeConversation(
                  input.parentNativeId,
                );
                return extractForkedParentMessages(parentHandle, classified?.classification);
              })()
            : [];

          const offeredTools = toolsFor(
            input.role,
            input.parentPlanning,
            input.parentAgent.tools,
          );
          const childCwd = lease?.mountPath ?? input.projectCwd ?? undefined;
          const childModel = input.resolvedModel ?? input.parentAgent.model;
          let createdConversationId = '';
          const created = await ctx.harness().createConversation(
            {
              ownership: { kind: 'ownerless' },
              agent: {
                ...(childModel ? { model: childModel } : {}),
                thinkingLevel: input.resolvedThinking as ModelThinkingLevel,
                tools: offeredTools,
                instructions: childInstructions(input.role, input.mode, Boolean(lease)),
                ...(childCwd ? { cwd: childCwd } : {}),
              },
              init: async (tx, native) => {
                const subDoc = await tx.doc(subagentDoc, native);
                subDoc.role = input.role;
                subDoc.parentConversationId = input.ownerConversationId;
                subDoc.parentPlanning = input.parentPlanning;
                subDoc.workspaceProjectCwd = lease?.projectCwd ?? null;
                subDoc.workspaceBranch = lease?.branch ?? null;
                subDoc.workspaceMountPath = lease?.mountPath ?? null;
                createdConversationId = await conversations().child(tx, native, {
                  parent: input.ownerConversationId,
                  title: current.description,
                  requestId: input.childRequestId,
                  message: input.message,
                  backgroundTaskId: input.agentId,
                });
                if (forkedMessages.length > 0) {
                  await tx.appendEntry(native, {
                    kind: FORKED_CONTEXT_ENTRY_KIND,
                    model: forkedMessages,
                    data: {
                      sourceConversationId: input.ownerConversationId,
                      messageCount: forkedMessages.length,
                    },
                  });
                }
              },
            },
            BACKGROUND_CONTEXT,
          );
          childNativeId = created.id;
          childConversationId = createdConversationId;
        }
        const postChildLedger = getLedger();
        if (!postChildLedger || isStopped()) {
          return {
            record: current,
            conversationId: childConversationId,
            nickname: current.nickname ?? nickname,
          };
        }
        postChildLedger.setChild(input.agentId, childConversationId, childNativeId);
      }

      if (lease && childNativeId !== null) {
        childMounts.set(childNativeId, {
          projectCwd: lease.projectCwd,
          mountPath: lease.mountPath,
        });
      }

      const afterChild = getLedger()?.get(input.agentId);
      if (!afterChild || afterChild.status !== 'pending_init') {
        return {
          record: afterChild ?? current,
          conversationId: childConversationId,
          nickname: (afterChild ?? current).nickname ?? nickname,
        };
      }

      const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT);
      if (!handle) throw new Error('Subagent conversation is unavailable.');
      const submission = await handle.submit(
        { type: 'input', content: input.message, requestId: input.childRequestId },
        BACKGROUND_CONTEXT,
      );
      const postSubmitLedger = getLedger();
      if (!postSubmitLedger || isStopped()) {
        return {
          record: afterChild,
          conversationId: childConversationId,
          nickname: afterChild.nickname ?? nickname,
        };
      }
      postSubmitLedger.markRunning(input.agentId, { childConversationId, childNativeId });
      const running = postSubmitLedger.get(input.agentId)!;
      notifyDispatch(running);
      watchSubmission(
        input.agentId,
        running.turnCount,
        childConversationId,
        input.childRequestId,
        submission,
      );
      return {
        record: running,
        conversationId: childConversationId,
        nickname: running.nickname ?? nickname,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const latestRow = getLedger()?.get(input.agentId) ?? current;
      let leaseCleanupFailed = false;
      try {
        await releaseLeaseFor(input.agentId, childNativeId, latestRow);
      } catch {
        leaseCleanupFailed = true;
      }
      const errLedger = getLedger();
      if (errLedger && !isStopped()) {
        if (!latestRow.initialized && !leaseCleanupFailed) {
          errLedger.failInit(input.agentId, message);
          notifyStatusChange(input.agentId);
        } else {
          if (leaseCleanupFailed) errLedger.setCleanupPending(input.agentId);
          const rendered = renderSubagentReportMessage({
            id: latestRow.id,
            status: 'errored',
            role: latestRow.role,
            nickname: latestRow.nickname,
            description: latestRow.description,
            error: message,
          });
          if (
            errLedger.failTurnAndEnqueueReport({
              agentId: input.agentId,
              submissionId: input.childRequestId,
              error: message,
              renderedReport: rendered,
            })
          ) {
            notifyStatusChange(input.agentId);
            await deliverPendingOutbox(input.agentId);
          }
        }
      }
      throw error;
    }
  });
}
