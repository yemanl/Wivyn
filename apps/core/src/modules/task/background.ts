import { lstat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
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
  abortPiSubmissionsForRecords as abortPiSubmissions,
  closeSubagentUnlocked,
  confirmWithdrawals,
  latestParentEntryId as readLatestParentEntryId,
  withMapLock,
} from './background-control.js';
import {
  createReconcileRetry,
  executeRecordedSubmissionUnlocked as executeSubmissionUnlocked,
  failTurnWithCleanupHelper,
} from './background-execution.js';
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
} from './ledger.js';
import { createMailboxController, createMailboxWaiters } from './mailbox.js';
import { createSubagentRecovery } from './recovery.js';
import {
  cleanupWorktreeSafely,
  createIsolatedWorktree,
  type WorktreeRuntimeOptions,
} from './worktree.js';

const STOP_DRAIN_TIMEOUT_MS = 2_000;
const INTERRUPT_DRAIN_TIMEOUT_MS = 3_000;

export { boundSummary };
export type { SpawnAgentInput, SpawnAgentOutcome, SubagentState };

export type SubagentManagerDeps = {
  ctx: ModuleContext;
  getLedger: () => TasksLedger | undefined;
  subagentDoc: ConversationDocToken<SubagentState>;
  toolsFor: (offered: readonly ToolRegistration[]) => ToolRegistration[];
  minWaitTimeoutMs?: number | undefined;
  coalesceMs?: number | undefined;
  interruptDrainTimeoutMs?: number | undefined;
  reconcileRetryDelays?: readonly number[] | undefined;
  worktreeOptions?: WorktreeRuntimeOptions | undefined;
};

