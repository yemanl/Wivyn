import { withAbortSignal } from '@earendil-works/chord/context';
import {
  LiveDoc,
  type Conversation,
  type SettledSubmissionRecord,
  type Submission,
} from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT, type ModuleContext, ModuleError } from '../../runtime/module.js';
import { abortConversationWhilePaused } from '../../runtime/paused-abort.js';
import { abortAndDrainActiveTurnUnlocked } from './background-execution.js';
import { buildFinalAnswerPayload, renderInterAgentPlainText } from './helpers.js';
import {
  deterministicUuidV5,
  type SubagentRecord,
  type SubagentSubmissionRecord,
  type TasksLedger,
} from './ledger.js';
import { ROOT_AGENT_PATH } from './paths.js';
import type { WorkspaceLease } from './workspace.js';

export type SubagentRecoveryDeps = {
  ctx: ModuleContext;
  getLedger: () => TasksLedger | undefined;
  isStopped: () => boolean;
  stopSignal: () => AbortSignal;
  modelsReady: () => boolean;
  interruptDrainTimeoutMs: number;
  activeSubmissions: Map<string, Submission>;
  activeWatchers: Set<string>;
  activeLeases: ReadonlyMap<string, WorkspaceLease>;
  withAgentLock: <T>(agentId: string, fn: () => Promise<T>) => Promise<T>;
  releaseLeaseFor: (
    agentId: string,
    childNativeId: Conversation['id'] | null,
    row?: SubagentRecord,
  ) => Promise<void>;
  resetToCheckpoint: (row: SubagentRecord) => Promise<void>;
  notifyMailbox: (treeId: string, recipientAgentId: string) => void;
  flushAllPendingParentWakes: () => Promise<void>;
  finalizeFromSubmissionUnlocked: (
    agentId: string,
    turnNumber: number,
    childConversationId: string,
    childRequestId: string,
    outcome: SettledSubmissionRecord,
  ) => Promise<'resolved' | 'skipped' | 'indeterminate'>;
  failTurnWithCleanupUnlocked: (params: {
    agentId: string;
    current: SubagentRecord;
    turnNumber: number;
    childConversationId: string;
    childRequestId: string;
    errorText: string;
    discardLease?: boolean;
  }) => Promise<void>;
  retryPendingFinalizationUnlocked: (
    agentId: string,
  ) => Promise<'none' | 'handled' | 'skipped' | 'indeterminate'>;
  executeRecordedSubmissionUnlocked: (
    row: SubagentRecord,
    sub: SubagentSubmissionRecord,
    handle: Conversation,
  ) => Promise<{ ok: true; submissionId: string } | { ok: false; error: string }>;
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
    activeLeases,
    withAgentLock,
    releaseLeaseFor,
    resetToCheckpoint,
    notifyMailbox,
    flushAllPendingParentWakes,
    finalizeFromSubmissionUnlocked,
    failTurnWithCleanupUnlocked,
    retryPendingFinalizationUnlocked,
    executeRecordedSubmissionUnlocked,
    launchNextQueuedSubmissionUnlocked,
    abortPiSubmissionsForRecords,
    watchSubmission,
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

  function normalizeStaleRedirectPointer(
    ledger: TasksLedger,
    row: SubagentRecord,
  ): SubagentRecord {
    if (!row.redirectSubmissionId) return row;
    const redirectRecord = ledger.getSubmission(row.id, row.redirectSubmissionId);
    if (
      !redirectRecord ||
      redirectRecord.status === 'completed' ||
      redirectRecord.status === 'failed' ||
      redirectRecord.status === 'aborted'
    ) {
      ledger.clearRedirectSubmission(row.id, row.redirectSubmissionId);
      return ledger.get(row.id) ?? row;
    }
    return row;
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
    } else {
      const abortCtx = withAbortSignal(stopSignal(), BACKGROUND_CONTEXT);
      await handle.abort(abortCtx);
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

    if (isStopped() || stopSignal().aborted) return;

    if (childConversationId && ctx.has('processes')) {
      await ctx.use('processes').killForChild(childConversationId);
    }

    await releaseLeaseFor(row.id, childNativeId, row);

    if (isStopped() || stopSignal().aborted) return;
    getLedger()?.clearCleanupPending(row.id);
  }

  /** Completes a durable `interrupt_pending` obligation (H4) either pre-resume or during live retry. */
  async function completePendingInterruptUnlocked(
    row: SubagentRecord,
    options?: { preResume?: boolean },
  ): Promise<void> {
    if (!getLedger() || isStopped() || stopSignal().aborted) return;
    const { childNativeId, childConversationId } = await resolveChildIdentity(row);
    if (isStopped() || stopSignal().aborted) return;

    const abortedQueued = getLedger()?.abortQueuedSubmissions(row.id, { reason: 'agent_interrupted' }) ?? [];
    await abortPiSubmissionsForRecords(childConversationId, abortedQueued);

    if (childNativeId !== null) {
      if (options?.preResume || (await ctx.harness().inspect(BACKGROUND_CONTEXT)).scheduling === 'paused') {
        await abortChildConversation(childNativeId, true);
      } else {
        const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT);
        if (handle) {
          if (childConversationId) {
            await abortAndDrainActiveTurnUnlocked(
              {
                ctx,
                conversations: conversations(),
                activeSubmissions,
                activeWatchers,
                isStopped,
                stopSignal,
                interruptDrainTimeoutMs,
                watchSubmission,
              },
              row,
              handle,
            );
          } else {
            await handle.abort(BACKGROUND_CONTEXT);
          }
          const live = await ctx.harness().snapshot(LiveDoc, handle.id, BACKGROUND_CONTEXT);
          if (live?.run) throw new Error('Child conversation run is still active after abort.');
        }
      }
    }
    if (isStopped() || stopSignal().aborted) return;
    if (childConversationId && ctx.has('processes')) {
      await ctx.use('processes').killForChild(childConversationId);
    }
    if (isStopped() || stopSignal().aborted) return;
    await resetToCheckpoint(row);
    if (isStopped() || stopSignal().aborted) return;
    getLedger()?.markInterrupted(row.id);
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
          } else {
            ledger.deletePendingMailboxBatch(batch.batchId);
          }
        } catch {
          unresolved = true;
        }
        continue;
      }
      if (batch.deliveryKind === 'child_turn') {
        const agent = ledger.get(batch.recipientAgentId);
        if (!agent?.childConversationId) continue;
        try {
          const existing = await lookupSubmission(agent.childConversationId, batch.submissionId);
          if (existing) {
            ledger.markSubmissionPiSubmitted(agent.id, batch.submissionId);
            ledger.acknowledgeMailboxBatch(batch.batchId);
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
      originRequestId: latest.parentRequestId,
      subagentTurnNumber: latest.turnCount,
    });
    return ledger.failTurnAndEnqueueMailbox({
      agentId: latest.id,
      submissionId,
      error: errorText,
      mailboxMessageId,
      mailboxBody,
      provenanceJson,
      originRequestId: latest.parentRequestId,
      allowFromInterrupted,
    });
  }

  /**
   * Aborts and cleans up an unrecoverable `dry_run` agent whose LayerFS workspace lease
   * was lost across restart WHILE Pi scheduling is still paused.
   */
  async function abortLostWorkspaceAgentUnlocked(
    row: SubagentRecord,
    options: { preResume: boolean },
  ): Promise<void> {
    if (!getLedger() || isStopped() || stopSignal().aborted) return;

    const { childNativeId, childConversationId } = await resolveChildIdentity(row);
    if (isStopped() || stopSignal().aborted) return;

    if (childNativeId !== null) {
      await abortChildConversation(childNativeId, options.preResume);
    }

    if (isStopped() || stopSignal().aborted) return;

    if (childConversationId && ctx.has('processes')) {
      await ctx.use('processes').killForChild(childConversationId);
    }

    await releaseLeaseFor(row.id, childNativeId, row);

    if (isStopped() || stopSignal().aborted) return;
    const ledger = getLedger();
    if (!ledger) return;

    const latest = normalizeStaleRedirectPointer(ledger, ledger.get(row.id) ?? row);
    const errorText =
      'Subagent interrupted. Its original LayerFS dry_run workspace could not be recovered.';
    if (!latest.initialized && !childConversationId) {
      ledger.failInit(latest.id, errorText);
      return;
    }
    const previous = ledger.getSubmission(latest.id, latest.childRequestId);
    const inFlight = previous?.status === 'active' || previous?.status === 'submitting';
    const next =
      ledger.getPendingSubmittingSubmission(latest.id) ??
      ledger.listPendingQueuedSubmissions(latest.id)[0];
    const targetSubId =
      latest.redirectSubmissionId ??
      (inFlight ? latest.childRequestId : (next?.submissionId ?? latest.childRequestId));
    if (targetSubId !== latest.childRequestId) {
      ledger.markInterrupted(latest.id);
      ledger.promoteSubmission(latest.id, targetSubId);
    }
    ledger.abortQueuedSubmissions(latest.id, {
      excludeSubmissionId: targetSubId,
      reason: 'workspace_lost_across_restart',
    });
    if (enqueueFailureMailbox(ledger, latest, targetSubId, errorText, true)) {
      notifyMailbox(latest.treeId, latest.treeId);
    }
  }

  async function prepareRecovery(): Promise<void> {
    const ledger = getLedger();
    if (!ledger || isStopped()) return;

    ledger.recoverInFlightStagedBranches();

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

    const pending = ledger.listAgentsWithPendingWork();
    const pendingIds = new Set(pending.map(row => row.id));
    for (const row of pending) {
      if (isStopped()) return;
      await withAgentLock(row.id, async () => {
        let current = ledger.get(row.id);
        if (!current || current.cleanupPending || current.status === 'shutdown') return;
        current = normalizeStaleRedirectPointer(ledger, current);
        if (current.status === 'shutdown') return;
        const stillHasPendingWork =
          current.status === 'pending_init' ||
          current.status === 'running' ||
          current.redirectSubmissionId !== null ||
          Boolean(ledger.getPendingSubmittingSubmission(row.id)) ||
          ledger.listPendingQueuedSubmissions(row.id).length > 0;
        if (!stillHasPendingWork) {
          pendingIds.delete(row.id);
          return;
        }
        if (
          current.workspaceMode === 'dry_run' &&
          current.workspaceProjectCwd &&
          !activeLeases.has(row.id)
        ) {
          await abortLostWorkspaceAgentUnlocked(current, { preResume: true });
          return;
        }
        if (
          current.redirectSubmissionId &&
          current.childConversationId &&
          current.childNativeId !== null
        ) {
          const replacement = await lookupSubmission(
            current.childConversationId,
            current.redirectSubmissionId,
          );
          if (isStopped()) return;
          if (!replacement) {
            if (
              (current.status === 'running' || current.status === 'pending_init') &&
              current.childRequestId !== current.redirectSubmissionId
            ) {
              const original = await lookupSubmission(
                current.childConversationId,
                current.childRequestId,
              );
              if (isStopped()) return;
              const state = await original?.status(BACKGROUND_CONTEXT);
              if (isStopped()) return;
              if (state?.status === 'done') {
                ledger.settleRedirectSubmission(row.id, current.redirectSubmissionId, 'aborted', {
                  error: 'redirect_aborted_on_turn_end',
                });
                return;
              }
            }
            await abortChildConversation(current.childNativeId as Conversation['id'], true);
            if (!ledger.markInterrupted(row.id)) {
              const prior = ledger.getSubmission(row.id, current.childRequestId);
              if (prior?.status === 'active' || prior?.status === 'submitting') {
                ledger.settleSubmission(row.id, current.childRequestId, 'aborted');
              }
            }
          }
        }
      });
    }

    for (const row of ledger.persistedLeases()) {
      if (pendingIds.has(row.id) || activeLeases.has(row.id) || row.cleanupPending) continue;
      await withAgentLock(row.id, () => cleanupShutdownAgentUnlocked(row, { preResume: true }));
    }

    if (firstCleanupError !== undefined) throw firstCleanupError;
    if (!isStopped() && (getLedger()?.listCleanupPending().length ?? 0) > 0) {
      throw new Error('background_task_cleanup_pending');
    }
  }

  async function reconcilePendingAgentUnlocked(
    rowId: string,
    options: { readonly conversationsRecovered: boolean },
  ): Promise<{ readonly unresolved: boolean }> {
    const currentLedger = getLedger();
    if (!currentLedger || isStopped()) return { unresolved: false };
    let current = currentLedger.get(rowId);
    if (!current || current.status === 'shutdown' || current.retired) return { unresolved: false };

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

    current = normalizeStaleRedirectPointer(currentLedger, current);
    if (current.status === 'shutdown') return { unresolved: false };

    if (
      current.workspaceMode === 'dry_run' &&
      current.workspaceProjectCwd &&
      !activeLeases.has(current.id) &&
      (current.status === 'pending_init' ||
        current.status === 'running' ||
        current.redirectSubmissionId !== null ||
        Boolean(currentLedger.getPendingSubmittingSubmission(rowId)))
    ) {
      await abortLostWorkspaceAgentUnlocked(current, { preResume: false });
      await flushAllPendingParentWakes();
      return { unresolved: false };
    }

    const childConversationId = current.childConversationId!;
    const childNativeId = current.childNativeId as Conversation['id'];

    const pendingFinal = await retryPendingFinalizationUnlocked(current.id);
    if (isStopped()) return { unresolved: false };
    if (pendingFinal === 'indeterminate') return { unresolved: true };
    if (pendingFinal === 'handled') return { unresolved: false };
    if (pendingFinal === 'skipped') {
      const refreshed = getLedger()?.get(rowId);
      if (!refreshed || refreshed.status === 'shutdown') return { unresolved: false };
      current = normalizeStaleRedirectPointer(currentLedger, refreshed);
      if (current.status === 'shutdown') return { unresolved: false };
    }

    if (current.redirectSubmissionId !== null) {
      const redirectSub = currentLedger.getSubmission(current.id, current.redirectSubmissionId);
      if (redirectSub) {
        const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT);
        if (isStopped()) return { unresolved: false };
        if (!handle) {
          if (!options.conversationsRecovered) return { unresolved: true };
          if (current.childRequestId !== redirectSub.submissionId) {
            currentLedger.markInterrupted(current.id);
          }
          const reserved = currentLedger.promoteSubmission(current.id, redirectSub.submissionId);
          await failTurnWithCleanupUnlocked({
            agentId: current.id,
            current: reserved,
            turnNumber: reserved.turnCount,
            childConversationId,
            childRequestId: redirectSub.submissionId,
            errorText: 'Child conversation unavailable',
          });
          return { unresolved: false };
        }
        const alreadyInPi = await lookupSubmission(childConversationId, redirectSub.submissionId);
        if (isStopped()) return { unresolved: false };
        if (
          !alreadyInPi &&
          (current.status === 'running' || current.status === 'pending_init') &&
          current.childRequestId !== redirectSub.submissionId
        ) {
          const origSub = await lookupSubmission(childConversationId, current.childRequestId);
          if (isStopped()) return { unresolved: false };
          if (origSub) {
            const origState = await origSub.status(BACKGROUND_CONTEXT);
            if (isStopped()) return { unresolved: false };
            if (origState.status === 'done' || origState.status === 'unanswered') {
              const finalRes = await finalizeFromSubmissionUnlocked(
                current.id,
                current.turnCount,
                childConversationId,
                current.childRequestId,
                origState,
              );
              return { unresolved: finalRes === 'indeterminate' };
            }
          }
        }
        if (!alreadyInPi && !modelsReady()) return { unresolved: false };
        if (isStopped()) return { unresolved: false };
        const execRes = await executeRecordedSubmissionUnlocked(current, redirectSub, handle);
        if (isStopped()) return { unresolved: false };
        const after = getLedger()?.get(current.id);
        const afterRedirect = after?.redirectSubmissionId
          ? getLedger()?.getSubmission(current.id, after.redirectSubmissionId)
          : undefined;
        const stillPending =
          !execRes.ok &&
          Boolean(
            after?.redirectSubmissionId === redirectSub.submissionId ||
              afterRedirect?.status === 'submitting' ||
              afterRedirect?.status === 'queued',
          );
        return { unresolved: stillPending };
      }
    }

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
        const aborted = missingLedger.abortQueuedSubmissions(current.id, {
          reason: 'missing_child_submission',
        });
        await abortPiSubmissionsForRecords(childConversationId, aborted);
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
        const aborted = currentLedger.abortQueuedSubmissions(current.id, {
          reason: `preceding_turn_${current.status}`,
        });
        await abortPiSubmissionsForRecords(childConversationId, aborted);
      }
    }
    return { unresolved: false };
  }

  async function reconcileAll(): Promise<{ readonly unresolved: boolean }> {
    const ledger = getLedger();
    if (!ledger || isStopped()) return { unresolved: false };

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
    if ((getLedger()?.listCleanupPending().length ?? 0) > 0) {
      return { unresolved: true };
    }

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
    if (!modelsReady()) return { unresolved };

    await flushAllPendingParentWakes();
    return { unresolved };
  }

  return {
    cleanupShutdownAgentUnlocked,
    prepareRecovery,
    reconcileAll,
  };
}
