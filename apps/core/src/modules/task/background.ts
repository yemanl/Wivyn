import { randomBytes, randomUUID } from 'node:crypto';
import { withAbortSignal } from '@earendil-works/chord/context';
import type {
  Conversation,
  ConversationDocToken,
  SettledSubmissionRecord,
  Submission,
  ToolRegistration,
} from '@earendil-works/pi-durable';
import {
  SUBAGENT_LIMITS,
  type AgentRole,
  type AgentStatus,
} from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, type ModuleContext, ModuleError } from '../../runtime/module.js';
import {
  abortPiSubmissionsForRecords as abortPiSubmissions,
  closeSubagentUnlocked,
  createLeaseController,
  createOutboxDeliverer,
  createStatusWaiters,
  resumeSubagentUnlocked,
  withMapLock,
  resolveStalePendingUnlocked,
} from './background-leases.js';
import {
  type SpawnAgentInput,
  type SpawnAgentOutcome,
  spawnSubagent,
  type SubagentState,
} from './background-spawn.js';
import {
  boundSummary,
  renderSubagentReport,
  renderSubagentReportMessage,
} from './helpers.js';
import {
  type SubagentRecord,
  type SubagentSubmissionRecord,
  type TaskBriefingOptions,
  type TasksLedger,
  toVisibleAgentStatus,
  type WorkspaceReport,
} from './ledger.js';
import { createSubagentRecovery } from './recovery.js';
import { recoverFinalizations } from './storage-recovery.js';
import { waitForSubagents } from './wait.js';
import type { TurnWorkspaceManager, WorkspaceFileEdit, WorkspaceLease } from './workspace.js';

const STOP_DRAIN_TIMEOUT_MS = 2_000;
const INTERRUPT_DRAIN_TIMEOUT_MS = 3_000;

function isUnknownConversation(error: unknown): boolean {
  return error instanceof ModuleError && error.code === 'unknown_conversation';
}

