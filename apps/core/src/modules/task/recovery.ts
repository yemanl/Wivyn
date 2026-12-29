import { withAbortSignal } from '@earendil-works/chord/context';
import type { Conversation, SettledSubmissionRecord, Submission } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT, type ModuleContext, ModuleError } from '../../runtime/module.js';
import { abortConversationWhilePaused } from '../../runtime/paused-abort.js';
import { renderSubagentReportMessage } from './helpers.js';
import type { SubagentRecord, SubagentSubmissionRecord, TasksLedger } from './ledger.js';
import type { WorkspaceLease } from './workspace.js';

export type SubagentRecoveryDeps = {
  ctx: ModuleContext;
  getLedger: () => TasksLedger | undefined;
  isStopped: () => boolean;
  stopSignal: () => AbortSignal;
  modelsReady: () => boolean;
  activeLeases: ReadonlyMap<string, WorkspaceLease>;
  withAgentLock: <T>(agentId: string, fn: () => Promise<T>) => Promise<T>;
  releaseLeaseFor: (
    agentId: string,
    childNativeId: Conversation['id'] | null,
    row?: SubagentRecord,
  ) => Promise<void>;
  notifyStatusChange: (agentId: string) => void;
  deliverPendingOutboxReports: (agentId?: string) => Promise<void>;
  deliverLegacyUnreportedRow: (row: SubagentRecord) => Promise<void>;
  finalizeFromSubmissionUnlocked: (
    agentId: string,
    turnNumber: number,
    childConversationId: string,
    childRequestId: string,
    outcome: SettledSubmissionRecord,
  ) => Promise<void>;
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
    activeLeases,
    withAgentLock,
    releaseLeaseFor,
    notifyStatusChange,
    deliverPendingOutboxReports,
    deliverLegacyUnreportedRow,
    finalizeFromSubmissionUnlocked,
    executeRecordedSubmissionUnlocked,
    launchNextQueuedSubmissionUnlocked,
    abortPiSubmissionsForRecords,
    watchSubmission,
  } = deps;
  const conversations = () => ctx.use('conversations');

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

    // H9: Throws if unmount or branch removal fails, leaving `cleanup_pending = 1` until confirmed clean.
    await releaseLeaseFor(row.id, childNativeId, row);

    if (isStopped() || stopSignal().aborted) return;
    getLedger()?.clearCleanupPending(row.id);
  }

  /**
   * H8: Abort and clean up an unrecoverable project-bound agent whose LayerFS workspace lease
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

    // Confirm old persisted mount/branch cleanup before clearing runtime metadata and marking errored.
    await releaseLeaseFor(row.id, childNativeId, row);

    if (isStopped() || stopSignal().aborted) return;
    const ledger = getLedger();
    if (!ledger) return;

    const errorText =
      'Subagent interrupted. Its original LayerFS workspace could not be recovered.';
    if (!row.initialized && !childConversationId) {
      ledger.failInit(row.id, errorText);
      return;
    }
    const previous = ledger.getSubmission(row.id, row.childRequestId);
    const inFlight = previous?.status === 'active' || previous?.status === 'submitting';
    const next = ledger.getPendingSubmittingSubmission(row.id) ?? ledger.listPendingQueuedSubmissions(row.id)[0];
    const targetSubId = row.redirectSubmissionId ?? (inFlight ? row.childRequestId : next?.submissionId ?? row.childRequestId);
    if (targetSubId !== row.childRequestId) {
      ledger.markInterrupted(row.id);
      ledger.promoteSubmission(row.id, targetSubId);
    }
    ledger.abortQueuedSubmissions(row.id, {
      excludeSubmissionId: targetSubId,
      reason: 'workspace_lost_across_restart',
    });
    const rendered = renderSubagentReportMessage({
      id: row.id,
      status: 'errored',
      role: row.role,
      nickname: row.nickname,
      description: row.description,
      error: errorText,
    });
    if (
      ledger.failTurnAndEnqueueReport({
        agentId: row.id,
        submissionId: targetSubId,
        error: errorText,
        renderedReport: rendered,
        allowFromInterrupted: true,
      })
    ) {
      notifyStatusChange(row.id);
    }
  }

  async function prepareRecovery(): Promise<void> {
    const ledger = getLedger();
    if (!ledger || isStopped()) return;

    // H12: Recover any staged branch left in `applying` state by a crash back to `staged`.
    ledger.recoverInFlightStagedBranches();

    let firstCleanupError: unknown;

    // 1. Clean up shutdown agents with pending cleanup obligations.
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

    const pending = ledger.listAgentsWithPendingWork();
    const pendingIds = new Set(pending.map(row => row.id));
    for (const row of pending) {
      if (isStopped()) return;
      await withAgentLock(row.id, async () => {
        const current = ledger.get(row.id);
        if (!current || current.cleanupPending || current.status === 'shutdown') return;
        if (current.workspaceProjectCwd && current.role !== 'explorer' && !activeLeases.has(row.id)) {
          await abortLostWorkspaceAgentUnlocked(current, { preResume: true });
          return;
        }
        // Old versions could persist interrupted before actually stopping Pi.
        if (current.redirectSubmissionId && current.childConversationId && current.childNativeId !== null) {
          const redirectRecord = ledger.getSubmission(row.id, current.redirectSubmissionId);
          if (
            !redirectRecord ||
            redirectRecord.status === 'completed' ||
            redirectRecord.status === 'failed' ||
            redirectRecord.status === 'aborted'
          ) {
            // Stale pointer to a missing or terminal redirect: drop it without touching the original turn.
            ledger.clearRedirectSubmission(row.id, current.redirectSubmissionId);
            return;
          }
          const replacement = await conversations()
            .submission(current.childConversationId, current.redirectSubmissionId)
            .catch(err => {
              if (err instanceof ModuleError && err.code === 'unknown_conversation') return undefined;
              throw err;
            });
          if (!replacement) {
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

  async function reconcilePendingAgentUnlocked(rowId: string): Promise<void> {
    const currentLedger = getLedger();
    if (!currentLedger || isStopped()) return;
    let current = currentLedger.get(rowId);
    if (!current || current.status === 'shutdown') return;

    // Step 1: Discover missing child conversation identity.
    if (current.childNativeId === null || !current.childConversationId) {
      const discovered = await conversations().findBackgroundChild(current.id);
      if (isStopped()) return;
      const postDiscoverLedger = getLedger();
      if (!postDiscoverLedger) return;
      if (discovered) {
        postDiscoverLedger.setChild(current.id, discovered.conversationId, discovered.nativeId);
        current = postDiscoverLedger.get(current.id)!;
      } else {
        if (!current.initialized) {
          postDiscoverLedger.failInit(current.id, 'interrupted_before_start');
          notifyStatusChange(current.id);
          return;
        }
        postDiscoverLedger.abortQueuedSubmissions(current.id, {
          reason: 'interrupted_before_start',
        });
        const rendered = renderSubagentReportMessage({
          id: current.id,
          status: 'errored',
          role: current.role,
          nickname: current.nickname,
          description: current.description,
          error: 'interrupted_before_start',
        });
        if (
          postDiscoverLedger.failTurnAndEnqueueReport({
            agentId: current.id,
            submissionId: current.childRequestId,
            error: 'interrupted_before_start',
            renderedReport: rendered,
            allowFromInterrupted: true,
          })
        ) {
          notifyStatusChange(current.id);
          await deliverPendingOutboxReports(current.id);
        }
        return;
      }
    }

    // Step 2: Handle any project-bound in-flight turn whose LayerFS lease is missing (defense in depth after prepareRecovery).
    if (
      current.workspaceProjectCwd && current.role !== 'explorer' &&
      !activeLeases.has(current.id) &&
      (current.status === 'pending_init' ||
        current.status === 'running' ||
        current.redirectSubmissionId !== null || currentLedger.getPendingSubmittingSubmission(rowId))
    ) {
      await abortLostWorkspaceAgentUnlocked(current, { preResume: false });
      await deliverPendingOutboxReports(current.id);
      return;
    }

    const childConversationId = current.childConversationId!;
    const childNativeId = current.childNativeId as Conversation['id'];

    // Step 3: H4 — Unfinished interrupt redirect (`redirect_submission_id IS NOT NULL`).
    if (current.redirectSubmissionId !== null) {
      const redirectSub = currentLedger.getSubmission(current.id, current.redirectSubmissionId);
      if (
        !redirectSub ||
        redirectSub.status === 'completed' ||
        redirectSub.status === 'failed' ||
        redirectSub.status === 'aborted'
      ) {
        // Missing or already-terminal redirect: drop the stale pointer instead of replaying it.
        currentLedger.clearRedirectSubmission(current.id, current.redirectSubmissionId);
      } else {
        const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT);
        if (!handle || isStopped()) return;
        const alreadyInPi = await conversations()
          .submission(childConversationId, redirectSub.submissionId)
          .catch(() => undefined);
        if (!alreadyInPi && !modelsReady()) return;
        await executeRecordedSubmissionUnlocked(current, redirectSub, handle);
        return;
      }
    }

    const submitting = currentLedger.getPendingSubmittingSubmission(rowId);
    if (submitting && submitting.kind !== 'initial') {
      if (!modelsReady()) return;
      await launchNextQueuedSubmissionUnlocked(rowId);
      return;
    }
    if (currentLedger.getSubmission(rowId, current.childRequestId)?.status === 'completed' &&
        currentLedger.listPendingQueuedSubmissions(rowId).length) {
      if (modelsReady()) await launchNextQueuedSubmissionUnlocked(rowId);
      return;
    }

    // Step 4: Active turn (`pending_init` or `running`).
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
      if (isStopped()) return;

      if (!submission && !conversationMissing && current.status === 'pending_init') {
        if (!modelsReady()) return;
        const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT);
        if (isStopped()) return;
        if (handle) {
          submission = await handle.submit(
            { type: 'input', content: current.prompt, requestId: current.childRequestId },
            BACKGROUND_CONTEXT,
          );
        }
      }

      if (!submission) {
        const missingLedger = getLedger();
        if (!missingLedger || isStopped()) return;
        const aborted = missingLedger.abortQueuedSubmissions(current.id, {
          reason: 'missing_child_submission',
        });
        await abortPiSubmissionsForRecords(childConversationId, aborted);
        const rendered = renderSubagentReportMessage({
          id: current.id,
          status: 'errored',
          role: current.role,
          nickname: current.nickname,
          description: current.description,
          error: 'missing_child_submission',
        });
        if (
          missingLedger.failTurnAndEnqueueReport({
            agentId: current.id,
            submissionId: current.childRequestId,
            error: 'missing_child_submission',
            renderedReport: rendered,
          })
        ) {
          notifyStatusChange(current.id);
          await deliverPendingOutboxReports(current.id);
        }
        return;
      }

      const record = await submission.status(BACKGROUND_CONTEXT);
      if (isStopped()) return;
      if (record.status === 'done' || record.status === 'unanswered') {
        await finalizeFromSubmissionUnlocked(
          current.id,
          current.turnCount,
          childConversationId,
          current.childRequestId,
          record,
        );
        return;
      }

      if (!modelsReady()) return;

      const liveLedger = getLedger();
      if (!liveLedger || isStopped()) return;
      liveLedger.markRunning(current.id, { childConversationId, childNativeId });
      watchSubmission(
        current.id,
        current.turnCount,
        childConversationId,
        current.childRequestId,
        submission,
      );
      return;
    }

    // Step 6: H2 — Agent settled cleanly while durable queued submissions remain.
    const queued = currentLedger.listPendingQueuedSubmissions(current.id);
    if (queued.length > 0) {
      if (current.status === 'completed') {
        if (!modelsReady()) return;
        await launchNextQueuedSubmissionUnlocked(current.id);
      } else {
        // Errored or interrupted without a redirect -> settle stale queued submissions cleanly.
        const aborted = currentLedger.abortQueuedSubmissions(current.id, {
          reason: `preceding_turn_${current.status}`,
        });
        await abortPiSubmissionsForRecords(childConversationId, aborted);
      }
    }
  }

  async function reconcileAll(): Promise<void> {
    const ledger = getLedger();
    if (!ledger || isStopped()) return;

    for (const row of ledger.listCleanupPending()) {
      if (isStopped()) return;
      try {
        await withAgentLock(row.id, async () => {
          const current = getLedger()?.get(row.id);
          if (!current || !current.cleanupPending || isStopped()) return;
          await cleanupShutdownAgentUnlocked(current);
        });
      } catch (error) {
        if (!isStopped()) {
          console.error(
            'subagent cleanup reconciliation failed',
            row.id,
            error instanceof Error ? error.name : 'Error',
          );
        }
      }
    }

    if (isStopped() || (getLedger()?.listCleanupPending().length ?? 0) > 0) return;

    if (modelsReady()) {
      const recovered = await conversations().ensureRecovered();
      if (!recovered || isStopped()) return;
    }

    for (const row of ledger.listAgentsWithPendingWork()) {
      if (isStopped()) return;
      try {
        await withAgentLock(row.id, () => reconcilePendingAgentUnlocked(row.id));
      } catch (error) {
        if (!isStopped()) {
          console.error(
            'subagent unsettled reconciliation failed',
            row.id,
            error instanceof Error ? error.name : 'Error',
          );
        }
      }
    }

    if (isStopped() || !modelsReady()) return;

    // H10: Deliver ALL immutable pending outbox reports independently of current agent status.
    await deliverPendingOutboxReports();

    // Compatibility fallback: deliver any unreported row not covered by a pending outbox row.
    const postOutboxLedger = getLedger();
    if (!postOutboxLedger || isStopped()) return;
    for (const row of postOutboxLedger.listUnreported()) {
      if (isStopped()) return;
      try {
        await withAgentLock(row.id, () => deliverLegacyUnreportedRow(row));
      } catch (error) {
        if (!isStopped()) {
          console.error(
            'subagent report reconciliation failed',
            row.id,
            error instanceof Error ? error.name : 'Error',
          );
        }
      }
    }
  }

  return {
    cleanupShutdownAgentUnlocked,
    prepareRecovery,
    reconcileAll,
  };
}