export function createSubagentManager(deps: SubagentManagerDeps) {
  const { ctx, getLedger, subagentDoc, toolsFor } = deps;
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
  const interruptedTurns = new Set<string>();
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

  const latestParentEntryId = (ownerConversationId: string) =>
    readLatestParentEntryId(ctx, ownerConversationId);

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

  async function cleanupWorktreeForAgentUnlocked(
    row: SubagentRecord,
    options?: { readonly allowPromoted?: boolean | undefined },
  ): Promise<string | undefined> {
    if (row.isolation !== 'worktree' || !row.worktreePath) return undefined;
    if (row.promoted && !options?.allowPromoted) return undefined;
    const outcome = await cleanupWorktreeSafely({
      sourceRepoDir: row.sourceRepoDir,
      worktreePath: row.worktreePath,
      baseHead: row.worktreeBaseHead,
      clonedDirs: row.worktreeClonedDirs,
    });
    getLedger()?.setWorktreeStatus(row.id, outcome.action);
    return outcome.notice;
  }

  async function ensureWorktreeReadyUnlocked(
    row: SubagentRecord,
  ): Promise<{ ok: true; row: SubagentRecord } | { ok: false; error: string }> {
    if (row.isolation !== 'worktree') return { ok: true, row };
    if (row.worktreePath) {
      const st = await lstat(row.worktreePath).catch(() => null);
      if (st?.isDirectory()) {
        if (row.worktreeStatus !== 'active') {
          getLedger()?.setWorktreeStatus(row.id, 'active');
        }
        return { ok: true, row: getLedger()?.get(row.id) ?? row };
      }
    }
    if (!row.sourceRepoDir) {
      return {
        ok: false,
        error: `Isolated worktree for \`${row.agentPath}\` cannot be recreated because its source repository path is missing.`,
      };
    }
    let targetDir = row.sourceRepoDir;
    if (row.workingDir && row.worktreePath) {
      const rel = relative(row.worktreePath, row.workingDir);
      if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
        targetDir = join(row.sourceRepoDir, rel);
      }
    }
    try {
      const created = await createIsolatedWorktree({
        moduleDirectory: ctx.directory,
        agentId: row.id,
        targetDir,
        options: deps.worktreeOptions,
      });
      getLedger()?.setWorktreeInfo(row.id, {
        workingDir: created.workingDir,
        sourceRepoDir: created.sourceRepoDir,
        worktreePath: created.worktreePath,
        worktreeBaseHead: created.baseHead,
        worktreeStatus: 'active',
        worktreeClonedDirs: created.clonedDirs,
      });
      return { ok: true, row: getLedger()?.get(row.id) ?? row };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async function launchNextQueuedSubmissionUnlocked(agentId: string): Promise<boolean> {
    const ledger = getLedger();
    if (!ledger || stopped) return false;
    const current = ledger.get(agentId);
    if (!current || current.interruptPending || current.status === 'shutdown') return false;
    if (!current.childConversationId || current.childNativeId === null) return false;

    const next =
      ledger.getPendingSubmittingSubmission(agentId) ??
      ledger.listPendingQueuedSubmissions(agentId)[0];
    if (!next) return false;
    if (current.isolation === 'worktree') {
      const wtReady = await ensureWorktreeReadyUnlocked(current);
      if (!wtReady.ok) {
        await failTurnWithCleanupUnlocked({
          agentId,
          current,
          turnNumber: current.turnCount,
          childConversationId: current.childConversationId,
          childRequestId: next.submissionId,
          errorText: wtReady.error,
        });
        return false;
      }
    }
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
  }): Promise<void> {
    return failTurnWithCleanupHelper(
      {
        ctx,
        getLedger,
        isStopped: () => stopped,
        abortPiSubmissionsForRecords,
        notifyMailbox: mailboxWaiters.notify,
        scheduleParentWake: mailbox.scheduleParentWake,
        cleanupWorktreeForAgentUnlocked,
      },
      { ...params, origins: getLedger()?.turnOrigins(params.agentId, params.turnNumber) ?? [] },
    );
  }

  async function prepareTurnFinalizationUnlocked(
    agentId: string,
    turnNumber: number,
  ): Promise<
    | { readonly status: 'ready'; readonly row: SubagentRecord; readonly ledger: TasksLedger }
    | { readonly status: 'skip' }
  > {
    const turnKey = `${agentId}:${turnNumber}`;
    if (interruptedTurns.delete(turnKey)) {
      return { status: 'skip' };
    }
    const ledger = getLedger();
    if (!ledger || stopped) return { status: 'skip' };
    const current = ledger.get(agentId);
    if (!current || current.status === 'shutdown' || current.turnCount !== turnNumber) {
      return { status: 'skip' };
    }
    // While an explicit interrupt obligation is pending, never let the turn watcher
    // clear `interrupt_pending` or free the slot before killForChild finishes.
    if (current.interruptPending) {
      return { status: 'skip' };
    }
    if (current.status !== 'pending_init' && current.status !== 'running') {
      return { status: 'skip' };
    }
    return { status: 'ready', row: current, ledger };
  }

  async function reconcileJoined(
    current: SubagentRecord,
    ledger: TasksLedger,
    conversationId: string,
    failed: boolean,
    outcome: SettledSubmissionRecord,
  ): Promise<{ readonly ok: true; readonly lastJoinedId?: string | undefined } | { readonly ok: false }> {
    try {
      for (const queued of ledger.listPendingQueuedSubmissions(current.id)) {
        // A crash can lose the ACK after Pi admission. Only placement in THIS finalized run proves consumption.
        const sub = await conversations().submission(conversationId, queued.submissionId);
        if (!sub && !queued.piSubmitted) continue;
        let state = await sub?.status(BACKGROUND_CONTEXT);
        if (failed && sub && state?.status === 'queued') {
          await sub.abort(BACKGROUND_CONTEXT);
          state = await sub.status(BACKGROUND_CONTEXT);
        }
        if (!state) {
          scheduleReconcileRetry();
          return { ok: false };
        }
        if (stopped) return { ok: false };
        if (state.status === 'queued' || state.status === 'placed') {
          if (failed) {
            scheduleReconcileRetry();
            return { ok: false };
          }
          // `outcome` is already settled, so a `queued` or `placed` submission belongs to a
          // subsequent independent run, never Turn 1 — defer it cleanly to the next turn.
          ledger.deferQueuedSubmission(current.id, queued.submissionId);
          continue;
        }
        if (state.entry === undefined) {
          ledger.abortQueuedSubmission(current.id, queued.submissionId);
          continue;
        }
        if (state.type !== 'write') {
          const joinedCurrentRun =
            outcome.status === 'done'
              ? state.status === 'done' && state.answer === outcome.answer
              : state.status === 'unanswered';
          if (!joinedCurrentRun) {
            // Settled as an independent subsequent run; preserve its own result/failure for the next turn.
            ledger.deferQueuedSubmission(current.id, queued.submissionId, true);
            continue;
          }
        }
        const batch = ledger.getMailboxBatchBySubmission(queued.submissionId);
        if (batch) ledger.acknowledgeMailboxBatch(batch.batchId);
        ledger.settleSubmission(
          current.id,
          queued.submissionId,
          failed && state.type !== 'write' ? 'failed' : 'completed',
          { turnNumber: current.turnCount },
        );
      }
      // Settlement may predate this process. Passive writes also settle as completed,
      // so check the durable Pi record before selecting the last joined input.
      if (!failed) {
        for (const id of ledger.completedFollowups(current.id, current.turnCount)) {
          if (id === current.childRequestId) continue;
          const sub = await conversations().submission(conversationId, id);
          const state = await sub?.status(BACKGROUND_CONTEXT);
          if (!state || state.status !== 'done') {
            scheduleReconcileRetry();
            return { ok: false };
          }
          if (state.type !== 'write') return { ok: true, lastJoinedId: id };
        }
      }
      return stopped ? { ok: false } : { ok: true };
    } catch {
      scheduleReconcileRetry();
      return { ok: false };
    }
  }

  async function finalizeFromSubmissionUnlocked(
    agentId: string,
    turnNumber: number,
    childConversationId: string,
    childRequestId: string,
    outcome: SettledSubmissionRecord,
  ): Promise<'resolved' | 'skipped' | 'indeterminate'> {
    const prep = await prepareTurnFinalizationUnlocked(agentId, turnNumber);
    if (prep.status !== 'ready') {
      return 'skipped';
    }
    const { row: current, ledger } = prep;

    const childResult = outcome.status === 'done'
      ? await conversations().requestResult(childConversationId, childRequestId).catch(() => undefined)
      : undefined;
    if (stopped) return 'resolved';
    if (outcome.status === 'done' && (!childResult || childResult.status === 'pending')) {
      scheduleReconcileRetry();
      return 'indeterminate';
    }
    if ((outcome.status === 'unanswered' && outcome.reason === 'aborted') || childResult?.status === 'cancelled') {
      try {
        if (ctx.has('processes')) await ctx.use('processes').killForChild(childConversationId);
        const placedSubmissionIds = await confirmWithdrawals(
          ctx,
          childConversationId,
          ledger.unsettledSubmissions(agentId),
        );
        if (outcome.entry !== undefined && !placedSubmissionIds.includes(childRequestId)) {
          placedSubmissionIds.push(childRequestId);
        }
        if (stopped) return 'resolved';
        ledger.markInterrupted(agentId, { placedSubmissionIds });
        await cleanupWorktreeForAgentUnlocked(ledger.get(agentId) ?? current).catch(() => {});
        return 'resolved';
      } catch {
        scheduleReconcileRetry();
        return 'indeterminate';
      }
    }
    const failed = childResult?.status !== 'answered';
    const joined = await reconcileJoined(current, ledger, childConversationId, failed, outcome);
    if (!joined.ok) return 'indeterminate';
    if (!childResult || failed) {
      const detail = childResult?.truncation ? `length_${childResult.truncation}` : childResult?.status ?? outcome.reason;
      await failTurnWithCleanupUnlocked({
        agentId, current, turnNumber, childConversationId, childRequestId,
        errorText: `The subagent stopped without an answer (${detail}).`,
      });
      if (!stopped && ledger.getPendingSubmittingSubmission(agentId)) {
        await launchNextQueuedSubmissionUnlocked(agentId);
      }
      return 'resolved';
    }
    const origins = ledger.turnOrigins(agentId, turnNumber);
    const effectiveParentRequestId = origins.at(-1) ?? current.parentRequestId;

    // When a busy steer joined this turn, the final assistant reply follows the last joined
    // user input rather than `childRequestId`, so read that joined request's result first.
    const { lastJoinedId } = joined;
    const joinedResult = lastJoinedId
      ? await conversations().requestResult(childConversationId, lastJoinedId).catch(() => undefined)
      : childResult;
    if (!joinedResult || joinedResult.status !== 'answered') {
      scheduleReconcileRetry();
      return 'indeterminate';
    }

    if (stopped) return 'resolved';
    // Drain child jobs before publishing completion or launching another turn on this child.
    if (ctx.has('processes')) await ctx.use('processes').killForChild(childConversationId);
    if (stopped) return 'resolved';
    const postFinalizeLedger = getLedger();
    if (!postFinalizeLedger) return 'resolved';

    const answer =
      (joinedResult.finalAnswer?.trim() ? joinedResult.finalAnswer : undefined) ||
      (joinedResult.reply?.trim() ? joinedResult.reply : undefined) ||
      'The subagent finished without an answer.';
    const hasNextQueued = postFinalizeLedger.listPendingQueuedSubmissions(agentId).length > 0;
    const worktreeNotice = !hasNextQueued
      ? await cleanupWorktreeForAgentUnlocked(postFinalizeLedger.get(agentId) ?? current).catch(
          () => undefined,
        )
      : undefined;
    const mailboxMessageId = deterministicUuidV5(`final:${current.id}:${turnNumber}`);
    const baseMailboxBody = buildFinalAnswerPayload({
      status: 'completed',
      answer,
    });
    const mailboxBody = worktreeNotice ? `${baseMailboxBody}\n\n${worktreeNotice}` : baseMailboxBody;
    const provenanceJson = JSON.stringify({
      taskId: current.id,
      status: 'finished',
      kind: 'subagent',
      description: current.description,
      senderPath: current.agentPath,
      recipientPath: current.parentAgentPath,
      messageKind: 'FINAL_ANSWER',
      originRequestId: effectiveParentRequestId,
      originRequestIds: origins,
      subagentTurnNumber: turnNumber,
    });

    const settled = postFinalizeLedger.completeTurnAndEnqueueMailbox({
      agentId,
      submissionId: childRequestId,
      turnNumber,
      lastAgentMessage: answer,
      resultSummary: boundSummary(answer),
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
      } catch {
        // A failed wait or lookup says nothing about the durable run outcome.
        if (!stopped) scheduleReconcileRetry();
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
        toolsFor,
        withOwnerLock,
        withAgentLock,
        notifyDispatch,
        notifyMailbox: mailboxWaiters.notify,
        scheduleParentWake: mailbox.scheduleParentWake,
        watchSubmission,
        worktreeOptions: deps.worktreeOptions,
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
    withAgentLock,
    notifyMailbox: mailboxWaiters.notify,
    flushAllPendingParentWakes: mailbox.flushAllPendingParentWakes,
    finalizeFromSubmissionUnlocked,
    launchNextQueuedSubmissionUnlocked,
    abortPiSubmissionsForRecords,
    watchSubmission,
    cleanupWorktreeForAgentUnlocked,
    worktreeOptions: deps.worktreeOptions,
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
    mailboxWaiters,
    mailbox,
    withOwnerLock,
    withAgentLock,
    abortPiSubmissionsForRecords,
    scheduleReconcileRetry,
    watchSubmission,
    finalizeFromSubmissionUnlocked,
    executeRecordedSubmissionUnlocked,
    ensureWorktreeReadyUnlocked,
    cleanupWorktreeForAgentUnlocked,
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
    activeSubmissions.clear();
    activeWatchers.clear();
    interruptedTurns.clear();
    ownerLocks.clear();
    mailboxWaiters.clear();
  }

  async function cleanupWorktreesForOwner(ownerConversationId: string): Promise<void> {
    const ledger = getLedger();
    if (!ledger || stopped) return;
    const targets = ledger
      .listByTree(ownerConversationId)
      .filter(row => row.isolation === 'worktree' && row.worktreePath && row.worktreeStatus !== 'cleaned');
    for (const row of targets) {
      await withAgentLock(row.id, async () => {
        const current = getLedger()?.get(row.id);
        if (!current || current.isolation !== 'worktree' || !current.worktreePath) return;
        await cleanupWorktreeForAgentUnlocked(current, { allowPromoted: true }).catch(() => {});
      });
    }
  }

  async function cleanupWorktreeForTask(taskId: string): Promise<void> {
    const ledger = getLedger();
    if (!ledger || stopped) return;
    await withAgentLock(taskId, async () => {
      const current = getLedger()?.get(taskId);
      if (!current || current.isolation !== 'worktree' || !current.worktreePath) return;
      await cleanupWorktreeForAgentUnlocked(current, { allowPromoted: true }).catch(() => {});
    });
  }

  return {
    spawn,
    sendMessage: messaging.sendMessage,
    followupTask: messaging.followupTask,
    waitMailbox: messaging.waitMailbox,
    interruptAgent: messaging.interruptAgent,
    listAgents: messaging.listAgents,
    stopTask,
    cleanupWorktreesForOwner,
    cleanupWorktreeForTask,
    onParentRunEnd,
    drainMailboxToActiveConversation: mailbox.drainMailboxToActiveConversation,
    latestParentEntryId,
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
