import { withAbortSignal } from '@earendil-works/chord/context';
import type {
  Conversation,
  SettledSubmissionRecord,
  Submission,
} from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT, type ModuleContext, ModuleError } from '../../runtime/module.js';
import { buildFinalAnswerPayload } from './helpers.js';
import {
  deterministicUuidV5,
  type SubagentRecord,
  type SubagentSubmissionRecord,
  type TasksLedger,
} from './ledger.js';

function isUnknownConversation(error: unknown): boolean {
  return error instanceof ModuleError && error.code === 'unknown_conversation';
}

export type PendingFinalization = {
  readonly turnNumber: number;
  readonly childConversationId: string;
  readonly childRequestId: string;
  readonly outcome?: SettledSubmissionRecord | undefined;
  readonly errorMessage?: string | undefined;
};

export type ClearRedirectResult =
  | { readonly kind: 'cleared'; readonly row: SubagentRecord }
  | { readonly kind: 'indeterminate' }
  | { readonly kind: 'keep_redirect' };

export class IndeterminateSubmissionError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'IndeterminateSubmissionError';
    this.cause = cause;
  }
}

type StalePendingDeps = {
  readonly conversations: {
    submission(conversationId: string, submissionId: string): Promise<Submission | undefined>;
  };
  readonly isStopped: () => boolean;
  readonly watchSubmission: (
    agentId: string,
    turnNumber: number,
    childConversationId: string,
    childRequestId: string,
    submission: Submission,
  ) => void;
  readonly finalizeFromSubmission: (
    agentId: string,
    turnNumber: number,
    childConversationId: string,
    childRequestId: string,
    outcome: SettledSubmissionRecord,
  ) => Promise<'resolved' | 'skipped' | 'indeterminate'>;
};

export async function resolveStalePendingUnlocked(
  deps: StalePendingDeps,
  ledger: TasksLedger,
  initialRow: SubagentRecord,
  incomingSubmissionId: string,
): Promise<{ ok: true; row: SubagentRecord } | { ok: false; error: string }> {
  let current = initialRow;
  for (let i = 0; i < 2; i++) {
    if (deps.isStopped()) return { ok: false, error: 'Subagent manager is stopped.' };
    const pending = ledger.getPendingSubmittingSubmission(current.id);
    const staleId =
      current.redirectSubmissionId && current.redirectSubmissionId !== incomingSubmissionId
        ? current.redirectSubmissionId
        : pending && pending.kind !== 'initial' && pending.submissionId !== incomingSubmissionId
          ? pending.submissionId
          : null;
    if (!staleId) return { ok: true, row: current };

    const staleSub = ledger.getSubmission(current.id, staleId);
    let inPi: Submission | undefined;
    if (current.childConversationId) {
      try {
        inPi = await deps.conversations.submission(current.childConversationId, staleId);
      } catch (error) {
        if (!isUnknownConversation(error)) {
          return { ok: false, error: 'Agent submission is still pending.' };
        }
      }
    }
    if (deps.isStopped()) return { ok: false, error: 'Subagent manager is stopped.' };
    if (!inPi && current.status === 'interrupted' && current.redirectSubmissionId === staleId) {
      return { ok: false, error: 'Agent submission is still pending.' };
    }
    if (inPi && current.childConversationId) {
      ledger.markSubmissionPiSubmitted(current.id, staleId);
      const activated = ledger.activateSubmission(current.id, staleId, {
        fromRunning: staleSub?.kind === 'interrupt',
      });
      if (activated) {
        const st = await inPi.status(BACKGROUND_CONTEXT).catch(() => undefined);
        if (deps.isStopped()) return { ok: false, error: 'Subagent manager is stopped.' };
        if (st && (st.status === 'done' || st.status === 'unanswered')) {
          const finalRes = await deps.finalizeFromSubmission(
            current.id,
            activated.turnCount,
            current.childConversationId,
            staleId,
            st,
          );
          if (finalRes === 'indeterminate') {
            return { ok: false, error: 'Agent submission is still pending.' };
          }
        } else {
          deps.watchSubmission(
            current.id,
            activated.turnCount,
            current.childConversationId,
            staleId,
            inPi,
          );
        }
      }
      if (deps.isStopped()) return { ok: false, error: 'Subagent manager is stopped.' };
      const refreshed = ledger.get(current.id);
      if (!refreshed) return { ok: false, error: `Agent \`${current.agentPath}\` not found.` };
      current = refreshed;
      continue;
    }
    if (current.childRequestId === staleId) {
      return { ok: false, error: 'Agent submission is still pending.' };
    }
    ledger.settleRedirectSubmission(current.id, staleId, 'aborted', {
      error: 'superseded_by_new_submission',
    });
    const refreshed = ledger.get(current.id);
    if (!refreshed) return { ok: false, error: `Agent \`${current.agentPath}\` not found.` };
    current = refreshed;
  }
  return { ok: false, error: 'Agent submission is still pending.' };
}

