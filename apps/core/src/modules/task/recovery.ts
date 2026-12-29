import { withAbortSignal } from '@earendil-works/chord/context';
import type { Conversation, SettledSubmissionRecord, Submission } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT, type ModuleContext, ModuleError } from '../../runtime/module.js';
import { abortConversationWhilePaused } from '../../runtime/paused-abort.js';
import type { SubagentRecord, TasksLedger } from './ledger.js';
import type { WorkspaceLease } from './workspace.js';

export type SubagentRecoveryDeps = {
  ctx: ModuleContext;
  getLedger: () => TasksLedger | undefined;
  isStopped: () => boolean;
  stopSignal: () => AbortSignal;
  modelsReady: () => boolean;
  activeLeases: ReadonlyMap<string, WorkspaceLease>;
  withAgentLock: <T>(agentId: string, fn: () => Promise<T>) => Promise<T>;
  releaseLeaseFor: (agentId: string, childNativeId: Conversation['id'] | null) => Promise<void>;
  notifyStatusChange: (agentId: string) => void;
  deliverReportUnlocked: (agentId: string) => Promise<void>;
  finalizeFromSubmissionUnlocked: (
    agentId: string,
    turnNumber: number,
    childConversationId: string,
    childRequestId: string,
    outcome: SettledSubmissionRecord,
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
    deliverReportUnlocked,
    finalizeFromSubmissionUnlocked,
    watchSubmission,
  } = deps;
  const conversations = () => ctx.use('conversations');

  async function cleanupShutdownAgentUnlocked(
    row: SubagentRecord,
    options?: { preResume?: boolean },
  ): Promise<void> {
    if (!getLedger() || isStopped() || stopSignal().aborted) return;

    let childNativeId = row.childNativeId as Conversation['id'] | null;
    let childConversationId = row.childConversationId;
    if (childNativeId === null || !childConversationId) {
      const discovered = await conversations().findBackgroundChild(row.id);
      if (discovered) {
        childNativeId = discovered.nativeId;
        childConversationId = discovered.conversationId;
      }
    }

    if (isStopped() || stopSignal().aborted) return;

    if (childNativeId !== null) {
      const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT);
      if (handle) {
        if (
          options?.preResume ||
          (await ctx.harness().inspect(BACKGROUND_CONTEXT)).scheduling === 'paused'
        ) {
          await abortConversationWhilePaused(ctx.harness(), childNativeId);
        } else {
          const abortCtx = withAbortSignal(stopSignal(), BACKGROUND_CONTEXT);
          await handle.abort(abortCtx);
        }
      }
    }

    if (isStopped() || stopSignal().aborted) return;

    if (childConversationId && ctx.has('processes')) {
      await ctx.use('processes').killForChild(childConversationId);
    }

    await releaseLeaseFor(row.id, childNativeId);

    if (isStopped() || stopSignal().aborted) return;
    getLedger()?.clearCleanupPending(row.id);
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

    if (firstCleanupError !== undefined) throw firstCleanupError;
    if (!isStopped() && (getLedger()?.listCleanupPending().length ?? 0) > 0) {
      throw new Error('background_task_cleanup_pending');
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

    for (const row of ledger.listUnsettled()) {
      if (isStopped()) return;
      try {
        await withAgentLock(row.id, async () => {
          const currentLedger = getLedger();
          if (!currentLedger || isStopped()) return;
          let current = currentLedger.get(row.id);
          if (!current || (current.status !== 'pending_init' && current.status !== 'running')) return;

          if (current.childNativeId === null || !current.childConversationId) {
            const discovered = await conversations().findBackgroundChild(current.id);
            if (isStopped()) return;
            const postDiscoverLedger = getLedger();
            if (!postDiscoverLedger) return;
            if (discovered) {
              postDiscoverLedger.setChild(current.id, discovered.conversationId, discovered.nativeId);
              current = postDiscoverLedger.get(current.id)!;
            } else {
              if (postDiscoverLedger.fail(current.id, 'interrupted_before_start')) {
                notifyStatusChange(current.id);
                await deliverReportUnlocked(current.id);
              }
              return;
            }
          }

          // An uncommitted LayerFS overlay belongs to its live mount; if lost across restart, abort & error safely.
          if (current.workspaceProjectCwd && !activeLeases.has(current.id)) {
            const handle = await ctx
              .harness()
              .conversation(current.childNativeId as Conversation['id'], BACKGROUND_CONTEXT);
            await handle?.abort(BACKGROUND_CONTEXT).catch(() => {});
            const postAbortLedger = getLedger();
            if (!postAbortLedger || isStopped()) return;
            if (
              postAbortLedger.fail(
                current.id,
                'Subagent interrupted. Its original LayerFS workspace could not be recovered.',
              )
            ) {
              notifyStatusChange(current.id);
              await deliverReportUnlocked(current.id);
            }
            return;
          }

          const childConversationId = current.childConversationId!;
          const childNativeId = current.childNativeId as Conversation['id'];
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
            if (missingLedger.fail(current.id, 'missing_child_submission')) {
              notifyStatusChange(current.id);
              await deliverReportUnlocked(current.id);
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
          watchSubmission(current.id, current.turnCount, childConversationId, current.childRequestId, submission);
        });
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
    for (const row of ledger.listUnreported()) {
      if (isStopped()) return;
      try {
        await withAgentLock(row.id, () => deliverReportUnlocked(row.id));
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
