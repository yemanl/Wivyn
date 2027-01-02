import { lstat } from 'node:fs/promises';
import { withAbortSignal } from '@earendil-works/chord/context';
import {
  LiveDoc,
  type Conversation,
  type SettledSubmissionRecord,
  type Submission,
} from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT, type ModuleContext, ModuleError } from '../../runtime/module.js';
import { abortConversationWhilePaused } from '../../runtime/paused-abort.js';
import { confirmWithdrawals } from './background-control.js';
import { abortAndDrainActiveTurnUnlocked } from './background-execution.js';
import { buildFinalAnswerPayload, renderInterAgentPlainText } from './helpers.js';
import {
  deterministicUuidV5,
  type SubagentRecord,
  type SubagentSubmissionRecord,
  type TasksLedger,
} from './ledger.js';
import { ROOT_AGENT_PATH } from './paths.js';
import { cleanupOrphanWorktrees, type WorktreeRuntimeOptions } from './worktree.js';

export type SubagentRecoveryDeps = {
  ctx: ModuleContext;
  getLedger: () => TasksLedger | undefined;
  isStopped: () => boolean;
  stopSignal: () => AbortSignal;
  modelsReady: () => boolean;
  interruptDrainTimeoutMs: number;
  activeSubmissions: Map<string, Submission>;
  activeWatchers: Set<string>;
  withAgentLock: <T>(agentId: string, fn: () => Promise<T>) => Promise<T>;
  notifyMailbox: (treeId: string, recipientAgentId: string) => void;
  flushAllPendingParentWakes: () => Promise<void>;
  finalizeFromSubmissionUnlocked: (
    agentId: string,
    turnNumber: number,
    childConversationId: string,
    childRequestId: string,
    outcome: SettledSubmissionRecord,
  ) => Promise<'resolved' | 'skipped' | 'indeterminate'>;
  launchNextQueuedSubmissionUnlocked: (agentId: string) => Promise<boolean>;
  abortPiSubmissionsForRecords: (
    childConversationId: string | null,
    records: readonly SubagentSubmissionRecord[],
  ) => Promise<void>;
  watchSubmission: (
    agentId: string,
    turnNumber: number,
    childConversationId: string,
    childRequestId: string,
    submission: Submission,
  ) => void;
  cleanupWorktreeForAgentUnlocked: (
    row: SubagentRecord,
    options?: { readonly allowPromoted?: boolean | undefined },
  ) => Promise<string | undefined>;
  worktreeOptions?: WorktreeRuntimeOptions | undefined;
};