export { boundSummary, renderSubagentReport };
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
    role: AgentRole,
    parentPlanning: boolean,
    offered: readonly ToolRegistration[],
  ) => ToolRegistration[];
  minWaitTimeoutMs?: number | undefined;
  interruptDrainTimeoutMs?: number | undefined;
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
  const statusWaiters = createStatusWaiters();
  const inFlightReconciles = new Set<Promise<void>>();

  let stopController = new AbortController();
  let stopped = false;
  let unsubscribeRecovered: (() => void) | undefined;

  const modelsReady = () => !ctx.has('models') || ctx.use('models').readiness() === 'ready';

  const outbox = createOutboxDeliverer({
    ctx,
    getLedger,
    isStopped: () => stopped,
    modelsReady,
  });

  const leases = createLeaseController({
    ctx,
    getLedger,
    subagentDoc,
    workspaces,
    activeLeases,
    childMounts,
  });

  async function finalizeLayerFSForTurn(
    row: SubagentRecord,
    effectiveParentRequestId: string | null,
  ): Promise<WorkspaceReport | null> {
    const lease = activeLeases.get(row.id);
    if (!lease && row.workspaceProjectCwd && row.role !== 'explorer') throw new Error('Missing workspace lease');
    if (!lease) return null;
    const ledger = getLedger();
    const stagedBranchId = `${lease.branch}-t${row.turnCount}-${randomBytes(2).toString('hex')}`;
    const applied = await lease.finalize(
      async (edits, opts) => {
        const entry = await leases.latestParentEntryId(row.ownerConversationId);
        if (!ledger || stopped) throw new Error('Subagent storage unavailable');
        ledger.beginFinalization(row, effectiveParentRequestId, lease.projectCwd, entry, edits);
        await applyHostEdits(row.ownerConversationId, effectiveParentRequestId, lease.projectCwd, edits, opts);
      },
      {
        dryRun: row.mode === 'dry_run',
        label: row.nickname ?? row.description,
        stagedBranchId,
        onStage: payload => {
          ledger?.insertStagedBranch({
            branch: payload.branch,
            agentId: row.id,
            ownerConversationId: row.ownerConversationId,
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


  const withOwnerLock = <T>(ownerId: string, fn: () => Promise<T>) => withMapLock(ownerLocks, ownerId, fn);
  const withAgentLock = <T>(agentId: string, fn: () => Promise<T>) => withMapLock(agentLocks, agentId, fn);

  async function drainAgentLocks(): Promise<void> {
    while (agentLocks.size > 0 || ownerLocks.size > 0) {
      await Promise.allSettled([...agentLocks.values(), ...ownerLocks.values()]);
    }
  }

  const notifyStatusChange = statusWaiters.notify;
  const subscribeStatus = statusWaiters.subscribe;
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

    const next = ledger.getPendingSubmittingSubmission(agentId) ?? ledger.listPendingQueuedSubmissions(agentId)[0];
    if (!next) return false;
    const reserved = ledger.promoteSubmission(agentId, next.submissionId);
    const handle = await ctx.harness().conversation(current.childNativeId as Conversation['id'], BACKGROUND_CONTEXT);
    if (!handle) {
      await failTurnWithCleanupUnlocked({
        agentId, current: reserved, turnNumber: reserved.turnCount,
        childConversationId: current.childConversationId, childRequestId: next.submissionId,
        errorText: 'Child conversation unavailable',
      });
      return false;
    }
    return (await executeRecordedSubmissionUnlocked(reserved, next, handle)).ok;
  }

  async function failTurnWithCleanupUnlocked(params: {
    agentId: string;
    current: SubagentRecord;
    turnNumber: number;
    childConversationId: string;
    childRequestId: string;
    errorText: string;
    discardLease?: boolean;
  }): Promise<void> {
    const { agentId, current, turnNumber, childConversationId, childRequestId, errorText } = params;
    try {
      if (ctx.has('processes')) await ctx.use('processes').killForChild(childConversationId);
      if (params.discardLease) {
        await leases.releaseLeaseFor(agentId, current.childNativeId as Conversation['id'] | null, current);
      } else {
        await leases.resetToCheckpoint(current);
      }
    } catch {
      getLedger()?.setCleanupPending(agentId);
    }
    if (stopped) return;
    const ledger = getLedger();
    if (!ledger) return;
    const aborted = ledger.abortQueuedSubmissions(agentId, { reason: 'preceding_turn_failed', excludeSubmissionId: childRequestId });
    await abortPiSubmissionsForRecords(childConversationId, aborted);
    const rendered = renderSubagentReportMessage({
      id: current.id,
      status: 'errored',
      role: current.role,
      nickname: current.nickname,
      description: current.description,
      error: errorText,
    });
    if (
      ledger.failTurnAndEnqueueReport({
        agentId,
        submissionId: childRequestId,
        turnNumber,
        error: errorText,
        renderedReport: rendered,
      })
    ) {
      notifyStatusChange(agentId);
      await outbox.deliverPending(agentId);
    }
  }

  async function clearUnsubmittedRedirectUnlocked(
    ledger: TasksLedger,
    current: SubagentRecord,
    reason: string,
  ): Promise<SubagentRecord | undefined> {
    const redirectId = current.redirectSubmissionId;
    if (!redirectId) return current;
    if (redirectId === current.childRequestId) return undefined;
    let inPi: Submission | undefined;
    if (current.childConversationId) {
      try {
        inPi = await conversations().submission(current.childConversationId, redirectId);
      } catch (error) {
        // Only a confirmed-missing conversation proves the redirect was never admitted.
        if (!isUnknownConversation(error)) return undefined;
      }
    }
    if (inPi) return undefined;
    ledger.settleRedirectSubmission(current.id, redirectId, 'aborted', { error: reason });
    const updated = ledger.get(current.id);
    return updated && updated.status !== 'shutdown' ? updated : undefined;
  }

  async function finalizeFromSubmissionUnlocked(
    agentId: string,
    turnNumber: number,
    childConversationId: string,
    childRequestId: string,
    outcome: SettledSubmissionRecord,
  ): Promise<void> {
    const turnKey = `${agentId}:${turnNumber}`;
    if (interruptedTurns.delete(turnKey)) return;

    const ledger = getLedger();
    if (!ledger || stopped) return;
    let current = ledger.get(agentId);
    if (!current || current.status === 'shutdown') return;
    if (current.turnCount !== turnNumber) return;
    if (current.status !== 'pending_init' && current.status !== 'running') return;
    if (current.redirectSubmissionId) {
      current = await clearUnsubmittedRedirectUnlocked(ledger, current, 'redirect_aborted_on_turn_end');
      if (!current || stopped || current.turnCount !== turnNumber) return;
    }

    if (outcome.status !== 'done') {
      await failTurnWithCleanupUnlocked({
        agentId,
        current,
        turnNumber,
        childConversationId,
        childRequestId,
        errorText: `The subagent stopped without an answer (${outcome.reason}).`,

      });
      return;
    }

    const childResult = await conversations().requestResult(childConversationId, childRequestId);
    if (stopped) return;
    if (childResult.status !== 'answered') {
      const detail = childResult.truncation ? `length_${childResult.truncation}` : childResult.status;
      await failTurnWithCleanupUnlocked({
        agentId,
        current,
        turnNumber,
        childConversationId,
        childRequestId,
        errorText: `The subagent stopped without an answer (${detail}).`,
      });
      return;
    }

    const subRecord = ledger.getSubmission(agentId, childRequestId);
    const effectiveParentRequestId = subRecord?.parentRequestId ?? current.parentRequestId;

    let workspaceReport: WorkspaceReport | null = null;
    try {
      workspaceReport = await finalizeLayerFSForTurn(current, effectiveParentRequestId);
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
        errorText: `LayerFS workspace finalization failed: ${message}`,
      });
      return;
    }

    if (stopped) return;
    const postFinalizeLedger = getLedger();
    if (!postFinalizeLedger) return;

    const answer =
      childResult.finalAnswer || childResult.reply || 'The subagent finished without an answer.';
    const renderedReport = renderSubagentReportMessage({
      id: current.id,
      status: 'completed',
      role: current.role,
      nickname: current.nickname,
      description: current.description,
      answer,
      workspaceReport,
    });

    const hasNextQueued = postFinalizeLedger.listPendingQueuedSubmissions(agentId).length > 0;
    const settled = postFinalizeLedger.completeTurnAndEnqueueReport({
      agentId,
      submissionId: childRequestId,
      turnNumber,
      lastAgentMessage: answer,
      resultSummary: boundSummary(answer),
      workspaceReport,
      renderedReport,
      keepRunning: hasNextQueued,
    });
    if (!settled) return;

    if (hasNextQueued) {
      await outbox.deliverPending(agentId);
      await launchNextQueuedSubmissionUnlocked(agentId);
      return;
    }

    notifyStatusChange(agentId);
    await outbox.deliverPending(agentId);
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
        await withAgentLock(agentId, async () => {
          if (interruptedTurns.delete(watchKey)) return;
          const ledger = getLedger();
          if (!ledger || stopped) return;
          let current = ledger.get(agentId);
          if (!current || current.turnCount !== turnNumber) return;
          if (current.status !== 'pending_init' && current.status !== 'running') return;
          if (current.redirectSubmissionId) {
            current = await clearUnsubmittedRedirectUnlocked(ledger, current, 'redirect_aborted_on_turn_end');
            if (!current || stopped || current.turnCount !== turnNumber) return;
          }
          const message = error instanceof Error ? error.message : String(error);
          await failTurnWithCleanupUnlocked({
            agentId,
            current,
            turnNumber,
            childConversationId,
            childRequestId,
            errorText: message,
          });
        });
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
        notifyStatusChange,
        releaseLeaseFor: leases.releaseLeaseFor,
        deliverPendingOutbox: outbox.deliverPending,
        watchSubmission,
      },
      input,
    );
  }

  async function abortAndDrainActiveTurnUnlocked(
    row: SubagentRecord,
    handle: Conversation,
  ): Promise<void> {
    const watchKey = `${row.id}:${row.turnCount}`;
    const activeSub =
      activeSubmissions.get(watchKey) ??
      (await conversations().submission(row.childConversationId!, row.childRequestId));
    if (activeSub) {
      const state = await activeSub.status(BACKGROUND_CONTEXT);
      if (state.status !== 'done' && state.status !== 'unanswered') {
        await handle.abort(BACKGROUND_CONTEXT);
        const signal = AbortSignal.any([
          stopController.signal,
          AbortSignal.timeout(interruptDrainTimeoutMs),
        ]);
        try {
          await activeSub.wait(withAbortSignal(signal, BACKGROUND_CONTEXT));
        } catch (error) {
          if (!stopped && !stopController.signal.aborted && !activeWatchers.has(watchKey)) {
            watchSubmission(row.id, row.turnCount, row.childConversationId!, row.childRequestId, activeSub);
          }
          throw error;
        }
      }
    }

    if (row.childConversationId && ctx.has('processes')) {
      await ctx.use('processes').killForChild(row.childConversationId);
    }
  }

  async function executeRecordedSubmissionUnlocked(
    row: SubagentRecord,
    sub: SubagentSubmissionRecord,
    handle: Conversation,
  ): Promise<{ ok: true; submissionId: string } | { ok: false; error: string }> {
    const ledger = getLedger();
    if (!ledger) return { ok: false, error: 'Subagent ledger is not open.' };
    if (!row.childConversationId) {
      return { ok: false, error: `Agent \`${row.id}\` conversation is not initialized.` };
    }

    let accepted = false;
    let launching = row.childRequestId === sub.submissionId && row.status === 'running';
    let submission: Submission | undefined;
    try {
      submission = await conversations().submission(row.childConversationId, sub.submissionId);
      accepted = Boolean(submission);
      // A pending redirect with the old child request still selected is a durable abort obligation.
      if (sub.kind === 'interrupt' && row.childRequestId !== sub.submissionId && !submission) {
        await abortAndDrainActiveTurnUnlocked(row, handle);
        ledger.markInterrupted(row.id);
        await leases.resetToCheckpoint(row);
      } else if (!submission && (row.status === 'errored' || row.status === 'interrupted')) {
        await leases.resetToCheckpoint(row);
      }
      const reserved = ledger.promoteSubmission(row.id, sub.submissionId);
      launching = true;
      if (!submission) {
        await leases.ensureLiveLeaseForResume(reserved);
        await conversations().appendChildRequest(row.childConversationId, {
          requestId: sub.submissionId,
          message: sub.message,
        });
        submission = await handle.submit(
          { type: 'input', content: sub.message, requestId: sub.submissionId },
          BACKGROUND_CONTEXT,
        );
      }

      accepted = true;
      const postLedger = getLedger();
      if (!postLedger || stopped) return { ok: true, submissionId: sub.submissionId };
      postLedger.markSubmissionPiSubmitted(row.id, sub.submissionId);
      const updated = postLedger.activateSubmission(row.id, sub.submissionId, {
        fromRunning: sub.kind === 'interrupt',
      });
      if (!updated) return { ok: false, error: `Agent \`${row.id}\` could not activate submission.` };

      const statusRecord = await submission.status(BACKGROUND_CONTEXT);
      if (statusRecord.status === 'done' || statusRecord.status === 'unanswered') {
        await finalizeFromSubmissionUnlocked(
          row.id,
          updated.turnCount,
          row.childConversationId,
          sub.submissionId,
          statusRecord,
        );
      } else {
        watchSubmission(
          row.id,
          updated.turnCount,
          row.childConversationId,
          sub.submissionId,
          submission,
        );
      }
      return { ok: true, submissionId: sub.submissionId };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (!stopped) {
        const current = ledger.get(row.id);
        if (launching && !accepted && current) {
          let existing: Submission | undefined;
          let lookupIndeterminate = false;
          try {
            existing = await conversations().submission(row.childConversationId, sub.submissionId);
          } catch (lookupError) {
            if (!isUnknownConversation(lookupError)) lookupIndeterminate = true;
          }
          if (lookupIndeterminate) {
            // Admission uncertain: keep pending for reconciliation rather than cleaning up a possibly running turn.
            return { ok: false, error: msg };
          }
          if (existing) {
            ledger.markSubmissionPiSubmitted(row.id, sub.submissionId);
            ledger.activateSubmission(row.id, sub.submissionId, { fromRunning: sub.kind === 'interrupt' });
            watchSubmission(row.id, current.turnCount, row.childConversationId, sub.submissionId, existing);
            return { ok: true, submissionId: sub.submissionId };
          }
          await failTurnWithCleanupUnlocked({
            agentId: row.id,
            current,
            turnNumber: current.turnCount,
            childConversationId: row.childConversationId,
            childRequestId: sub.submissionId,
            errorText: msg,
          });
        } else if (!launching && !accepted && current) {
          const stillActiveTurn = current.status === 'running' || current.status === 'pending_init';
          if (!stillActiveTurn || isUnknownConversation(error)) {
            ledger.settleRedirectSubmission(row.id, sub.submissionId, 'failed', { error: msg });
            if (stillActiveTurn) {
              await failTurnWithCleanupUnlocked({
                agentId: row.id,
                current,
                turnNumber: current.turnCount,
                childConversationId: row.childConversationId,
                childRequestId: current.childRequestId,
                errorText: msg,
              });
            }
          }
        } else if (accepted && submission && current && current.childRequestId === sub.submissionId) {
          watchSubmission(row.id, current.turnCount, row.childConversationId, sub.submissionId, submission);
        }
      }
      return { ok: false, error: msg };
    }
  }

  async function sendInput(params: {
    ownerConversationId: string;
    target: string;
    message: string;
    interrupt: boolean;
    parentPlanning: boolean;
    parentRequestId?: string | null | undefined;
    submissionId?: string | undefined;
  }): Promise<{ ok: true; submissionId: string } | { ok: false; error: string }> {
    const initial = getLedger()?.get(params.target);
    if (!initial || initial.ownerConversationId !== params.ownerConversationId) {
      return { ok: false, error: `Agent \`${params.target}\` not found.` };
    }

    return withAgentLock(params.target, async () => {
      const ledger = getLedger();
      if (!ledger) return { ok: false, error: 'Subagent ledger is not open.' };
      let row = ledger.get(params.target);
      if (!row || row.ownerConversationId !== params.ownerConversationId) {
        return { ok: false, error: `Agent \`${params.target}\` not found.` };
      }

      const submissionId = params.submissionId ?? randomUUID();
      if (row.cleanupPending) return { ok: false, error: 'Agent cleanup is pending.' };
      // Replay a durable interrupt redirect left by recovery before admitting fresh input.
      if (row.status === 'interrupted' && row.redirectSubmissionId && row.redirectSubmissionId !== submissionId &&
          row.childConversationId && row.childNativeId !== null) {
        const redirectSub = ledger.getSubmission(row.id, row.redirectSubmissionId);
        if (redirectSub && (redirectSub.status === 'submitting' || redirectSub.status === 'queued')) {
          const redirectHandle = await ctx.harness().conversation(row.childNativeId as Conversation['id'], BACKGROUND_CONTEXT);
          if (redirectHandle) await executeRecordedSubmissionUnlocked(row, redirectSub, redirectHandle);
          const refreshed = ledger.get(row.id);
          if (!refreshed) return { ok: false, error: `Agent \`${params.target}\` not found.` };
          row = refreshed;
        }
      }
      const resolved = await resolveStalePendingUnlocked(
        {
          conversations: conversations(),
          watchSubmission,
          finalizeFromSubmission: finalizeFromSubmissionUnlocked,
        },
        ledger,
        row,
        submissionId,
      );
      if (!resolved.ok) return resolved;
      row = resolved.row;
      if (row.cleanupPending) return { ok: false, error: 'Agent cleanup is pending.' };
      const existingSub = ledger.getSubmission(row.id, submissionId);
      if (existingSub) {
        if (
          existingSub.status === 'queued' ||
          existingSub.status === 'active' ||
          existingSub.status === 'completed'
        ) {
          return { ok: true, submissionId };
        }
        if (existingSub.status === 'failed' || existingSub.status === 'aborted') {
          return {
            ok: false,
            error: existingSub.error ?? `Submission \`${submissionId}\` was ${existingSub.status}.`,
          };
        }
        if (row.status === 'shutdown' || !row.childConversationId || row.childNativeId === null) {
          return { ok: false, error: `Agent \`${params.target}\` is no longer available.` };
        }
        const replayHandle = await ctx
          .harness()
          .conversation(row.childNativeId as Conversation['id'], BACKGROUND_CONTEXT);
        if (!replayHandle) {
          return { ok: false, error: `Agent \`${params.target}\` conversation is unavailable.` };
        }
        return executeRecordedSubmissionUnlocked(row, existingSub, replayHandle);
      }

      if (row.status === 'shutdown') {
        return {
          ok: false,
          error: `Agent \`${params.target}\` is shutdown. Call \`resume_agent({ id: "${params.target}" })\` first.`,
        };
      }
      if (params.parentPlanning && row.role !== 'explorer') {
        return {
          ok: false,
          error:
            'Not while planning: cannot send input to non-explorer subagents until the owner starts your plan.',
        };
      }
      if (!row.childConversationId || row.childNativeId === null) {
        return { ok: false, error: `Agent \`${params.target}\` conversation is not initialized.` };
      }

      const handle = await ctx
        .harness()
        .conversation(row.childNativeId as Conversation['id'], BACKGROUND_CONTEXT);
      if (!handle) {
        return { ok: false, error: `Agent \`${params.target}\` conversation is unavailable.` };
      }

      const effectiveParentRequestId =
        params.parentRequestId !== undefined ? params.parentRequestId : row.parentRequestId;

      if (row.status === 'running' || row.status === 'pending_init') {
        if (!params.interrupt) {
          ledger.enqueueSubmission({
            agentId: row.id,
            submissionId,
            parentRequestId: effectiveParentRequestId,
            message: params.message,
            kind: 'follow_up',
            status: 'queued',
          });
          return { ok: true, submissionId };
        }

        const { record: subRecord } = ledger.enqueueSubmission({
          agentId: row.id,
          submissionId,
          parentRequestId: effectiveParentRequestId,
          message: params.message,
          kind: 'interrupt',
          status: 'submitting',
        });
        const abortedQueued = ledger.abortQueuedSubmissions(row.id, {
          excludeSubmissionId: submissionId,
          reason: 'interrupted_by_redirect',
        });
        await abortPiSubmissionsForRecords(row.childConversationId, abortedQueued);
        return executeRecordedSubmissionUnlocked(row, subRecord, handle);
      }

      const { record: subRecord } = ledger.enqueueSubmission({
        agentId: row.id,
        submissionId,
        parentRequestId: effectiveParentRequestId,
        message: params.message,
        kind: 'follow_up',
        status: 'submitting',
      });
      return executeRecordedSubmissionUnlocked(row, subRecord, handle);
    });
  }

  function waitAgents(params: {
    ownerConversationId: string;
    targets: readonly string[];
    timeoutMs?: number | undefined;
    abortSignal?: AbortSignal | undefined;
  }) {
    return waitForSubagents({
      getLedger,
      subscribeStatus,
      stopSignal: stopController.signal,
      minWaitTimeoutMs,
      ...params,
    });
  }

  async function closeAgent(
    ownerConversationId: string,
    target: string,
  ): Promise<
    { ok: true; previousStatus: AgentStatus; record: SubagentRecord } | { ok: false; error: string }
  > {
    const initial = getLedger()?.get(target);
    if (!initial || initial.ownerConversationId !== ownerConversationId) {
      return { ok: false, error: `Agent \`${target}\` not found.` };
    }
    return withAgentLock(target, () =>
      closeSubagentUnlocked(
        {
          getLedger,
          isStopped: () => stopped,
          activeWatchers,
          interruptedTurns,
          activeLeases,
          notifyStatusChange,
          abortPiSubmissionsForRecords,
          cleanupShutdownAgentUnlocked: recovery.cleanupShutdownAgentUnlocked,
        },
        ownerConversationId,
        target,
      ),
    );
  }

  async function resumeAgent(params: {
    ownerConversationId: string;
    id: string;
    parentPlanning: boolean;
  }): Promise<{ ok: true; status: AgentStatus } | { ok: false; error: string }> {
    return withOwnerLock(params.ownerConversationId, async () => {
      const ledger = getLedger();
      if (!ledger) return { ok: false, error: 'Subagent ledger is not open.' };
      const row = ledger.get(params.id);
      if (!row || row.ownerConversationId !== params.ownerConversationId) {
        return { ok: false, error: `Agent \`${params.id}\` not found.` };
      }
      if (params.parentPlanning && row.role !== 'explorer') {
        return {
          ok: false,
          error:
            'Not while planning: cannot resume non-explorer subagents until the owner starts your plan.',
        };
      }
      if (row.status !== 'shutdown') {
        return { ok: true, status: toVisibleAgentStatus(ledger, row) };
      }
      return withAgentLock(params.id, () =>
        resumeSubagentUnlocked(
          {
            getLedger,
            activeLeases,
            cleanupShutdownAgentUnlocked: recovery.cleanupShutdownAgentUnlocked,
          },
          params,
        ),
      );
    });
  }

  const recovery = createSubagentRecovery({
    ctx,
    getLedger,
    isStopped: () => stopped,
    stopSignal: () => stopController.signal,
    modelsReady,
    activeLeases,
    withAgentLock,
    releaseLeaseFor: leases.releaseLeaseFor,
    notifyStatusChange,
    deliverPendingOutboxReports: outbox.deliverPending,
    deliverLegacyUnreportedRow: outbox.deliverLegacyUnreportedRow,
    finalizeFromSubmissionUnlocked,
    executeRecordedSubmissionUnlocked,
    launchNextQueuedSubmissionUnlocked,
    abortPiSubmissionsForRecords,
    watchSubmission,
  });

  function launchReconcile(label: string): Promise<void> {
    const run = (async () => {
      await conversations().recovered();
      if (stopped) return;
      await recovery.reconcileAll();
    })().catch(error => {
      if (!stopped) console.error(label, error instanceof Error ? error.name : 'Error');
    });
    inFlightReconciles.add(run);
    void run.finally(() => inFlightReconciles.delete(run));
    return run;
  }

  function start(): void {
    stopped = false;
    stopController = new AbortController();
    outbox.resetBackoff();
  }

  function ready(): void {
    unsubscribeRecovered = conversations().onRecovered(() => {
      if (stopped) return;
      outbox.resetBackoff();
      void launchReconcile('subagent post-recovery reconciliation failed');
    });

    if (ctx.has('models')) {
      ctx.use('models').onChange(async () => {
        if (stopped || ctx.use('models').readiness() !== 'ready') return;
        outbox.resetBackoff();
        await launchReconcile('subagent model-ready reconciliation failed');
      });
    }

    void launchReconcile('subagent reconciliation failed');
  }

  async function stop(): Promise<void> {
    stopped = true;
    outbox.clearRetryTimer();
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
    ownerLocks.clear();
    statusWaiters.clear();
    await Promise.allSettled(active.map(async ([id, lease]) => {
      await lease.release();
      getLedger()?.clearWorkspaceRuntime(id);
    }));
  }

  return {
    spawn,
    sendInput,
    waitAgents,
    closeAgent,
    resumeAgent,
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
    async stopTask(ownerConversationId: string, taskId: string) {
      const result = await closeAgent(ownerConversationId, taskId);
      return result.ok ? result.record : undefined;
    },
    prepareRecovery: () => recovery.prepareRecovery(),
    start,
    ready,
    stop,
  };
}
