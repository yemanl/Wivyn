import { randomUUID } from 'node:crypto';
import {
  LiveDoc,
  type Conversation,
  type SettledSubmissionRecord,
  type Submission,
} from '@earendil-works/pi-durable';
import {
  SUBAGENT_LIMITS,
  type AgentStatus,
  type AgentWorkspaceMode,
} from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, type ModuleContext } from '../../runtime/module.js';
import {
  type PendingFinalization,
  resolveStalePendingUnlocked,
} from './background-execution.js';
import { interruptSubagentUnlocked } from './background-leases.js';
import {
  renderCoalescedMailboxMessages,
  renderInterAgentPlainText,
} from './helpers.js';
import {
  deterministicUuidV5,
  type SubagentRecord,
  type SubagentSubmissionRecord,
  type TasksLedger,
  toVisibleAgentStatus,
} from './ledger.js';
import type { createMailboxController, createMailboxWaiters } from './mailbox.js';
import {
  resolveAgentTargetPath,
  resolveListPathPrefix,
  ROOT_AGENT_PATH,
} from './paths.js';
import { waitForMailboxUpdates, type WaitMailboxOutcome } from './wait.js';

function isConversationIdleError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { name?: unknown; code?: unknown; message?: unknown };
  const name = typeof err.name === 'string' ? err.name : '';
  const code = typeof err.code === 'string' ? err.code : '';
  const msg = typeof err.message === 'string' ? err.message : '';
  return (
    name === 'ConversationIdle' ||
    code === 'ConversationIdle' ||
    /\bConversationIdle\b/i.test(msg)
  );
}

export type MessagingHandlersDeps = {
  readonly ctx: ModuleContext;
  readonly getLedger: () => TasksLedger | undefined;
  readonly isStopped: () => boolean;
  readonly stopSignal: () => AbortSignal;
  readonly minWaitTimeoutMs: number;
  readonly interruptDrainTimeoutMs: number;
  readonly activeSubmissions: Map<string, Submission>;
  readonly activeWatchers: Set<string>;
  readonly interruptedTurns: Set<string>;
  readonly pendingFinalizations: Map<string, PendingFinalization>;
  readonly mailboxWaiters: ReturnType<typeof createMailboxWaiters>;
  readonly mailbox: ReturnType<typeof createMailboxController>;
  readonly withOwnerLock: <T>(ownerId: string, fn: () => Promise<T>) => Promise<T>;
  readonly withAgentLock: <T>(agentId: string, fn: () => Promise<T>) => Promise<T>;
  readonly resetToCheckpoint: (row: SubagentRecord) => Promise<void>;
  readonly abortPiSubmissionsForRecords: (
    childConversationId: string | null,
    records: readonly SubagentSubmissionRecord[],
  ) => Promise<void>;
  readonly scheduleReconcileRetry: () => void;
  readonly watchSubmission: (
    agentId: string,
    turnNumber: number,
    childConversationId: string,
    childRequestId: string,
    submission: Submission,
  ) => void;
  readonly finalizeFromSubmissionUnlocked: (
    agentId: string,
    turnNumber: number,
    childConversationId: string,
    childRequestId: string,
    outcome: SettledSubmissionRecord,
  ) => Promise<'resolved' | 'skipped' | 'indeterminate'>;
  readonly retryPendingFinalizationUnlocked: (
    agentId: string,
  ) => Promise<'none' | 'handled' | 'skipped' | 'indeterminate'>;
  readonly executeRecordedSubmissionUnlocked: (
    row: SubagentRecord,
    sub: SubagentSubmissionRecord,
    handle: Conversation,
  ) => Promise<{ ok: true; submissionId: string } | { ok: false; error: string }>;
};

