import { randomBytes } from 'node:crypto';
import { withAbortSignal } from '@earendil-works/chord/context';
import type {
  Conversation,
  ConversationDocToken,
  SettledSubmissionRecord,
  Submission,
  ToolRegistration,
} from '@earendil-works/pi-durable';
import { SUBAGENT_LIMITS } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, type ModuleContext } from '../../runtime/module.js';
import {
  clearUnsubmittedRedirectUnlocked,
  createReconcileRetry,
  executeRecordedSubmissionUnlocked as executeSubmissionUnlocked,
  failTurnWithCleanupHelper,
  type PendingFinalization,
} from './background-execution.js';
import {
  abortPiSubmissionsForRecords as abortPiSubmissions,
  closeSubagentUnlocked,
  createLeaseController,
  withMapLock,
} from './background-leases.js';
import { createMessagingHandlers } from './background-messaging.js';
import {
  type SpawnAgentInput,
  type SpawnAgentOutcome,
  spawnSubagent,
  type SubagentState,
} from './background-spawn.js';
import { boundSummary, buildFinalAnswerPayload } from './helpers.js';
import {
  deterministicUuidV5,
  type SubagentRecord,
  type SubagentSubmissionRecord,
  type TaskBriefingOptions,
  type TasksLedger,
  type WorkspaceReport,
} from './ledger.js';
import { createMailboxController, createMailboxWaiters } from './mailbox.js';
import { createSubagentRecovery } from './recovery.js';
import { recoverFinalizations } from './storage-recovery.js';
import type { TurnWorkspaceManager, WorkspaceFileEdit, WorkspaceLease } from './workspace.js';

const STOP_DRAIN_TIMEOUT_MS = 2_000;
const INTERRUPT_DRAIN_TIMEOUT_MS = 3_000;

export { boundSummary };
export type { SpawnAgentInput, SpawnAgentOutcome, SubagentState };

export type SubagentManagerDeps = {
  ctx: ModuleContext;
  getLedger: () => TasksLedger | undefined;
  subagentDoc: ConversationDocToken<SubagentState>;
  workspaces: TurnWorkspaceManager;
  childMounts: Map<Conversation['id'], { projectCwd: string; mountPath: string }>;
  applyHostEdits: (
    parent: string,
    rootRequestId: string | null,
    projectCwd: string,
    edits: readonly WorkspaceFileEdit[],
    options?: { alreadyLocked?: boolean },
  ) => Promise<void>;
  toolsFor: (
    parentPlanning: boolean,
    offered: readonly ToolRegistration[],
  ) => ToolRegistration[];
  minWaitTimeoutMs?: number | undefined;
  coalesceMs?: number | undefined;
  interruptDrainTimeoutMs?: number | undefined;
  reconcileRetryDelays?: readonly number[] | undefined;
};

