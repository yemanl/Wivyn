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
import { BACKGROUND_CONTEXT, type ModuleContext } from '../../runtime/module.js';
import {
  closeSubagentUnlocked,
  createLeaseController,
  createOutboxDeliverer,
  resumeSubagentUnlocked,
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
  toAgentStatus,
  type WorkspaceReport,
} from './ledger.js';
import { createSubagentRecovery } from './recovery.js';
import { waitForSubagents } from './wait.js';
import type { TurnWorkspaceManager, WorkspaceFileEdit, WorkspaceLease } from './workspace.js';

const STOP_DRAIN_TIMEOUT_MS = 2_000;
const INTERRUPT_DRAIN_TIMEOUT_MS = 3_000;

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
};

export function createSubagentManager(deps: SubagentManagerDeps) {
  const { ctx, getLedger, subagentDoc, workspaces, childMounts, applyHostEdits, toolsFor } = deps;
  const minWaitTimeoutMs = deps.minWaitTimeoutMs ?? SUBAGENT_LIMITS.minWaitTimeoutMs;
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
  const statusWaiters = new Map<string, Set<() => void>>();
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
    if (!lease) return null;
    const ledger = getLedger();
    const stagedBranchId = `${lease.branch}-t${row.turnCount}-${randomBytes(2).toString('hex')}`;
    const applied = await lease.finalize(
      (edits, opts) =>
        applyHostEdits(
          row.ownerConversationId,
          effectiveParentRequestId,
          lease.projectCwd,
          edits,
          opts,
        ),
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
    ledger?.recordMergeEvent({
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

  async function withMapLock<T>(
    map: Map<string, Promise<unknown>>,
    key: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const prev = map.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const current = prev.then(() => gate);
    map.set(key, current);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (map.get(key) === current) map.delete(key);
    }
  }

  const withOwnerLock = <T>(ownerId: string, fn: () => Promise<T>) => withMapLock(ownerLocks, ownerId, fn);
  const withAgentLock = <T>(agentId: string, fn: () => Promise<T>) => withMapLock(agentLocks, agentId, fn);

  async function drainAgentLocks(): Promise<void> {
    while (agentLocks.size > 0 || ownerLocks.size > 0) {
      await Promise.allSettled([...agentLocks.values(), ...ownerLocks.values()]);
    }
  }

  function notifyStatusChange(agentId: string): void {
    const waiters = statusWaiters.get(agentId);
    if (!waiters || waiters.size === 0) return;
    for (const wake of [...waiters]) {
      try {
        wake();
      } catch {
        /* ignore waiter callback errors */
      }
    }
  }

  function subscribeStatus(agentId: string, onChange: () => void): () => void {
    let set = statusWaiters.get(agentId);
    if (!set) {
      set = new Set();
      statusWaiters.set(agentId, set);
    }
    set.add(onChange);
    return () => {
      const existing = statusWaiters.get(agentId);
      if (!existing) return;
      existing.delete(onChange);
      if (existing.size === 0) statusWaiters.delete(agentId);
    };
  }

  async function abortPiSubmissionsForRecords(
    childConversationId: string | null,
    records: readonly SubagentSubmissionRecord[],
  ): Promise<void> {
    if (!childConversationId) return;
    for (const rec of records) {
      if (!rec.piSubmitted) continue;
      const sub = await conversations()
        .submission(childConversationId, rec.submissionId)
        .catch(() => undefined);
      await sub?.abort(BACKGROUND_CONTEXT).catch(() => {});
    }
  }

  async function launchNextQueuedSubmissionUnlocked(agentId: string): Promise<boolean> {
    const ledger = getLedger();
    if (!ledger || stopped) return false;
    const current = ledger.get(agentId);
    if (!current || current.status === 'shutdown') return false;
    if (!current.childConversationId || current.childNativeId === null) return false;

    const queued = ledger.listPendingQueuedSubmissions(agentId);
    if (queued.length === 0) return false;
    const next = queued[0]!;

    try {
      const childNativeId = current.childNativeId as Conversation['id'];
      const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT);
      if (!handle) throw new Error(`Agent \`${agentId}\` conversation is unavailable.`);

      ledger.markSubmissionSubmitting(agentId, next.submissionId);
      await leases.ensureLiveLeaseForResume(current);
      await conversations().appendChildRequest(current.childConversationId, {
        requestId: next.submissionId,
        message: next.message,
      });
      const submission = await handle.submit(
        { type: 'input', content: next.message, requestId: next.submissionId },
        BACKGROUND_CONTEXT,
      );
      const postSubmitLedger = getLedger();
      if (!postSubmitLedger || stopped) return true;
      postSubmitLedger.markSubmissionPiSubmitted(agentId, next.submissionId);
      const activated = postSubmitLedger.activateSubmission(agentId, next.submissionId, {
        fromRunning: true,
      });
      if (!activated) return false;
      watchSubmission(
        agentId,
        activated.turnCount,
        current.childConversationId,
        next.submissionId,
        submission,
      );
      return true;
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      const errLedger = getLedger();
      if (errLedger && !stopped) {
        const aborted = errLedger.abortQueuedSubmissions(agentId, {
          excludeSubmissionId: next.submissionId,
          reason: `queued_launch_failed: ${errMsg}`,
        });
        await abortPiSubmissionsForRecords(current.childConversationId, aborted);
        errLedger.settleSubmission(agentId, next.submissionId, 'failed', { error: errMsg });
        const rendered = renderSubagentReportMessage({
          id: current.id,
          status: 'errored',
          role: current.role,
          nickname: current.nickname,
          description: current.description,
          error: errMsg,
        });
        if (
          errLedger.failTurnAndEnqueueReport({
            agentId,
            submissionId: next.submissionId,
            error: errMsg,
            renderedReport: rendered,
            allowFromInterrupted: true,
          })
        ) {
          notifyStatusChange(agentId);
          await outbox.deliverPending(agentId);
        }
      }
      return false;
    }
  }

  async function failTurnWithCleanupUnlocked(params: {
    agentId: string;
    current: SubagentRecord;
    turnNumber: number;
    childConversationId: string;
    childRequestId: string;
    errorText: string;
    killProcesses?: boolean;
  }): Promise<void> {
    const { agentId, current, turnNumber, childConversationId, childRequestId, errorText } = params;
    if (params.killProcesses && ctx.has('processes')) {
      await ctx.use('processes').killForChild(childConversationId).catch(() => {});
    }
    try {
      await leases.resetToCheckpoint(current);
    } catch (resetErr) {
      console.error(
        'subagent failed-turn workspace reset failed',
        agentId,
        resetErr instanceof Error ? resetErr.name : 'Error',
      );
      await leases
        .releaseLeaseFor(agentId, current.childNativeId as Conversation['id'] | null, current)
        .catch(() => {});
    }
    if (stopped) return;
    const ledger = getLedger();
    if (!ledger) return;
    const aborted = ledger.abortQueuedSubmissions(agentId, { reason: 'preceding_turn_failed' });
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
    const current = ledger.get(agentId);
    if (!current || current.status === 'shutdown') return;
    if (current.turnCount !== turnNumber) return;
    if (current.status !== 'pending_init' && current.status !== 'running') return;

    if (outcome.status !== 'done') {
      await failTurnWithCleanupUnlocked({
        agentId,
        current,
        turnNumber,
        childConversationId,
        childRequestId,
        errorText: `The subagent stopped without an answer (${outcome.reason}).`,
        killProcesses: outcome.reason === 'aborted',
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
      await failTurnWithCleanupUnlocked({
        agentId,
        current,
        turnNumber,
        childConversationId,
        childRequestId,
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
          const current = ledger.get(agentId);
          if (!current || current.turnCount !== turnNumber) return;
          if (current.status !== 'pending_init' && current.status !== 'running') return;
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
    const activeSub = activeSubmissions.get(watchKey);
    if (activeWatchers.has(watchKey)) interruptedTurns.add(watchKey);
    await handle.abort(BACKGROUND_CONTEXT);

    if (activeSub) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const drainTimeout = new Promise<void>(resolve => {
        timer = setTimeout(resolve, INTERRUPT_DRAIN_TIMEOUT_MS);
        timer.unref?.();
      });
      try {
        await Promise.race([
          activeSub.wait(withAbortSignal(stopController.signal, BACKGROUND_CONTEXT)).catch(() => {}),
          drainTimeout,
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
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

    try {
      let submission = await conversations()
        .submission(row.childConversationId, sub.submissionId)
        .catch(() => undefined);

      if (!submission) {
        if (sub.kind === 'interrupt') {
          if (row.status === 'running' || row.status === 'pending_init') {
            ledger.markInterrupted(row.id);
            await abortAndDrainActiveTurnUnlocked(row, handle);
          }
          await leases.resetToCheckpoint(row);
        } else if (row.status === 'errored' || row.status === 'interrupted') {
          await leases.resetToCheckpoint(row);
        }

        await leases.ensureLiveLeaseForResume(row);
        await conversations().appendChildRequest(row.childConversationId, {
          requestId: sub.submissionId,
          message: sub.message,
        });
        submission = await handle.submit(
          { type: 'input', content: sub.message, requestId: sub.submissionId },
          BACKGROUND_CONTEXT,
        );
      }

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
      const errLedger = getLedger();
      if (errLedger && !stopped) {
        errLedger.settleSubmission(row.id, sub.submissionId, 'failed', { error: msg });
        errLedger.clearRedirectSubmission(row.id, sub.submissionId);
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
      const row = ledger.get(params.target);
      if (!row || row.ownerConversationId !== params.ownerConversationId) {
        return { ok: false, error: `Agent \`${params.target}\` not found.` };
      }

      const submissionId = params.submissionId ?? randomUUID();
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
        return { ok: true, status: toAgentStatus(row) };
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
    const active = [...activeLeases.values()];
    activeLeases.clear();
    childMounts.clear();
    activeSubmissions.clear();
    activeWatchers.clear();
    interruptedTurns.clear();
    ownerLocks.clear();
    statusWaiters.clear();
    await Promise.allSettled(active.map(lease => lease.release()));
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