export function createMessagingHandlers(deps: MessagingHandlersDeps) {
  const {
    ctx,
    getLedger,
    isStopped,
    stopSignal,
    minWaitTimeoutMs,
    interruptDrainTimeoutMs,
    activeSubmissions,
    activeWatchers,
    interruptedTurns,
    pendingFinalizations,
    mailboxWaiters,
    mailbox,
    withOwnerLock,
    withAgentLock,
    resetToCheckpoint,
    abortPiSubmissionsForRecords,
    scheduleReconcileRetry,
    watchSubmission,
    finalizeFromSubmissionUnlocked,
    retryPendingFinalizationUnlocked,
    executeRecordedSubmissionUnlocked,
  } = deps;
  const conversations = () => ctx.use('conversations');

  /**
   * V2 `send_message` (`QueueOnly`): writes a durable `MESSAGE` to `subagent_mailbox`.
   * Delivers to an actively running recipient (child OR `/root`) via a passive `type: 'write'`
   * entry so it NEVER starts an independent turn even during final generation, `yield`, or
   * `afterRun` (H1 + M1 + H2). Never wakes an idle recipient.
   */
  async function sendMessage(params: {
    readonly treeId: string;
    readonly callerAgentId: string;
    readonly callerPath: string;
    readonly target: string;
    readonly message: string;
    readonly originRequestId: string | null;
    readonly messageId?: string | undefined;
  }): Promise<{ ok: true } | { ok: false; error: string }> {
    const ledger = getLedger();
    if (!ledger || isStopped()) {
      return {
        ok: false,
        error: isStopped() ? 'Subagent manager is stopped.' : 'Subagent ledger is not open.',
      };
    }
    const body = params.message.trim();
    if (!body) return { ok: false, error: '`message` must be non-empty.' };

    const resolvedTarget = resolveAgentTargetPath(params.callerPath, params.target);
    if (!resolvedTarget.ok) return { ok: false, error: resolvedTarget.error };
    const targetPath = resolvedTarget.value;
    if (targetPath === params.callerPath) {
      return { ok: false, error: 'Cannot send a message to yourself.' };
    }

    const messageId = params.messageId ?? randomUUID();
    const submissionId = deterministicUuidV5(`passive-msg:${messageId}`);

    if (targetPath === ROOT_AGENT_PATH) {
      const senderRow = ledger.get(params.callerAgentId);
      const { record: msg } = ledger.enqueueMailboxMessage({
        messageId,
        treeId: params.treeId,
        recipientAgentId: params.treeId,
        recipientPath: ROOT_AGENT_PATH,
        senderAgentId: params.callerAgentId,
        senderPath: params.callerPath,
        kind: 'MESSAGE',
        body,
        triggerTurn: false,
        wakeParent: false,
        subagentTurnNumber: senderRow?.turnCount ?? null,
        originRequestId: params.originRequestId,
        provenanceJson: JSON.stringify({
          taskId: params.callerAgentId,
          status: 'finished',
          kind: 'subagent',
          description: senderRow?.description ?? `message from ${params.callerPath}`,
          senderPath: params.callerPath,
          recipientPath: ROOT_AGENT_PATH,
          messageKind: 'MESSAGE',
          originRequestId: params.originRequestId,
          subagentTurnNumber: senderRow?.turnCount ?? null,
        }),
        submissionId,
      });
      mailboxWaiters.notify(params.treeId, params.treeId);

      // M1: If `/root` is actively running outside `wait_agent`, deliver passively at the next safe boundary
      // without ever waking an idle parent.
      if (msg.deliveredAt === null && !mailboxWaiters.hasWaiters(params.treeId, params.treeId)) {
        const parentHandle = await conversations()
          .resolve(params.treeId)
          .catch(() => undefined);
        if (parentHandle && !isStopped()) {
          await mailbox.tryDeliverPassiveMessage(parentHandle, msg).catch(() => {});
        }
      }
      return { ok: true };
    }

    const targetRow = ledger.getByPath(params.treeId, targetPath);
    if (!targetRow || targetRow.status === 'shutdown') {
      return { ok: false, error: `Agent \`${targetPath}\` not found.` };
    }

    return withAgentLock(targetRow.id, async () => {
      const liveLedger = getLedger();
      if (!liveLedger || isStopped()) {
        return {
          ok: false,
          error: isStopped() ? 'Subagent manager is stopped.' : 'Subagent ledger is not open.',
        };
      }
      const latest = liveLedger.get(targetRow.id);
      if (!latest || latest.status === 'shutdown') {
        return { ok: false, error: `Agent \`${targetPath}\` not found.` };
      }

      const { record: msg } = liveLedger.enqueueMailboxMessage({
        messageId,
        treeId: params.treeId,
        recipientAgentId: latest.id,
        recipientPath: latest.agentPath,
        senderAgentId: params.callerAgentId,
        senderPath: params.callerPath,
        kind: 'MESSAGE',
        body,
        triggerTurn: false,
        wakeParent: false,
        subagentTurnNumber: latest.turnCount,
        originRequestId: params.originRequestId,
        provenanceJson: JSON.stringify({
          taskId: latest.id,
          status: 'finished',
          kind: 'subagent',
          description: latest.description,
          senderPath: params.callerPath,
          recipientPath: latest.agentPath,
          messageKind: 'MESSAGE',
          originRequestId: params.originRequestId,
          subagentTurnNumber: latest.turnCount,
        }),
        submissionId,
      });

      mailboxWaiters.notify(params.treeId, latest.id);

      if (
        msg.deliveredAt === null &&
        latest.status === 'running' &&
        !latest.interruptPending &&
        latest.childNativeId !== null &&
        !mailboxWaiters.hasWaiters(params.treeId, latest.id)
      ) {
        const handle = await ctx
          .harness()
          .conversation(latest.childNativeId as Conversation['id'], BACKGROUND_CONTEXT);
        if (handle && !isStopped()) {
          await mailbox.tryDeliverPassiveMessage(handle, msg);
        }
      }

      return { ok: true };
    });
  }

  /**
   * V2 `followup_task` (`TriggerTurn`): assigns a follow-up task to an existing subagent,
   * reusing its history and model config. Rejects `/root`, enforces plan-mode safety against
   * writable children, atomically reserves active capacity under tree lock when waking an idle
   * child (H7), steers actively running recipients at safe boundaries (M2), and persists immutable
   * delivery batches before Pi admission (H2).
   */
  async function followupTask(params: {
    readonly treeId: string;
    readonly ownerConversationId: string;
    readonly callerAgentId: string;
    readonly callerPath: string;
    readonly target: string;
    readonly message: string;
    readonly callerPlanning: boolean;
    readonly parentRequestId: string | null;
    readonly submissionId?: string | undefined;
  }): Promise<{ ok: true; agentPath: string } | { ok: false; error: string }> {
    const ledger = getLedger();
    if (!ledger || isStopped()) {
      return {
        ok: false,
        error: isStopped() ? 'Subagent manager is stopped.' : 'Subagent ledger is not open.',
      };
    }
    const body = params.message.trim();
    if (!body) return { ok: false, error: '`message` must be non-empty.' };

    const resolvedTarget = resolveAgentTargetPath(params.callerPath, params.target);
    if (!resolvedTarget.ok) return { ok: false, error: resolvedTarget.error };
    const targetPath = resolvedTarget.value;
    if (targetPath === ROOT_AGENT_PATH) {
      return { ok: false, error: "Follow-up tasks can't target the root agent (`/root`)." };
    }

    const initial = ledger.getByPath(params.treeId, targetPath);
    if (!initial || initial.status === 'shutdown') {
      return { ok: false, error: `Agent \`${targetPath}\` not found.` };
    }

    if (params.callerPlanning && !initial.parentPlanning) {
      return {
        ok: false,
        error:
          'Not while planning: cannot send `followup_task` to a writable subagent until the owner starts your plan.',
      };
    }

    const submissionId = params.submissionId ?? randomUUID();

    return withAgentLock(initial.id, async () => {
      const liveLedger = getLedger();
      if (!liveLedger || isStopped()) {
        return {
          ok: false,
          error: isStopped() ? 'Subagent manager is stopped.' : 'Subagent ledger is not open.',
        };
      }
      let row = liveLedger.get(initial.id);
      if (!row || row.status === 'shutdown') {
        return { ok: false, error: `Agent \`${targetPath}\` not found.` };
      }
      if (row.cleanupPending) return { ok: false, error: 'Agent cleanup is pending.' };
      if (row.interruptPending) {
        return {
          ok: false,
          error: 'Agent interruption is still draining; retry once cleanup completes.',
        };
      }

      const pendingFinal = await retryPendingFinalizationUnlocked(row.id);
      if (isStopped()) return { ok: false, error: 'Subagent manager is stopped.' };
      if (pendingFinal === 'indeterminate') {
        scheduleReconcileRetry();
        return { ok: false, error: 'Agent submission is still pending.' };
      }
      if (pendingFinal === 'handled' || pendingFinal === 'skipped') {
        const refreshed = liveLedger.get(row.id);
        if (!refreshed) return { ok: false, error: `Agent \`${targetPath}\` not found.` };
        row = refreshed;
      }

      const resolved = await resolveStalePendingUnlocked(
        {
          conversations: conversations(),
          isStopped,
          watchSubmission,
          finalizeFromSubmission: finalizeFromSubmissionUnlocked,
        },
        liveLedger,
        row,
        submissionId,
      );
      if (!resolved.ok) return resolved;
      if (isStopped()) return { ok: false, error: 'Subagent manager is stopped.' };
      row = resolved.row;
      if (row.cleanupPending) return { ok: false, error: 'Agent cleanup is pending.' };
      if (row.interruptPending) {
        return {
          ok: false,
          error: 'Agent interruption is still draining; retry once cleanup completes.',
        };
      }

      const existingSub = liveLedger.getSubmission(row.id, submissionId);
      if (existingSub) {
        if (
          existingSub.status === 'queued' ||
          existingSub.status === 'active' ||
          existingSub.status === 'completed'
        ) {
          return { ok: true, agentPath: row.agentPath };
        }
        if (existingSub.status === 'failed' || existingSub.status === 'aborted') {
          return {
            ok: false,
            error: existingSub.error ?? `Submission \`${submissionId}\` was ${existingSub.status}.`,
          };
        }
        if (row.status === 'shutdown' || !row.childConversationId || row.childNativeId === null) {
          return { ok: false, error: `Agent \`${targetPath}\` is no longer available.` };
        }
        const replayHandle = await ctx
          .harness()
          .conversation(row.childNativeId as Conversation['id'], BACKGROUND_CONTEXT);
        if (!replayHandle) {
          return { ok: false, error: `Agent \`${targetPath}\` conversation is unavailable.` };
        }
        const res = await executeRecordedSubmissionUnlocked(row, existingSub, replayHandle);
        return res.ok ? { ok: true, agentPath: row.agentPath } : res;
      }

      if (!row.childConversationId || row.childNativeId === null) {
        return { ok: false, error: `Agent \`${targetPath}\` conversation is not initialized.` };
      }

      const handle = await ctx
        .harness()
        .conversation(row.childNativeId as Conversation['id'], BACKGROUND_CONTEXT);
      if (isStopped()) return { ok: false, error: 'Subagent manager is stopped.' };
      if (!handle) {
        return { ok: false, error: `Agent \`${targetPath}\` conversation is unavailable.` };
      }

      const queuedMessages = liveLedger.listUndeliveredMailbox(params.treeId, row.id, {
        kinds: ['MESSAGE'],
      });
      const queuedPrefix =
        queuedMessages.length > 0
          ? `${renderCoalescedMailboxMessages(queuedMessages)}\n\n---\n\n`
          : '';
      const taskRendered = renderInterAgentPlainText({
        kind: 'NEW_TASK',
        taskName: row.taskName,
        senderPath: params.callerPath,
        payload: body,
      });
      const effectiveMessage = `${queuedPrefix}${taskRendered}`;
      const newTaskMsgId = deterministicUuidV5(`followup:${row.id}:${submissionId}`);
      const batchId = deterministicUuidV5(`batch:child-turn:${submissionId}`);
      const batchMessageIds = [...queuedMessages.map(m => m.messageId), newTaskMsgId];
      const effectiveParentRequestId =
        params.parentRequestId !== undefined ? params.parentRequestId : row.parentRequestId;
      const mailboxInput = {
        messageId: newTaskMsgId,
        treeId: params.treeId,
        recipientAgentId: row.id,
        recipientPath: row.agentPath,
        senderAgentId: params.callerAgentId,
        senderPath: params.callerPath,
        kind: 'NEW_TASK' as const,
        body,
        triggerTurn: true,
        wakeParent: false,
        subagentTurnNumber: row.turnCount + 1,
        originRequestId: effectiveParentRequestId,
        provenanceJson: JSON.stringify({
          taskId: row.id,
          status: 'finished',
          kind: 'subagent',
          description: row.description,
          senderPath: params.callerPath,
          recipientPath: row.agentPath,
          messageKind: 'NEW_TASK',
          originRequestId: effectiveParentRequestId,
          subagentTurnNumber: row.turnCount + 1,
        }),
        submissionId,
      };

      const isAlreadyActive = row.status === 'running' || row.status === 'pending_init';
      if (isAlreadyActive) {
        // M2: If the busy child is actively blocked in `wait_agent`, enqueue `NEW_TASK` and wake `wait_agent`
        // so it drains immediately in-turn without creating a redundant second turn.
        if (mailboxWaiters.hasWaiters(params.treeId, row.id)) {
          liveLedger.enqueueMailboxMessage(mailboxInput);
          mailboxWaiters.notify(params.treeId, row.id);
          return { ok: true, agentPath: row.agentPath };
        }

        // Persist mailbox entry, queued submission, and immutable delivery batch BEFORE Pi admission (H2 + M2).
        liveLedger.enqueueMailboxMessage(mailboxInput);
        liveLedger.enqueueSubmission({
          agentId: row.id,
          submissionId,
          parentRequestId: effectiveParentRequestId,
          message: effectiveMessage,
          kind: 'follow_up',
          status: 'queued',
        });
        liveLedger.createMailboxBatch({
          batchId,
          treeId: params.treeId,
          recipientAgentId: row.id,
          deliveryKind: 'child_turn',
          submissionId,
          messageIds: batchMessageIds,
          renderedPayload: effectiveMessage,
        });

        await conversations().appendChildRequest(row.childConversationId, {
          requestId: submissionId,
          message: effectiveMessage,
        });

        // Attempt TriggerTurn steer at a safe active tool-round boundary (`live.tools` active).
        // If the child is already in final generation, `yield`, or `afterRun`, keep the follow-up
        // durably queued (unacknowledged) so turn 1 finishes finalization (including dry_run staging)
        // cleanly before `launchNextQueuedSubmissionUnlocked` admits turn 2 (M2 + H2).
        let steerOutcome: 'steered' | 'idle' = 'idle';
        try {
          steerOutcome = await handle.commit(async tx => {
            const existing = await tx.submissionByRequest(handle.id, submissionId);
            if (existing) return 'steered' as const;
            const live = await tx.doc(LiveDoc, handle.id);
            if (
              !live.run ||
              live.run.afterRun !== undefined ||
              live.run.yield !== undefined ||
              live.run.inputs.length === 0 ||
              !live.tools?.length
            ) {
              return 'idle' as const;
            }
            await handle.admit(tx, {
              type: 'input',
              content: effectiveMessage,
              requestId: submissionId,
              whenBusy: 'steer',
              whenIdle: 'reject',
              onAbort: 'keep',
            });
            return 'steered' as const;
          }, BACKGROUND_CONTEXT);
        } catch (error) {
          if (!isConversationIdleError(error)) throw error;
          steerOutcome = 'idle';
        }

        if (steerOutcome === 'steered') {
          liveLedger.markSubmissionPiSubmitted(row.id, submissionId);
          liveLedger.acknowledgeMailboxBatch(batchId);
        }

        if (!activeWatchers.has(`${row.id}:${row.turnCount}`)) scheduleReconcileRetry();
        return { ok: true, agentPath: row.agentPath };
      }

      // Idle target: perform capacity check AND durable slot reservation atomically under tree lock (H7 + H2).
      const reservation = await withOwnerLock(params.treeId, async () => {
        const checkLedger = getLedger();
        if (!checkLedger || isStopped()) {
          return {
            ok: false as const,
            error: isStopped() ? 'Subagent manager is stopped.' : 'Subagent ledger is not open.',
          };
        }
        const reserved = checkLedger.reserveIdleFollowupTurn({
          treeId: params.treeId,
          maxActiveSubagents: SUBAGENT_LIMITS.maxActiveSubagents,
          agentId: row.id,
          submissionId,
          parentRequestId: effectiveParentRequestId,
          effectiveMessage,
          mailboxInput,
          batchId,
          batchMessageIds,
        });
        if (!reserved.ok) {
          if (reserved.reason === 'capacity_reached') {
            return {
              ok: false as const,
              error:
                `Agent concurrency limit reached (${SUBAGENT_LIMITS.maxActiveSubagents} active subagents). ` +
                'Wait for a running agent to finish or interrupt one before starting another.',
            };
          }
          if (reserved.reason === 'interrupt_pending') {
            return {
              ok: false as const,
              error: 'Agent interruption is still draining; retry once cleanup completes.',
            };
          }
          if (reserved.reason === 'cleanup_pending') {
            return { ok: false as const, error: 'Agent cleanup is pending.' };
          }
          return {
            ok: false as const,
            error: `Agent \`${targetPath}\` state changed before follow-up reservation (${reserved.reason}).`,
          };
        }
        return { ok: true as const, row: reserved.row, subRecord: reserved.submission! };
      });
      if (!reservation.ok) return reservation;

      const exec = await executeRecordedSubmissionUnlocked(
        reservation.row,
        reservation.subRecord,
        handle,
      );
      if (exec.ok) {
        return { ok: true, agentPath: reservation.row.agentPath };
      }
      return exec;
    });
  }

  async function waitMailbox(params: {
    readonly treeId: string;
    readonly recipientAgentId: string;
    readonly conversationHandle: Conversation;
    readonly timeoutMs?: number | undefined;
    readonly abortSignal?: AbortSignal | undefined;
  }): Promise<WaitMailboxOutcome> {
    return waitForMailboxUpdates({
      getLedger,
      subscribeMailbox: mailboxWaiters.subscribe,
      drainMailbox: mailbox.drainMailboxToActiveConversation,
      conversationHandle: params.conversationHandle,
      treeId: params.treeId,
      recipientAgentId: params.recipientAgentId,
      stopSignal: stopSignal(),
      minWaitTimeoutMs,
      timeoutMs: params.timeoutMs,
      abortSignal: params.abortSignal,
    });
  }

  async function interruptAgent(params: {
    readonly treeId: string;
    readonly ownerConversationId: string;
    readonly callerPath: string;
    readonly target: string;
  }): Promise<{ ok: true; previousStatus: AgentStatus } | { ok: false; error: string }> {
    const ledger = getLedger();
    if (!ledger || isStopped()) {
      return {
        ok: false,
        error: isStopped() ? 'Subagent manager is stopped.' : 'Subagent ledger is not open.',
      };
    }
    const resolvedTarget = resolveAgentTargetPath(params.callerPath, params.target);
    if (!resolvedTarget.ok) return { ok: false, error: resolvedTarget.error };
    const targetPath = resolvedTarget.value;
    if (targetPath === ROOT_AGENT_PATH) {
      return { ok: false, error: 'Cannot interrupt `/root`.' };
    }
    if (targetPath === params.callerPath) {
      return { ok: false, error: 'Cannot interrupt yourself.' };
    }

    const row = ledger.getByPath(params.treeId, targetPath);
    if (!row || row.status === 'shutdown') {
      return { ok: false, error: `Agent \`${targetPath}\` not found.` };
    }

    return withAgentLock(row.id, () =>
      interruptSubagentUnlocked(
        {
          ctx,
          getLedger,
          isStopped,
          stopSignal,
          interruptDrainTimeoutMs,
          activeSubmissions,
          activeWatchers,
          interruptedTurns,
          pendingFinalizations,
          resetToCheckpoint,
          abortPiSubmissionsForRecords,
          scheduleReconcileRetry,
          watchSubmission,
        },
        params.ownerConversationId,
        row.id,
      ),
    );
  }

  function listAgents(params: {
    readonly treeId: string;
    readonly callerPath: string;
    readonly pathPrefix?: string | undefined;
  }):
    | {
        ok: true;
        agents: Array<{
          agent_name: string;
          agent_path: string;
          agent_status: AgentStatus;
          workspace_mode: AgentWorkspaceMode;
          staged_branch?: string;
        }>;
      }
    | { ok: false; error: string } {
    const ledger = getLedger();
    if (!ledger) return { ok: false, error: 'Subagent ledger is not open.' };
    const resolvedPrefix = resolveListPathPrefix(params.callerPath, params.pathPrefix);
    if (!resolvedPrefix.ok) return { ok: false, error: resolvedPrefix.error };

    const rows = ledger.listByTree(params.treeId, { pathPrefix: resolvedPrefix.value });
    const agents = rows.map(row => {
      const visibleStatus = toVisibleAgentStatus(ledger, row);
      const stagedBranch =
        visibleStatus.status === 'completed' ? visibleStatus.stagedBranch : undefined;
      return {
        agent_name: row.taskName,
        agent_path: row.agentPath,
        agent_status: visibleStatus,
        workspace_mode: row.workspaceMode,
        ...(stagedBranch ? { staged_branch: stagedBranch } : {}),
      };
    });
    return { ok: true, agents };
  }

  return {
    sendMessage,
    followupTask,
    waitMailbox,
    interruptAgent,
    listAgents,
  };
}