export function createSubagentRecovery(deps: SubagentRecoveryDeps) {
  const {
    ctx,
    getLedger,
    isStopped,
    stopSignal,
    modelsReady,
    interruptDrainTimeoutMs,
    activeSubmissions,
    activeWatchers,
    withAgentLock,
    notifyMailbox,
    flushAllPendingParentWakes,
    finalizeFromSubmissionUnlocked,
    launchNextQueuedSubmissionUnlocked,
    abortPiSubmissionsForRecords,
    watchSubmission,
    cleanupWorktreeForAgentUnlocked,
    worktreeOptions,
  } = deps;
  const conversations = () => ctx.use('conversations');

  async function lookupSubmission(conversationId: string, requestId: string) {
    try {
      return await conversations().submission(conversationId, requestId);
    } catch (error) {
      if (error instanceof ModuleError && error.code === 'unknown_conversation') return undefined;
      throw error;
    }
  }

  async function resolveChildIdentity(row: SubagentRecord): Promise<{
    childNativeId: Conversation['id'] | null;
    childConversationId: string | null;
  }> {
    let childNativeId = row.childNativeId as Conversation['id'] | null;
    let childConversationId = row.childConversationId;
    if (childNativeId === null || !childConversationId) {
      const discovered = await conversations().findBackgroundChild(row.id);
      if (discovered) {
        getLedger()?.setChild(row.id, discovered.conversationId, discovered.nativeId);
        childNativeId = discovered.nativeId;
        childConversationId = discovered.conversationId;
      }
    }
    return { childNativeId, childConversationId };
  }

  async function abortChildConversation(
    childNativeId: Conversation['id'],
    preResume: boolean,
  ): Promise<void> {
    const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT);
    if (!handle) return;
    if (preResume || (await ctx.harness().inspect(BACKGROUND_CONTEXT)).scheduling === 'paused') {
      await abortConversationWhilePaused(ctx.harness(), childNativeId);
      if (!preResume) throw new Error('Child cleanup awaits scheduler resume.');
    } else {
      const signal = AbortSignal.any([stopSignal(), AbortSignal.timeout(interruptDrainTimeoutMs)]);
      const abortCtx = withAbortSignal(signal, BACKGROUND_CONTEXT);
      await handle.abort(abortCtx);
      const live = await ctx.harness().snapshot(LiveDoc, childNativeId, BACKGROUND_CONTEXT);
      if (live?.run) throw new Error('Shutdown child is still active.');
    }
  }

  async function cleanupShutdownAgentUnlocked(
    row: SubagentRecord,
    options?: { preResume?: boolean },
  ): Promise<void> {
    if (!getLedger() || isStopped() || stopSignal().aborted) return;

    const { childNativeId, childConversationId } = await resolveChildIdentity(row);
    if (isStopped() || stopSignal().aborted) return;

    if (childNativeId !== null) {
      await abortChildConversation(childNativeId, Boolean(options?.preResume));
    }

    if (options?.preResume || isStopped() || stopSignal().aborted) return;

    if (childConversationId && ctx.has('processes')) {
      await ctx.use('processes').killForChild(childConversationId);
    }

    if (isStopped() || stopSignal().aborted) return;
    const latestForWorktree = getLedger()?.get(row.id) ?? row;
    await cleanupWorktreeForAgentUnlocked(latestForWorktree, { allowPromoted: true }).catch(
      () => {},
    );

    if (isStopped() || stopSignal().aborted) return;
    getLedger()?.clearCleanupPending(row.id);
  }

  /** Paused Pi can commit cancellation, but only the scheduler can settle the run. */
  async function completePendingInterruptUnlocked(
    row: SubagentRecord,
    options?: { preResume?: boolean },
  ): Promise<void> {
    if (!getLedger() || isStopped() || stopSignal().aborted) return;
    const { childNativeId, childConversationId } = await resolveChildIdentity(row);
    if (isStopped() || stopSignal().aborted) return;

    const abortedQueued = getLedger()?.cancellationRecords(row.id) ?? [];
    await abortPiSubmissionsForRecords(childConversationId, abortedQueued);
    if (options?.preResume) {
      if (childNativeId !== null) await abortConversationWhilePaused(ctx.harness(), childNativeId);
      return;
    }

    if (childNativeId !== null) {
      const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT);
      if (handle && childConversationId) {
        await abortAndDrainActiveTurnUnlocked(
          {
            conversations: conversations(),
            hasActiveRun: id =>
              ctx
                .harness()
                .snapshot(LiveDoc, id, BACKGROUND_CONTEXT)
                .then(live => Boolean(live?.run)),
            activeSubmissions,
            activeWatchers,
            isStopped,
            stopSignal,
            interruptDrainTimeoutMs,
            watchSubmission,
          },
          { ...row, childConversationId },
          handle,
        );
      } else if (handle) {
        await handle.abort(BACKGROUND_CONTEXT);
      }
    }
    if (isStopped() || stopSignal().aborted) return;
    if (childConversationId && ctx.has('processes')) {
      await ctx.use('processes').killForChild(childConversationId);
    }
    if (isStopped() || stopSignal().aborted) return;
    if (childNativeId !== null) {
      const live = await ctx.harness().snapshot(LiveDoc, childNativeId, BACKGROUND_CONTEXT);
      if (live?.run) throw new Error('Child conversation run is still active after abort.');
    }
    const placedSubmissionIds = await confirmWithdrawals(
      ctx,
      childConversationId,
      getLedger()?.unsettledSubmissions(row.id) ?? [],
    );
    if (isStopped()) return;
    getLedger()?.markInterrupted(row.id, { placedSubmissionIds });
    const interruptedRow = getLedger()?.get(row.id);
    if (interruptedRow) {
      await cleanupWorktreeForAgentUnlocked(interruptedRow).catch(() => {});
    }
  }

  /** Reconciles any persisted `pending` mailbox batches against Pi Durable submissions (H2). */
  async function reconcilePendingMailboxBatches(): Promise<{ readonly unresolved: boolean }> {
    const ledger = getLedger();
    if (!ledger || isStopped()) return { unresolved: false };
    let unresolved = false;
    const pendingBatches = ledger.listPendingMailboxBatches();
    for (const batch of pendingBatches) {
      if (isStopped()) return { unresolved };
      if (batch.deliveryKind === 'parent_wake') {
        try {
          const existing = await lookupSubmission(batch.treeId, batch.submissionId);
          if (existing) {
            ledger.acknowledgeMailboxBatch(batch.batchId, { markReported: true });
          }
        } catch {
          unresolved = true;
        }
        continue;
      }
      if (batch.deliveryKind === 'passive_write') {
        let targetConvId: string | null = batch.recipientAgentId === batch.treeId ? batch.treeId : null;
        if (!targetConvId) {
          targetConvId = ledger.get(batch.recipientAgentId)?.childConversationId ?? null;
        }
        if (!targetConvId) {
          ledger.deletePendingMailboxBatch(batch.batchId);
          continue;
        }
        try {
          const existing = await lookupSubmission(targetConvId, batch.submissionId);
          if (existing) {
            ledger.acknowledgeMailboxBatch(batch.batchId, {
              markReported: batch.recipientAgentId === batch.treeId,
            });
          } // Only a recipient holding the delivery lock may release an unsubmitted claim.
        } catch {
          unresolved = true;
        }
        continue;
      }
      if (batch.deliveryKind === 'child_turn') {
        const agent = ledger.get(batch.recipientAgentId);
        if (!agent?.childConversationId || agent.interruptPending) continue;
        try {
          const existing = await lookupSubmission(agent.childConversationId, batch.submissionId);
          if (existing) {
            const state = await existing.status(BACKGROUND_CONTEXT);
            ledger.acknowledgeMailboxBatch(batch.batchId, { joinedWrite: state.type === 'write' && state.status === 'done' });
          }
        } catch {
          unresolved = true;
        }
      }
    }
    return { unresolved };
  }

  function enqueueFailureMailbox(
    ledger: TasksLedger,
    latest: SubagentRecord,
    submissionId: string,
    errorText: string,
    allowFromInterrupted = false,
  ): boolean {
    const originRequestIds = ledger.turnOrigins(latest.id, latest.turnCount);
    const originRequestId = originRequestIds.at(-1) ?? latest.parentRequestId;
    const mailboxMessageId = deterministicUuidV5(`final-err:${latest.id}:${latest.turnCount}`);
    const mailboxBody = buildFinalAnswerPayload({ status: 'errored', error: errorText });
    const provenanceJson = JSON.stringify({
      taskId: latest.id,
      status: 'failed',
      kind: 'subagent',
      description: latest.description,
      senderPath: latest.agentPath,
      recipientPath: latest.parentAgentPath,
      messageKind: 'FINAL_ANSWER',
      originRequestId,
      originRequestIds,
      subagentTurnNumber: latest.turnCount,
    });
    return ledger.failTurnAndEnqueueMailbox({
      agentId: latest.id,
      submissionId,
      error: errorText,
      mailboxMessageId,
      mailboxBody,
      provenanceJson,
      originRequestId,
      allowFromInterrupted,
    });
  }

  async function prepareRecovery(): Promise<void> {
    const ledger = getLedger();
    if (!ledger || isStopped()) return;

    let firstCleanupError: unknown;

    for (const row of ledger.listCleanupPending()) {
      if (isStopped()) return;
      try {
        await withAgentLock(row.id, async () => {
          const current = getLedger()?.get(row.id);
          if (!current || !current.cleanupPending || isStopped()) return;
          await cleanupShutdownAgentUnlocked(current, { preResume: true });
        });
      } catch (error) {
        firstCleanupError ??= error;
        if (!isStopped()) {
          console.error(
            'subagent pre-resume cleanup failed',
            row.id,
            error instanceof Error ? error.name : 'Error',
          );
        }
      }
    }

    for (const row of ledger.listInterruptPending()) {
      if (isStopped()) return;
      try {
        await withAgentLock(row.id, async () => {
          const current = getLedger()?.get(row.id);
          if (!current || !current.interruptPending || isStopped()) return;
          await completePendingInterruptUnlocked(current, { preResume: true });
        });
      } catch (error) {
        firstCleanupError ??= error;
        if (!isStopped()) {
          console.error(
            'subagent pre-resume interrupt cleanup failed',
            row.id,
            error instanceof Error ? error.name : 'Error',
          );
        }
      }
    }

    if (firstCleanupError !== undefined) throw firstCleanupError;
  }

  async function reconcilePendingAgentUnlocked(
    rowId: string,
    _options: { readonly conversationsRecovered: boolean },
  ): Promise<{ readonly unresolved: boolean }> {
    const currentLedger = getLedger();
    if (!currentLedger || isStopped()) return { unresolved: false };
    let current = currentLedger.get(rowId);
    if (!current || current.status === 'shutdown' || current.retired) return { unresolved: false };

    if (current.interruptPending) return { unresolved: true };
    if (current.childNativeId === null || !current.childConversationId) {
      const discovered = await conversations().findBackgroundChild(current.id);
      if (isStopped()) return { unresolved: false };
      const postDiscoverLedger = getLedger();
      if (!postDiscoverLedger) return { unresolved: false };
      if (discovered) {
        postDiscoverLedger.setChild(current.id, discovered.conversationId, discovered.nativeId);
        current = postDiscoverLedger.get(current.id)!;
      } else {
        if (!current.initialized) {
          postDiscoverLedger.failInit(current.id, 'interrupted_before_start');
          return { unresolved: false };
        }
        postDiscoverLedger.abortQueuedSubmissions(current.id, {
          excludeSubmissionId: current.childRequestId,
          reason: 'interrupted_before_start',
        });
        if (
          enqueueFailureMailbox(
            postDiscoverLedger,
            current,
            current.childRequestId,
            'interrupted_before_start',
            true,
          )
        ) {
          notifyMailbox(current.treeId, current.treeId);
          await flushAllPendingParentWakes();
        }
        return { unresolved: false };
      }
    }

    const childConversationId = current.childConversationId!;
    const childNativeId = current.childNativeId as Conversation['id'];

    const submitting = currentLedger.getPendingSubmittingSubmission(rowId);
    if (submitting && submitting.kind !== 'initial') {
      if (!modelsReady()) return { unresolved: false };
      const ok = await launchNextQueuedSubmissionUnlocked(rowId);
      if (isStopped()) return { unresolved: false };
      const stillSubmitting = !ok && Boolean(getLedger()?.getPendingSubmittingSubmission(rowId));
      return { unresolved: stillSubmitting };
    }
    if (
      currentLedger.getSubmission(rowId, current.childRequestId)?.status === 'completed' &&
      currentLedger.listPendingQueuedSubmissions(rowId).length
    ) {
      if (modelsReady()) {
        const ok = await launchNextQueuedSubmissionUnlocked(rowId);
        if (isStopped()) return { unresolved: false };
        const stillSubmitting = !ok && Boolean(getLedger()?.getPendingSubmittingSubmission(rowId));
        return { unresolved: stillSubmitting };
      }
      return { unresolved: false };
    }

    if (current.status === 'pending_init' || current.status === 'running') {
      let submission: Submission | undefined;
      let conversationMissing = false;
      try {
        submission = await conversations().submission(childConversationId, current.childRequestId);
      } catch (error) {
        if (error instanceof ModuleError && error.code === 'unknown_conversation') {
          conversationMissing = true;
        } else {
          throw error;
        }
      }
      if (isStopped()) return { unresolved: false };

      if (!submission && !conversationMissing && current.status === 'pending_init') {
        if (!modelsReady()) return { unresolved: false };
        const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT);
        if (isStopped()) return { unresolved: false };
        if (handle) {
          // M6: Replay the exact persisted initial delegation envelope (including inherited-context
          // warning and NEW_TASK wrapper) and reconcile the initial mailbox batch atomically.
          const initBatch = currentLedger.getMailboxBatchBySubmission(current.childRequestId);
          const initSub = currentLedger.getSubmission(current.id, current.childRequestId);
          const replayContent =
            initBatch?.renderedPayload ??
            (initSub && initSub.message !== current.prompt
              ? initSub.message
              : renderInterAgentPlainText({
                  kind: 'NEW_TASK',
                  taskName: current.taskName,
                  senderPath: current.parentAgentPath || ROOT_AGENT_PATH,
                  payload: current.prompt,
                }));
          submission = await handle.submit(
            { type: 'input', content: replayContent, requestId: current.childRequestId },
            BACKGROUND_CONTEXT,
          );
          if (initBatch) {
            currentLedger.acknowledgeMailboxBatch(initBatch.batchId);
          } else {
            const initMsgId = deterministicUuidV5(`new-task:${current.id}:1`);
            currentLedger.markMailboxDelivered([initMsgId], current.childRequestId);
          }
        }
      } else if (submission) {
        const initBatch = currentLedger.getMailboxBatchBySubmission(current.childRequestId);
        if (initBatch && initBatch.status === 'pending') {
          currentLedger.acknowledgeMailboxBatch(initBatch.batchId);
        } else {
          const initMsgId = deterministicUuidV5(`new-task:${current.id}:1`);
          currentLedger.markMailboxDelivered([initMsgId], current.childRequestId);
        }
      }

      if (!submission) {
        const missingLedger = getLedger();
        if (!missingLedger || isStopped()) return { unresolved: false };
        await abortPiSubmissionsForRecords(childConversationId, missingLedger.cancellationRecords(current.id));
        missingLedger.abortQueuedSubmissions(current.id, {
          excludeSubmissionId: current.childRequestId,
          reason: 'missing_child_submission',
        });
        if (
          enqueueFailureMailbox(
            missingLedger,
            current,
            current.childRequestId,
            'missing_child_submission',
          )
        ) {
          notifyMailbox(current.treeId, current.treeId);
          await flushAllPendingParentWakes();
        }
        return { unresolved: false };
      }

      const record = await submission.status(BACKGROUND_CONTEXT);
      if (isStopped()) return { unresolved: false };
      if (record.status === 'done' || record.status === 'unanswered') {
        const finalRes = await finalizeFromSubmissionUnlocked(
          current.id,
          current.turnCount,
          childConversationId,
          current.childRequestId,
          record,
        );
        return { unresolved: finalRes === 'indeterminate' };
      }

      if (!modelsReady()) return { unresolved: false };

      const liveLedger = getLedger();
      if (!liveLedger || isStopped()) return { unresolved: false };
      liveLedger.markRunning(current.id, { childConversationId, childNativeId });
      watchSubmission(
        current.id,
        current.turnCount,
        childConversationId,
        current.childRequestId,
        submission,
      );
      return { unresolved: false };
    }

    const queued = currentLedger.listPendingQueuedSubmissions(current.id);
    if (queued.length > 0) {
      if (current.status === 'completed') {
        if (!modelsReady()) return { unresolved: false };
        const ok = await launchNextQueuedSubmissionUnlocked(current.id);
        if (isStopped()) return { unresolved: false };
        const stillSubmitting = !ok && Boolean(getLedger()?.getPendingSubmittingSubmission(current.id));
        return { unresolved: stillSubmitting };
      } else {
        await abortPiSubmissionsForRecords(childConversationId, currentLedger.cancellationRecords(current.id));
        currentLedger.abortQueuedSubmissions(current.id, {
          reason: `preceding_turn_${current.status}`,
        });
      }
    }
    return { unresolved: false };
  }

  async function reconcileAll(): Promise<{ readonly unresolved: boolean }> {
    const ledger = getLedger();
    if (!ledger || isStopped()) return { unresolved: false };

    if ((await ctx.harness().inspect(BACKGROUND_CONTEXT)).scheduling === 'paused') {
      return { unresolved: false }; // onRecovered restarts reconciliation after resume.
    }
    let unresolved = false;

    for (const row of ledger.listCleanupPending()) {
      if (isStopped()) return { unresolved: false };
      try {
        await withAgentLock(row.id, async () => {
          const current = getLedger()?.get(row.id);
          if (!current || !current.cleanupPending || isStopped()) return;
          await cleanupShutdownAgentUnlocked(current);
        });
      } catch (error) {
        unresolved = true;
        if (!isStopped()) {
          console.error(
            'subagent cleanup reconciliation failed',
            row.id,
            error instanceof Error ? error.name : 'Error',
          );
        }
      }
    }

    if (isStopped()) return { unresolved: false };

    for (const row of ledger.listInterruptPending()) {
      if (isStopped()) return { unresolved: false };
      try {
        await withAgentLock(row.id, async () => {
          const current = getLedger()?.get(row.id);
          if (!current || !current.interruptPending || isStopped()) return;
          await completePendingInterruptUnlocked(current);
        });
      } catch (error) {
        unresolved = true;
        if (!isStopped()) {
          console.error(
            'subagent interrupt retry failed',
            row.id,
            error instanceof Error ? error.name : 'Error',
          );
        }
      }
    }

    const batchReconcile = await reconcilePendingMailboxBatches();
    if (batchReconcile.unresolved) unresolved = true;
    if (isStopped()) return { unresolved: false };

    let conversationsRecovered = false;
    if (modelsReady()) {
      const recovered = await conversations().ensureRecovered();
      if (isStopped()) return { unresolved: false };
      if (!recovered) return { unresolved: true };
      conversationsRecovered = true;
    }

    for (const row of ledger.listAgentsWithPendingWork()) {
      if (isStopped()) return { unresolved: false };
      try {
        const res = await withAgentLock(row.id, () =>
          reconcilePendingAgentUnlocked(row.id, { conversationsRecovered }),
        );
        if (res.unresolved) unresolved = true;
      } catch (error) {
        unresolved = true;
        if (!isStopped()) {
          console.error(
            'subagent unsettled reconciliation failed',
            row.id,
            error instanceof Error ? error.name : 'Error',
          );
        }
      }
    }

    if (isStopped()) return { unresolved: false };

    await reconcileWorktrees();

    if (isStopped()) return { unresolved: false };
    if (!modelsReady()) return { unresolved };

    await flushAllPendingParentWakes();
    return { unresolved };
  }

  async function reconcileWorktrees(): Promise<void> {
    const ledger = getLedger();
    if (!ledger || isStopped()) return;

    for (const row of ledger.listWorktreeAgents()) {
      if (isStopped()) return;
      if (row.status === 'pending_init' || row.status === 'running' || row.interruptPending) {
        continue;
      }
      await withAgentLock(row.id, async () => {
        const current = getLedger()?.get(row.id);
        if (!current || current.isolation !== 'worktree' || !current.worktreePath || isStopped()) {
          return;
        }
        if (current.status === 'pending_init' || current.status === 'running' || current.interruptPending) {
          return;
        }
        if (current.status === 'shutdown' || current.retired) {
          if (current.worktreeStatus !== 'cleaned') {
            await cleanupWorktreeForAgentUnlocked(current, { allowPromoted: true }).catch(() => {});
          }
          return;
        }
        if (current.worktreeStatus === 'active' && !current.promoted) {
          await cleanupWorktreeForAgentUnlocked(current).catch(() => {});
          return;
        }
        if (current.worktreeStatus === 'retained') {
          const exists = await lstat(current.worktreePath).catch(() => null);
          if (!exists) {
            await cleanupWorktreeForAgentUnlocked(current, { allowPromoted: true }).catch(() => {});
          }
        }
      });
    }

    if (isStopped()) return;
    await cleanupOrphanWorktrees({
      moduleDirectory: ctx.directory,
      knownAgentIds: ledger.listAllAgentIds(),
      options: worktreeOptions,
    }).catch(() => {});
  }

  return {
    cleanupShutdownAgentUnlocked,
    prepareRecovery,
    reconcileAll,
  };
}