/** Bounded-backoff retry of reconciliation after an indeterminate lookup or uncertain admission. */
export function createReconcileRetry(deps: {
  readonly isStopped: () => boolean;
  readonly run: () => Promise<{ readonly unresolved: boolean }>;
  readonly delays?: readonly number[] | undefined;
}) {
  const delays =
    deps.delays && deps.delays.length > 0 ? deps.delays : [250, 1_000, 3_000, 10_000, 30_000];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let running = false;
  let rescheduleRequested = false;

  function schedule(): void {
    if (deps.isStopped()) return;
    if (running) {
      rescheduleRequested = true;
      return;
    }
    if (timer) return;
    const delay = delays[Math.min(attempt, delays.length - 1)]!;
    attempt++;
    timer = setTimeout(() => {
      timer = undefined;
      if (deps.isStopped()) return;
      running = true;
      rescheduleRequested = false;
      void deps
        .run()
        .then(result => {
          running = false;
          if (deps.isStopped()) return;
          if (result.unresolved || rescheduleRequested) {
            rescheduleRequested = false;
            schedule();
          } else {
            attempt = 0;
          }
        })
        .catch(() => {
          running = false;
          if (deps.isStopped()) return;
          rescheduleRequested = false;
          schedule();
        });
    }, delay);
    timer.unref?.();
  }

  function resetBackoff(): void {
    attempt = 0;
  }

  function clear(): void {
    if (timer) clearTimeout(timer);
    timer = undefined;
    attempt = 0;
    running = false;
    rescheduleRequested = false;
  }
  return { schedule, resetBackoff, clear };
}

type AbortDrainDeps = {
  readonly ctx: ModuleContext;
  readonly conversations: { submission(c: string, s: string): Promise<Submission | undefined> };
  readonly activeSubmissions: Map<string, Submission>;
  readonly activeWatchers: Set<string>;
  readonly isStopped: () => boolean;
  readonly stopSignal: () => AbortSignal;
  readonly interruptDrainTimeoutMs: number;
  readonly watchSubmission: (
    agentId: string,
    turnNumber: number,
    childConversationId: string,
    childRequestId: string,
    submission: Submission,
  ) => void;
};

export async function clearUnsubmittedRedirectUnlocked(
  deps: {
    readonly conversations: { submission(c: string, s: string): Promise<Submission | undefined> };
    readonly isStopped: () => boolean;
    readonly scheduleReconcileRetry: () => void;
  },
  ledger: TasksLedger,
  current: SubagentRecord,
  reason: string,
): Promise<ClearRedirectResult> {
  const redirectId = current.redirectSubmissionId;
  if (!redirectId) return { kind: 'cleared', row: current };
  if (redirectId === current.childRequestId) return { kind: 'keep_redirect' };
  let inPi: Submission | undefined;
  if (current.childConversationId) {
    try {
      inPi = await deps.conversations.submission(current.childConversationId, redirectId);
    } catch (error) {
      if (!isUnknownConversation(error)) {
        if (!deps.isStopped()) deps.scheduleReconcileRetry();
        return { kind: 'indeterminate' };
      }
    }
  }
  if (deps.isStopped()) return { kind: 'keep_redirect' };
  if (inPi) return { kind: 'keep_redirect' };
  ledger.settleRedirectSubmission(current.id, redirectId, 'aborted', { error: reason });
  const updated = ledger.get(current.id);
  return updated && updated.status !== 'shutdown'
    ? { kind: 'cleared', row: updated }
    : { kind: 'keep_redirect' };
}