export function createSubagentManager(deps: SubagentManagerDeps) {
  const { ctx, getLedger, subagentDoc, workspaces, childMounts, applyHostEdits, toolsFor } = deps;
  const minWaitTimeoutMs = deps.minWaitTimeoutMs ?? SUBAGENT_LIMITS.minWaitTimeoutMs;
  const interruptDrainTimeoutMs = deps.interruptDrainTimeoutMs ?? INTERRUPT_DRAIN_TIMEOUT_MS;
  const conversations = () => ctx.use('conversations');

  const dispatchListeners = new Set<(task: SubagentRecord) => void>();
  function notifyDispatch(row: SubagentRecord): void {
    for (const listener of dispatchListeners) {
      try {
        listener(row);
      } catch {
        console.error('Subagent dispatch observer failed');
      }
    }
  }

  const ownerLocks = new Map<string, Promise<unknown>>();
  const agentLocks = new Map<string, Promise<unknown>>();
  const activeWatchers = new Set<string>();
  const activeSubmissions = new Map<string, Submission>();
  const activeLeases = new Map<string, WorkspaceLease>();
  const interruptedTurns = new Set<string>();
  const pendingFinalizations = new Map<string, PendingFinalization>();
  const mailboxWaiters = createMailboxWaiters();
  const inFlightReconciles = new Set<Promise<unknown>>();

  let stopController = new AbortController();
  let stopped = false;
  let unsubscribeRecovered: (() => void) | undefined;

  const modelsReady = () => !ctx.has('models') || ctx.use('models').readiness() === 'ready';

  const mailbox = createMailboxController({
    ctx,
    getLedger,
    isStopped: () => stopped,
    modelsReady,
    waiters: mailboxWaiters,
    coalesceMs: deps.coalesceMs,
  });

  const leases = createLeaseController({
    ctx,
    getLedger,
    subagentDoc,
    workspaces,
    activeLeases,
    childMounts,
  });

  /** Finalizes LayerFS edits ONLY for `mode: "dry_run"` subagents (staging edits without modifying host). */
  async function finalizeDryRunLayerFSForTurn(
    row: SubagentRecord,
    effectiveParentRequestId: string | null,
  ): Promise<WorkspaceReport | null> {
    if (row.workspaceMode !== 'dry_run') return null;
    const lease = activeLeases.get(row.id);
    if (!lease && row.workspaceProjectCwd) throw new Error('Missing LayerFS dry_run workspace lease');
    if (!lease) return null;
    const ledger = getLedger();
    const stagedBranchId = `${lease.branch}-t${row.turnCount}-${randomBytes(2).toString('hex')}`;
    const applied = await lease.finalize(
      async (edits, opts) => {
        const entry = await leases.latestParentEntryId(row.ownerConversationId);
        if (!ledger || stopped) throw new Error('Subagent storage unavailable');
        ledger.beginFinalization(row, effectiveParentRequestId, lease.projectCwd, entry, edits);
        await applyHostEdits(
          row.ownerConversationId,
          effectiveParentRequestId,
          lease.projectCwd,
          edits,
          opts,
        );
      },
      {
        dryRun: true,
        label: row.taskName,
        stagedBranchId,
        onStage: payload => {
          ledger?.insertStagedBranch({
            branch: payload.branch,
            agentId: row.id,
            ownerConversationId: row.ownerConversationId,
            parentRequestId: effectiveParentRequestId,
            turnNumber: row.turnCount,
            projectCwd: payload.projectCwd,
            description: payload.description,
            edits: payload.edits,
            baselines: payload.baselines,
          });
        },
      },
    );
    const hasData =
      applied.changedFiles.length > 0 ||
      applied.mergedFiles.length > 0 ||
      applied.conflictFiles.length > 0 ||
      Boolean(applied.stagedBranch);
    if (!hasData) return null;

    const appliedAfterEntryId = await leases.latestParentEntryId(row.ownerConversationId);
    ledger?.finishFinalization({
      agentId: row.id,
      turnNumber: row.turnCount,
      ownerConversationId: row.ownerConversationId,
      parentRequestId: effectiveParentRequestId,
      appliedAfterEntryId,
      changedFiles: applied.changedFiles,
      mergedFiles: applied.mergedFiles,
      conflictFiles: applied.conflictFiles,
      stagedBranch: applied.stagedBranch ?? null,
    });

    return {
      ...(applied.changedFiles.length ? { changedFiles: applied.changedFiles } : {}),
      ...(applied.mergedFiles.length ? { mergedFiles: applied.mergedFiles } : {}),
      ...(applied.conflictFiles.length ? { conflictFiles: applied.conflictFiles } : {}),
      ...(applied.conflictDetails.length ? { conflictDetails: applied.conflictDetails } : {}),
      ...(applied.stagedBranch ? { stagedBranch: applied.stagedBranch } : {}),
      ...(applied.stagedPreview ? { stagedPreview: applied.stagedPreview } : {}),
    };
  }

  const withOwnerLock = <T>(ownerId: string, fn: () => Promise<T>) =>
    withMapLock(ownerLocks, ownerId, fn);
  const withAgentLock = <T>(agentId: string, fn: () => Promise<T>) =>
    withMapLock(agentLocks, agentId, fn);

  async function drainAgentLocks(): Promise<void> {
    while (agentLocks.size > 0 || ownerLocks.size > 0) {
      await Promise.allSettled([...agentLocks.values(), ...ownerLocks.values()]);
    }
  }

  const abortPiSubmissionsForRecords = (
    childConversationId: string | null,
    records: readonly SubagentSubmissionRecord[],
  ) => abortPiSubmissions(ctx, childConversationId, records);

  async function launchNextQueuedSubmissionUnlocked(agentId: string): Promise<boolean> {
    const ledger = getLedger();
    if (!ledger || stopped) return false;
    const current = ledger.get(agentId);
    if (!current || current.status === 'shutdown') return false;
    if (!current.childConversationId || current.childNativeId === null) return false;

    const next =
      ledger.getPendingSubmittingSubmission(agentId) ??
      ledger.listPendingQueuedSubmissions(agentId)[0];
    if (!next) return false;
    let handle: Conversation | undefined;
    try {
      handle = await ctx
        .harness()
        .conversation(current.childNativeId as Conversation['id'], BACKGROUND_CONTEXT);
    } catch {
      scheduleReconcileRetry();
      return false;
    }
    if (stopped) return false;
    const reserved = ledger.promoteSubmission(agentId, next.submissionId);
    if (!handle) {
      await failTurnWithCleanupUnlocked({
        agentId,
        current: reserved,
        turnNumber: reserved.turnCount,
        childConversationId: current.childConversationId,
        childRequestId: next.submissionId,
        errorText: 'Child conversation unavailable',
      });
      return false;
    }
    return (await executeRecordedSubmissionUnlocked(reserved, next, handle)).ok;
  }

  function failTurnWithCleanupUnlocked(params: {
    agentId: string;
    current: SubagentRecord;
    turnNumber: number;
    childConversationId: string;
    childRequestId: string;
    errorText: string;
    discardLease?: boolean;
  }): Promise<void> {
    return failTurnWithCleanupHelper(
      {
        ctx,
        getLedger,
        isStopped: () => stopped,
        releaseLeaseFor: leases.releaseLeaseFor,
        resetToCheckpoint: leases.resetToCheckpoint,
        abortPiSubmissionsForRecords,
        notifyMailbox: mailboxWaiters.notify,
        scheduleParentWake: mailbox.scheduleParentWake,
      },
      params,
    );
  }

  async function prepareTurnFinalizationUnlocked(
    agentId: string,
    turnNumber: number,
    pendingEntry: PendingFinalization,
  ): Promise<
    | { readonly status: 'ready'; readonly row: SubagentRecord; readonly ledger: TasksLedger }
    | { readonly status: 'skip' | 'indeterminate' }
  > {
    const turnKey = `${agentId}:${turnNumber}`;
    if (interruptedTurns.delete(turnKey)) {
      pendingFinalizations.delete(agentId);
      return { status: 'skip' };
    }
    const ledger = getLedger();
    if (!ledger || stopped) return { status: 'skip' };
    let current = ledger.get(agentId);
    if (!current || current.status === 'shutdown' || current.turnCount !== turnNumber) {
      pendingFinalizations.delete(agentId);
      return { status: 'skip' };
    }
    // H4: While an explicit interrupt obligation is pending, never let the turn watcher
    // clear `interrupt_pending` or free the slot before killForChild + checkpoint reset finish.
    if (current.interruptPending) {
      pendingFinalizations.delete(agentId);
      return { status: 'skip' };
    }
    if (current.status !== 'pending_init' && current.status !== 'running') {
      pendingFinalizations.delete(agentId);
      return { status: 'skip' };
    }
    if (current.redirectSubmissionId) {
      const cleared = await clearUnsubmittedRedirectUnlocked(
        { conversations: conversations(), isStopped: () => stopped, scheduleReconcileRetry },
        ledger,
        current,
        'redirect_aborted_on_turn_end',
      );
      if (stopped) return { status: 'skip' };
      if (cleared.kind === 'indeterminate') {
        pendingFinalizations.set(agentId, pendingEntry);
        return { status: 'indeterminate' };
      }
      if (cleared.kind === 'keep_redirect' || cleared.row.turnCount !== turnNumber) {
        pendingFinalizations.delete(agentId);
        return { status: 'skip' };
      }
      current = cleared.row;
    }
    pendingFinalizations.delete(agentId);
    return { status: 'ready', row: current, ledger };
  }

  async function finalizeFromSubmissionUnlocked(
    agentId: string,
    turnNumber: number,
    childConversationId: string,
    childRequestId: string,
    outcome: SettledSubmissionRecord,
  ): Promise<'resolved' | 'skipped' | 'indeterminate'> {
    const prep = await prepareTurnFinalizationUnlocked(agentId, turnNumber, {
      turnNumber,
      childConversationId,
      childRequestId,
      outcome,
    });
    if (prep.status !== 'ready') {
      return prep.status === 'indeterminate' ? 'indeterminate' : 'skipped';
    }
    const { row: current, ledger } = prep;

    if (outcome.status !== 'done') {
      if (outcome.status === 'unanswered' && outcome.reason === 'aborted') {
        ledger.markInterrupted(agentId);
        return 'resolved';
      }
      await failTurnWithCleanupUnlocked({
        agentId,
        current,
        turnNumber,
        childConversationId,
        childRequestId,
        errorText: `The subagent stopped without an answer (${outcome.reason}).`,
      });
      return 'resolved';
    }

    const childResult = await conversations().requestResult(childConversationId, childRequestId);
    if (stopped) return 'resolved';
    if (childResult.status !== 'answered') {
      if (childResult.status === 'cancelled') {
        ledger.markInterrupted(agentId);
        return 'resolved';
      }
      const detail = childResult.truncation ? `length_${childResult.truncation}` : childResult.status;
      await failTurnWithCleanupUnlocked({
        agentId,
        current,
        turnNumber,
        childConversationId,
        childRequestId,
        errorText: `The subagent stopped without an answer (${detail}).`,
      });
      return 'resolved';
    }

    const subRecord = ledger.getSubmission(agentId, childRequestId);
    const effectiveParentRequestId = subRecord?.parentRequestId ?? current.parentRequestId;

    let workspaceReport: WorkspaceReport | null = null;
    try {
      workspaceReport = await finalizeDryRunLayerFSForTurn(current, effectiveParentRequestId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      try {
        await recoverFinalizations(ledger, agentId);
      } catch {
        ledger.setCleanupPending(agentId);
      }
      await failTurnWithCleanupUnlocked({
        agentId,
        current,
        turnNumber,
        childConversationId,
        childRequestId,
        discardLease: true,
        errorText: `LayerFS dry_run finalization failed: ${message}`,
      });
      return 'resolved';
    }

    if (stopped) return 'resolved';
    const postFinalizeLedger = getLedger();
    if (!postFinalizeLedger) return 'resolved';

    if (current.workspaceMode === 'shared') {
      const sharedEdits = postFinalizeLedger.listFileChangesByAgentTurn(agentId, turnNumber);
      if (sharedEdits.length > 0) {
        const changedFiles = [...new Set(sharedEdits.map(e => e.filePath))];
        workspaceReport = { ...(workspaceReport ?? {}), changedFiles };
      }
    }

    const answer =
      childResult.finalAnswer || childResult.reply || 'The subagent finished without an answer.';
    const mailboxMessageId = deterministicUuidV5(`final:${current.id}:${turnNumber}`);
    const mailboxBody = buildFinalAnswerPayload({
      status: 'completed',
      answer,
      workspaceReport,
    });
    const provenanceJson = JSON.stringify({
      taskId: current.id,
      status: 'finished',
      kind: 'subagent',
      description: current.description,
      senderPath: current.agentPath,
      recipientPath: current.parentAgentPath,
      messageKind: 'FINAL_ANSWER',
      originRequestId: effectiveParentRequestId,
      subagentTurnNumber: turnNumber,
    });

    // M2: Settle any queued follow_up submissions that were already steered into this SAME run
    // (joined at `postTools` and settled `done` alongside `childRequestId`).
    const pendingQueued = postFinalizeLedger.listPendingQueuedSubmissions(agentId);
    for (const qSub of pendingQueued) {
      if (!qSub.piSubmitted) continue;
      const inPi = await conversations()
        .submission(childConversationId, qSub.submissionId)
        .catch(() => undefined);
      const qState = await inPi?.status(BACKGROUND_CONTEXT).catch(() => undefined);
      if (qState && (qState.status === 'done' || qState.status === 'unanswered')) {
        postFinalizeLedger.settleSubmission(
          agentId,
          qSub.submissionId,
          qState.status === 'done' ? 'completed' : 'aborted',
        );
        const qBatch = postFinalizeLedger.getMailboxBatchBySubmission(qSub.submissionId);
        if (qBatch) postFinalizeLedger.acknowledgeMailboxBatch(qBatch.batchId);
      }
    }

    const hasNextQueued = postFinalizeLedger.listPendingQueuedSubmissions(agentId).length > 0;
    const settled = postFinalizeLedger.completeTurnAndEnqueueMailbox({
      agentId,
      submissionId: childRequestId,
      turnNumber,
      lastAgentMessage: answer,
      resultSummary: boundSummary(answer),
      workspaceReport,
      mailboxMessageId,
      mailboxBody,
      provenanceJson,
      originRequestId: effectiveParentRequestId,
      keepRunning: hasNextQueued,
    });
    if (!settled) return 'skipped';

    mailboxWaiters.notify(current.treeId, current.treeId);
    mailbox.scheduleParentWake(current.treeId);

    if (hasNextQueued) {
      await launchNextQueuedSubmissionUnlocked(agentId);
      return 'resolved';
    }

    return 'resolved';
  }

  async function finalizeFromWatcherErrorUnlocked(
    agentId: string,
    turnNumber: number,
    childConversationId: string,
    childRequestId: string,
    errorMessage: string,
  ): Promise<'resolved' | 'skipped' | 'indeterminate'> {
    const prep = await prepareTurnFinalizationUnlocked(agentId, turnNumber, {
      turnNumber,
      childConversationId,
      childRequestId,
      errorMessage,
    });
    if (prep.status !== 'ready') {
      return prep.status === 'indeterminate' ? 'indeterminate' : 'skipped';
    }
    await failTurnWithCleanupUnlocked({
      agentId,
      current: prep.row,
      turnNumber,
      childConversationId,
      childRequestId,
      errorText: errorMessage,
    });
    return 'resolved';
  }

  async function retryPendingFinalizationUnlocked(
    agentId: string,
  ): Promise<'none' | 'handled' | 'skipped' | 'indeterminate'> {
    const pending = pendingFinalizations.get(agentId);
    if (!pending) return 'none';
    const current = getLedger()?.get(agentId);
    if (
      !current ||
      stopped ||
      current.status === 'shutdown' ||
      current.turnCount !== pending.turnNumber ||
      current.childRequestId !== pending.childRequestId ||
      (current.status !== 'pending_init' && current.status !== 'running')
    ) {
      pendingFinalizations.delete(agentId);
      return 'none';
    }
    const res = pending.outcome
      ? await finalizeFromSubmissionUnlocked(
          agentId,
          pending.turnNumber,
          pending.childConversationId,
          pending.childRequestId,
          pending.outcome,
        )
      : await finalizeFromWatcherErrorUnlocked(
          agentId,
          pending.turnNumber,
          pending.childConversationId,
          pending.childRequestId,
          pending.errorMessage ?? 'Subagent turn failed',
        );
    if (res === 'indeterminate') return 'indeterminate';
    return res === 'skipped' ? 'skipped' : 'handled';
  }

  function watchSubmission(
    agentId: string,
    turnNumber: number,
    childConversationId: string,
    childRequestId: string,
    submission: Submission,
  ): void {
    const watchKey = `${agentId}:${turnNumber}`;
    if (stopped || activeWatchers.has(watchKey)) return;
    activeWatchers.add(watchKey);
    activeSubmissions.set(watchKey, submission);
    const waitCtx = withAbortSignal(stopController.signal, BACKGROUND_CONTEXT);
    void (async () => {
      try {
        const outcome = await submission.wait(waitCtx);
        if (stopped) return;
        await withAgentLock(agentId, () =>
          finalizeFromSubmissionUnlocked(
            agentId,
            turnNumber,
            childConversationId,
            childRequestId,
            outcome,
          ),
        );
      } catch (error) {
        if (stopped || stopController.signal.aborted) return;
        const message = error instanceof Error ? error.message : String(error);
        await withAgentLock(agentId, () =>
          finalizeFromWatcherErrorUnlocked(
            agentId,
            turnNumber,
            childConversationId,
            childRequestId,
            message,
          ),
        );
      } finally {
        activeWatchers.delete(watchKey);
        if (activeSubmissions.get(watchKey) === submission) {
          activeSubmissions.delete(watchKey);
        }
        interruptedTurns.delete(watchKey);
      }
    })().catch(error => {
      if (!stopped) {
        console.error(
          'subagent watcher failed',
          agentId,
          error instanceof Error ? error.name : 'Error',
        );
      }
    });
  }

  function spawn(input: SpawnAgentInput): Promise<SpawnAgentOutcome> {
    return spawnSubagent(
      {
        ctx,
        getLedger,
        isStopped: () => stopped,
        subagentDoc,
        workspaces,
        activeLeases,
        childMounts,
        toolsFor,
        withOwnerLock,
        withAgentLock,
        notifyDispatch,
        notifyMailbox: mailboxWaiters.notify,
        scheduleParentWake: mailbox.scheduleParentWake,
        releaseLeaseFor: leases.releaseLeaseFor,
        watchSubmission,
      },
      input,
    );
  }

  function executeRecordedSubmissionUnlocked(
    row: SubagentRecord,
    sub: SubagentSubmissionRecord,
    handle: Conversation,
  ): Promise<{ ok: true; submissionId: string } | { ok: false; error: string }> {
    return executeSubmissionUnlocked(
      {
        ctx,
        getLedger,
        isStopped: () => stopped,
        stopSignal: () => stopController.signal,
        activeSubmissions,
        activeWatchers,
        interruptDrainTimeoutMs,
        resetToCheckpoint: leases.resetToCheckpoint,
        ensureLiveLeaseForResume: leases.ensureLiveLeaseForResume,
        scheduleReconcileRetry,
        watchSubmission,
        finalizeFromSubmissionUnlocked,
        failTurnWithCleanupUnlocked,
      },
      row,
      sub,
      handle,
    );
  }

  async function stopTask(ownerConversationId: string, taskId: string) {
    const initial = getLedger()?.get(taskId);
    if (!initial || initial.ownerConversationId !== ownerConversationId) return undefined;
    const res = await withAgentLock(taskId, () =>
      closeSubagentUnlocked(
        {
          getLedger,
          isStopped: () => stopped,
          activeWatchers,
          interruptedTurns,
          pendingFinalizations,
          activeLeases,
          abortPiSubmissionsForRecords,
          cleanupShutdownAgentUnlocked: recovery.cleanupShutdownAgentUnlocked,
        },
        ownerConversationId,
        taskId,
      ),
    );
    return res.ok ? res.record : undefined;
  }

  function onParentRunEnd(treeId: string): void {
    if (stopped) return;
    const ledger = getLedger();
    if (!ledger) return;
    if (ledger.listPendingParentWakeMessages(treeId).length > 0) {
      mailbox.scheduleParentWake(treeId);
    }
  }

  const recovery = createSubagentRecovery({
    ctx,
    getLedger,
    isStopped: () => stopped,
    stopSignal: () => stopController.signal,
    modelsReady,
    interruptDrainTimeoutMs,
    activeSubmissions,
    activeWatchers,
    activeLeases,
    withAgentLock,
    releaseLeaseFor: leases.releaseLeaseFor,
    resetToCheckpoint: leases.resetToCheckpoint,
    notifyMailbox: mailboxWaiters.notify,
    flushAllPendingParentWakes: mailbox.flushAllPendingParentWakes,
    finalizeFromSubmissionUnlocked,
    failTurnWithCleanupUnlocked,
    retryPendingFinalizationUnlocked,
    executeRecordedSubmissionUnlocked,
    launchNextQueuedSubmissionUnlocked,
    abortPiSubmissionsForRecords,
    watchSubmission,
  });

  const reconcileRetry = createReconcileRetry({
    isStopped: () => stopped,
    delays: deps.reconcileRetryDelays,
    run: () => launchReconcile('subagent retry reconciliation failed'),
  });
  const scheduleReconcileRetry = reconcileRetry.schedule;

  const messaging = createMessagingHandlers({
    ctx,
    getLedger,
    isStopped: () => stopped,
    stopSignal: () => stopController.signal,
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
    resetToCheckpoint: leases.resetToCheckpoint,
    abortPiSubmissionsForRecords,
    scheduleReconcileRetry,
    watchSubmission,
    finalizeFromSubmissionUnlocked,
    retryPendingFinalizationUnlocked,
    executeRecordedSubmissionUnlocked,
  });

  function launchReconcile(label: string): Promise<{ readonly unresolved: boolean }> {
    const run = (async (): Promise<{ readonly unresolved: boolean }> => {
      await conversations().recovered();
      if (stopped) return { unresolved: false };
      return await recovery.reconcileAll();
    })().catch(error => {
      if (!stopped) console.error(label, error instanceof Error ? error.name : 'Error');
      return { unresolved: true };
    });
    inFlightReconciles.add(run);
    void run.finally(() => inFlightReconciles.delete(run));
    return run;
  }

  async function triggerReconcile(label: string): Promise<void> {
    const res = await launchReconcile(label);
    if (stopped) return;
    if (res.unresolved) scheduleReconcileRetry();
    else reconcileRetry.resetBackoff();
  }

  function start(): void {
    stopped = false;
    stopController = new AbortController();
    mailbox.resetBackoff();
    reconcileRetry.resetBackoff();
  }

  function ready(): void {
    unsubscribeRecovered = conversations().onRecovered(() => {
      if (stopped) return;
      mailbox.resetBackoff();
      void triggerReconcile('subagent post-recovery reconciliation failed');
    });

    if (ctx.has('models')) {
      ctx.use('models').onChange(async () => {
        if (stopped || ctx.use('models').readiness() !== 'ready') return;
        mailbox.resetBackoff();
        await triggerReconcile('subagent model-ready reconciliation failed');
      });
    }

    void triggerReconcile('subagent reconciliation failed');
  }

  async function stop(): Promise<void> {
    stopped = true;
    reconcileRetry.clear();
    mailbox.clearTimers();
    unsubscribeRecovered?.();
    unsubscribeRecovered = undefined;
    stopController.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>(resolve => {
      timer = setTimeout(resolve, STOP_DRAIN_TIMEOUT_MS);
      timer.unref?.();
    });
    try {
      await Promise.race([
        Promise.allSettled([...inFlightReconciles, drainAgentLocks()]),
        timeout,
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    const active = [...activeLeases.entries()];
    activeLeases.clear();
    childMounts.clear();
    activeSubmissions.clear();
    activeWatchers.clear();
    interruptedTurns.clear();
    pendingFinalizations.clear();
    ownerLocks.clear();
    mailboxWaiters.clear();
    await Promise.allSettled(
      active.map(async ([id, lease]) => {
        await lease.release();
        getLedger()?.clearWorkspaceRuntime(id);
      }),
    );
  }

  return {
    spawn,
    sendMessage: messaging.sendMessage,
    followupTask: messaging.followupTask,
    waitMailbox: messaging.waitMailbox,
    interruptAgent: messaging.interruptAgent,
    listAgents: messaging.listAgents,
    stopTask,
    onParentRunEnd,
    drainMailboxToActiveConversation: mailbox.drainMailboxToActiveConversation,
    latestParentEntryId: leases.latestParentEntryId,
    onDispatch(listener: (task: SubagentRecord) => void) {
      dispatchListeners.add(listener);
      return () => dispatchListeners.delete(listener);
    },
    listTasks: (ownerConversationId: string, options?: { limit?: number }) =>
      getLedger()?.listByOwner(ownerConversationId, options) ?? [],
    listTasksForBriefing: (options?: TaskBriefingOptions) =>
      getLedger()?.listTasksForBriefing(options) ?? [],
    getTask(ownerConversationId: string, taskId: string) {
      const row = getLedger()?.get(taskId);
      return row?.ownerConversationId === ownerConversationId ? row : undefined;
    },
    prepareRecovery: () => recovery.prepareRecovery(),
    start,
    ready,
    stop,
  };
}