export async function abortAndDrainActiveTurnUnlocked(
  deps: AbortDrainDeps,
  row: SubagentRecord,
  handle: Conversation,
): Promise<void> {
  const watchKey = `${row.id}:${row.turnCount}`;
  let activeSub = deps.activeSubmissions.get(watchKey);
  if (!activeSub) {
    try {
      activeSub = await deps.conversations.submission(row.childConversationId!, row.childRequestId);
    } catch (error) {
      if (!isUnknownConversation(error)) throw new IndeterminateSubmissionError(error);
      throw error;
    }
  }
  if (deps.isStopped()) return;
  if (activeSub) {
    let state: Awaited<ReturnType<Submission['status']>>;
    try {
      state = await activeSub.status(BACKGROUND_CONTEXT);
    } catch (error) {
      if (!isUnknownConversation(error)) throw new IndeterminateSubmissionError(error);
      throw error;
    }
    if (deps.isStopped()) return;
    if (state.status !== 'done' && state.status !== 'unanswered') {
      try {
        await handle.abort(BACKGROUND_CONTEXT);
      } catch (error) {
        if (row.status === 'interrupted' && !isUnknownConversation(error)) {
          throw new IndeterminateSubmissionError(error);
        }
        throw error;
      }
      if (deps.isStopped()) return;
      const signal = AbortSignal.any([
        deps.stopSignal(),
        AbortSignal.timeout(deps.interruptDrainTimeoutMs),
      ]);
      try {
        await activeSub.wait(withAbortSignal(signal, BACKGROUND_CONTEXT));
      } catch (error) {
        if (!deps.isStopped() && !deps.stopSignal().aborted && !deps.activeWatchers.has(watchKey)) {
          deps.watchSubmission(
            row.id,
            row.turnCount,
            row.childConversationId!,
            row.childRequestId,
            activeSub,
          );
        }
        if (row.status === 'interrupted' && !isUnknownConversation(error)) {
          throw new IndeterminateSubmissionError(error);
        }
        throw error;
      }
    }
  }

  if (deps.isStopped()) return;
  if (row.childConversationId && deps.ctx.has('processes')) {
    try {
      await deps.ctx.use('processes').killForChild(row.childConversationId);
    } catch (error) {
      if (row.status === 'interrupted' && !isUnknownConversation(error)) {
        throw new IndeterminateSubmissionError(error);
      }
      throw error;
    }
  }
}

export type FailTurnCleanupDeps = {
  readonly ctx: ModuleContext;
  readonly getLedger: () => TasksLedger | undefined;
  readonly isStopped: () => boolean;
  readonly releaseLeaseFor: (
    agentId: string,
    childNativeId: Conversation['id'] | null,
    row?: SubagentRecord,
  ) => Promise<void>;
  readonly resetToCheckpoint: (row: SubagentRecord) => Promise<void>;
  readonly abortPiSubmissionsForRecords: (
    childConversationId: string | null,
    records: readonly SubagentSubmissionRecord[],
  ) => Promise<void>;
  readonly notifyMailbox: (treeId: string, recipientAgentId: string) => void;
  readonly scheduleParentWake: (treeId: string) => void;
};

export async function failTurnWithCleanupHelper(
  deps: FailTurnCleanupDeps,
  params: {
    agentId: string;
    current: SubagentRecord;
    turnNumber: number;
    childConversationId: string;
    childRequestId: string;
    errorText: string;
    discardLease?: boolean;
  },
): Promise<void> {
  const { agentId, current, turnNumber, childConversationId, childRequestId, errorText } = params;
  try {
    if (deps.ctx.has('processes')) await deps.ctx.use('processes').killForChild(childConversationId);
    if (params.discardLease) {
      await deps.releaseLeaseFor(
        agentId,
        current.childNativeId as Conversation['id'] | null,
        current,
      );
    } else {
      await deps.resetToCheckpoint(current);
    }
  } catch {
    deps.getLedger()?.setCleanupPending(agentId);
  }
  if (deps.isStopped()) return;
  const ledger = deps.getLedger();
  if (!ledger) return;
  const aborted = ledger.abortQueuedSubmissions(agentId, {
    reason: 'preceding_turn_failed',
    excludeSubmissionId: childRequestId,
  });
  await deps.abortPiSubmissionsForRecords(childConversationId, aborted);
  const mailboxMessageId = deterministicUuidV5(`final-err:${current.id}:${turnNumber}`);
  const mailboxBody = buildFinalAnswerPayload({ status: 'errored', error: errorText });
  const provenanceJson = JSON.stringify({
    taskId: current.id,
    status: 'failed',
    kind: 'subagent',
    description: current.description,
    senderPath: current.agentPath,
    recipientPath: current.parentAgentPath,
    messageKind: 'FINAL_ANSWER',
    originRequestId: current.parentRequestId,
    subagentTurnNumber: turnNumber,
  });
  if (
    ledger.failTurnAndEnqueueMailbox({
      agentId,
      submissionId: childRequestId,
      turnNumber,
      error: errorText,
      mailboxMessageId,
      mailboxBody,
      provenanceJson,
      originRequestId: current.parentRequestId,
    })
  ) {
    deps.notifyMailbox(current.treeId, current.treeId);
    deps.scheduleParentWake(current.treeId);
  }
}

export type ExecuteSubmissionDeps = {
  readonly ctx: ModuleContext;
  readonly getLedger: () => TasksLedger | undefined;
  readonly isStopped: () => boolean;
  readonly stopSignal: () => AbortSignal;
  readonly activeSubmissions: Map<string, Submission>;
  readonly activeWatchers: Set<string>;
  readonly interruptDrainTimeoutMs: number;
  readonly resetToCheckpoint: (row: SubagentRecord) => Promise<void>;
  readonly ensureLiveLeaseForResume: (row: SubagentRecord) => Promise<void>;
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
  readonly failTurnWithCleanupUnlocked: (params: {
    agentId: string;
    current: SubagentRecord;
    turnNumber: number;
    childConversationId: string;
    childRequestId: string;
    errorText: string;
    discardLease?: boolean;
  }) => Promise<void>;
};

export async function executeRecordedSubmissionUnlocked(
  deps: ExecuteSubmissionDeps,
  row: SubagentRecord,
  sub: SubagentSubmissionRecord,
  handle: Conversation,
): Promise<{ ok: true; submissionId: string } | { ok: false; error: string }> {
  const { ctx, getLedger, isStopped, scheduleReconcileRetry, watchSubmission } = deps;
  const conversations = () => ctx.use('conversations');
  const ledger = getLedger();
  if (!ledger || isStopped()) {
    return {
      ok: false,
      error: isStopped() ? 'Subagent manager is stopped.' : 'Subagent ledger is not open.',
    };
  }
  if (!row.childConversationId) {
    return { ok: false, error: `Agent \`${row.agentPath}\` conversation is not initialized.` };
  }

  let accepted = false;
  const previouslyReserved = row.childRequestId === sub.submissionId && row.status === 'running';
  let launchAttempted = false;
  let submission: Submission | undefined;
  let lookupIndeterminateError = false;
  try {
    try {
      submission = await conversations().submission(row.childConversationId, sub.submissionId);
    } catch (lookupError) {
      if (!isUnknownConversation(lookupError)) lookupIndeterminateError = true;
      throw lookupError;
    }
    if (isStopped()) return { ok: false, error: 'Subagent manager is stopped.' };
    accepted = Boolean(submission);
    if (sub.kind === 'interrupt' && row.childRequestId !== sub.submissionId && !submission) {
      await abortAndDrainActiveTurnUnlocked(
        {
          ctx,
          conversations: conversations(),
          activeSubmissions: deps.activeSubmissions,
          activeWatchers: deps.activeWatchers,
          isStopped,
          stopSignal: deps.stopSignal,
          interruptDrainTimeoutMs: deps.interruptDrainTimeoutMs,
          watchSubmission,
        },
        row,
        handle,
      );
      if (isStopped()) return { ok: false, error: 'Subagent manager is stopped.' };
      ledger.markInterrupted(row.id);
      await deps.resetToCheckpoint(row);
      if (isStopped()) return { ok: false, error: 'Subagent manager is stopped.' };
    } else if (!submission && (row.status === 'errored' || row.status === 'interrupted')) {
      await deps.resetToCheckpoint(row);
      if (isStopped()) return { ok: false, error: 'Subagent manager is stopped.' };
    }
    if (isStopped()) return { ok: false, error: 'Subagent manager is stopped.' };
    const reserved = ledger.promoteSubmission(row.id, sub.submissionId);
    if (!submission) {
      launchAttempted = true;
      await deps.ensureLiveLeaseForResume(reserved);
      if (isStopped()) return { ok: false, error: 'Subagent manager is stopped.' };
      await conversations().appendChildRequest(row.childConversationId, {
        requestId: sub.submissionId,
        message: sub.message,
      });
      if (isStopped()) return { ok: false, error: 'Subagent manager is stopped.' };
      submission = await handle.submit(
        { type: 'input', content: sub.message, requestId: sub.submissionId },
        BACKGROUND_CONTEXT,
      );
    }

    accepted = true;
    const postLedger = getLedger();
    if (!postLedger || isStopped()) return { ok: true, submissionId: sub.submissionId };
    postLedger.markSubmissionPiSubmitted(row.id, sub.submissionId);
    const pendingBatch = postLedger.getMailboxBatchBySubmission(sub.submissionId);
    if (pendingBatch) postLedger.acknowledgeMailboxBatch(pendingBatch.batchId);
    const updated = postLedger.activateSubmission(row.id, sub.submissionId, {
      fromRunning: sub.kind === 'interrupt',
    });
    if (!updated) {
      return { ok: false, error: `Agent \`${row.agentPath}\` could not activate submission.` };
    }

    const statusRecord = await submission.status(BACKGROUND_CONTEXT);
    if (isStopped()) return { ok: true, submissionId: sub.submissionId };
    if (statusRecord.status === 'done' || statusRecord.status === 'unanswered') {
      await deps.finalizeFromSubmissionUnlocked(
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
    const indeterminate = lookupIndeterminateError || error instanceof IndeterminateSubmissionError;
    if (!isStopped()) {
      const current = ledger.get(row.id);
      if (launchAttempted && !accepted && current) {
        let existing: Submission | undefined;
        let lookupIndeterminate = false;
        try {
          existing = await conversations().submission(row.childConversationId, sub.submissionId);
        } catch (lookupError) {
          if (!isUnknownConversation(lookupError)) lookupIndeterminate = true;
        }
        if (isStopped()) return { ok: false, error: msg };
        if (lookupIndeterminate) {
          scheduleReconcileRetry();
          return { ok: false, error: msg };
        }
        if (existing) {
          ledger.markSubmissionPiSubmitted(row.id, sub.submissionId);
          const pendingBatch = ledger.getMailboxBatchBySubmission(sub.submissionId);
          if (pendingBatch) ledger.acknowledgeMailboxBatch(pendingBatch.batchId);
          ledger.activateSubmission(row.id, sub.submissionId, {
            fromRunning: sub.kind === 'interrupt',
          });
          watchSubmission(
            row.id,
            current.turnCount,
            row.childConversationId,
            sub.submissionId,
            existing,
          );
          return { ok: true, submissionId: sub.submissionId };
        }
        const failedBatch = ledger.getMailboxBatchBySubmission(sub.submissionId);
        if (failedBatch) ledger.deletePendingMailboxBatch(failedBatch.batchId);
        await deps.failTurnWithCleanupUnlocked({
          agentId: row.id,
          current,
          turnNumber: current.turnCount,
          childConversationId: row.childConversationId,
          childRequestId: sub.submissionId,
          errorText: msg,
        });
      } else if (!launchAttempted && !accepted && current && indeterminate) {
        scheduleReconcileRetry();
      } else if (!launchAttempted && !accepted && current && previouslyReserved) {
        await deps.failTurnWithCleanupUnlocked({
          agentId: row.id,
          current,
          turnNumber: current.turnCount,
          childConversationId: row.childConversationId,
          childRequestId: sub.submissionId,
          errorText: msg,
        });
      } else if (!launchAttempted && !accepted && current) {
        const stillActiveTurn = current.status === 'running' || current.status === 'pending_init';
        if (!stillActiveTurn || isUnknownConversation(error)) {
          ledger.settleRedirectSubmission(row.id, sub.submissionId, 'failed', { error: msg });
          if (stillActiveTurn) {
            await deps.failTurnWithCleanupUnlocked({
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
        watchSubmission(
          row.id,
          current.turnCount,
          row.childConversationId,
          sub.submissionId,
          submission,
        );
      }
    }
    return { ok: false, error: msg };
  }
}
