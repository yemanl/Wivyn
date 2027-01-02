import {
  LiveDoc,
  type Conversation,
  type Submission,
} from '@earendil-works/pi-durable';
import type { AgentStatus } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, type ModuleContext } from '../../runtime/module.js';
import { abortAndDrainActiveTurnUnlocked } from './background-execution.js';
import {
  type SubagentRecord,
  type SubagentSubmissionRecord,
  type TasksLedger,
  toVisibleAgentStatus,
} from './ledger.js';

export async function latestParentEntryId(
  ctx: ModuleContext,
  ownerConversationId: string,
): Promise<number | null> {
  try {
    const parentConv = await ctx.use('conversations').resolve(ownerConversationId);
    const page = await parentConv.entries({ order: 'descending' }, 1, undefined, BACKGROUND_CONTEXT);
    const latest = page.items[0];
    return latest ? (latest.id as number) : null;
  } catch {
    return null;
  }
}

/**
 * Interrupts a running subagent cleanly without closing it or emitting `FINAL_ANSWER`
 * (ADR-0041 / Codex V2 spec). Retains a durable `interrupt_pending` obligation until Pi
 * confirms the run has drained and child processes have stopped. Surfaces failures and
 * keeps the active slot occupied until cleanup completes.
 */
export async function interruptSubagentUnlocked(
  deps: {
    readonly ctx: ModuleContext;
    readonly getLedger: () => TasksLedger | undefined;
    readonly isStopped: () => boolean;
    readonly stopSignal: () => AbortSignal;
    readonly interruptDrainTimeoutMs: number;
    readonly activeSubmissions: Map<string, Submission>;
    readonly activeWatchers: Set<string>;
    readonly interruptedTurns: Set<string>;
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
    readonly cleanupWorktreeForAgentUnlocked?: (
      row: SubagentRecord,
      options?: { readonly allowPromoted?: boolean | undefined },
    ) => Promise<void>;
  },
  ownerConversationId: string,
  agentId: string,
  options?: { readonly allowPromotedWorktreeCleanup?: boolean | undefined },
): Promise<{ ok: true; previousStatus: AgentStatus } | { ok: false; error: string }> {
  const {
    ctx,
    getLedger,
    isStopped,
    stopSignal,
    interruptDrainTimeoutMs,
    activeSubmissions,
    activeWatchers,
    interruptedTurns,
    abortPiSubmissionsForRecords,
    scheduleReconcileRetry,
    watchSubmission,
    cleanupWorktreeForAgentUnlocked,
  } = deps;
  const ledger = getLedger();
  if (!ledger) return { ok: false, error: 'Subagent ledger is not open.' };
  const current = ledger.get(agentId);
  if (!current || current.ownerConversationId !== ownerConversationId || current.retired) {
    return { ok: false, error: 'Agent not found.' };
  }

  const previousStatus = toVisibleAgentStatus(ledger, current);
  if (
    current.status !== 'pending_init' &&
    current.status !== 'running' &&
    !current.interruptPending
  ) {
    return { ok: true, previousStatus };
  }

  // Persist durable interruption obligation BEFORE attempting abort so crash/failure keeps slot occupied.
  ledger.setInterruptPending(current.id);
  const watchKey = `${current.id}:${current.turnCount}`;

  try {
    const abortedQueued = ledger.cancellationRecords(current.id);
    await abortPiSubmissionsForRecords(current.childConversationId, abortedQueued);

    if (current.childNativeId !== null && !isStopped()) {
      const handle = await ctx
        .harness()
        .conversation(current.childNativeId as Conversation['id'], BACKGROUND_CONTEXT);
      if (handle) {
        if (current.childConversationId) {
          await abortAndDrainActiveTurnUnlocked(
            {
              conversations: ctx.use('conversations'),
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
            current,
            handle,
          );
        } else {
          await handle.abort(BACKGROUND_CONTEXT);
        }
        // Verify Pi LiveDoc has no remaining active run before declaring drain complete.
        const live = await ctx.harness().snapshot(LiveDoc, handle.id, BACKGROUND_CONTEXT);
        if (live?.run) {
          throw new Error('Child conversation run is still active after abort.');
        }
      }
    }
    if (current.childConversationId && ctx.has('processes') && !isStopped()) {
      await ctx.use('processes').killForChild(current.childConversationId);
    }

    if (isStopped()) {
      return { ok: false, error: 'Subagent manager is stopped.' };
    }

    if (activeWatchers.has(watchKey)) interruptedTurns.add(watchKey);
    const placedSubmissionIds = await confirmWithdrawals(
      ctx,
      current.childConversationId,
      ledger.unsettledSubmissions(current.id),
    );
    if (isStopped()) return { ok: false, error: 'Subagent manager is stopped.' };
    ledger.markInterrupted(current.id, { placedSubmissionIds });
    if (cleanupWorktreeForAgentUnlocked) {
      const latest = ledger.get(current.id) ?? current;
      await cleanupWorktreeForAgentUnlocked(latest, {
        allowPromoted: options?.allowPromotedWorktreeCleanup,
      }).catch(() => {});
    }
    return { ok: true, previousStatus };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (!isStopped()) {
      scheduleReconcileRetry();
    }
    return {
      ok: false,
      error: `Failed to interrupt agent \`${current.agentPath}\` cleanly (${msg}); cleanup will be retried before the agent slot can be reused.`,
    };
  }
}

export async function closeSubagentUnlocked(
  deps: {
    readonly getLedger: () => TasksLedger | undefined;
    readonly isStopped: () => boolean;
    readonly activeWatchers: ReadonlySet<string>;
    readonly interruptedTurns: Set<string>;
    readonly abortPiSubmissionsForRecords: (
      childConversationId: string | null,
      records: readonly SubagentSubmissionRecord[],
    ) => Promise<void>;
    readonly cleanupShutdownAgentUnlocked: (row: SubagentRecord) => Promise<void>;
  },
  ownerConversationId: string,
  target: string,
): Promise<
  { ok: true; previousStatus: AgentStatus; record: SubagentRecord } | { ok: false; error: string }
> {
  const {
    getLedger,
    isStopped,
    activeWatchers,
    interruptedTurns,
    abortPiSubmissionsForRecords,
    cleanupShutdownAgentUnlocked,
  } = deps;
  const ledger = getLedger();
  if (!ledger) return { ok: false, error: 'Subagent ledger is not open.' };
  const current = ledger.get(target);
  if (!current || current.ownerConversationId !== ownerConversationId) {
    return { ok: false, error: `Agent \`${target}\` not found.` };
  }

  const previousStatus = toVisibleAgentStatus(ledger, current);
  if (current.status !== 'shutdown') {
    const watchKey = `${current.id}:${current.turnCount}`;
    if (activeWatchers.has(watchKey)) interruptedTurns.add(watchKey);
    const abortedQueued = ledger.cancellationRecords(current.id);
    await abortPiSubmissionsForRecords(current.childConversationId, abortedQueued);
    ledger.shutdown(target, { cleanupPending: true });
  }

  const after = ledger.get(target)!;
  if (after.status === 'shutdown' && after.cleanupPending) {
    try {
      await cleanupShutdownAgentUnlocked(after);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (!isStopped()) console.error('subagent stop cleanup failed', target, msg);
      return {
        ok: false,
        error: `Failed to finish cleanup while stopping agent \`${target}\`: ${msg}.`,
      };
    }
  }

  const finalRow = getLedger()?.get(target) ?? after;
  return { ok: true, previousStatus, record: finalRow };
}

export async function withMapLock<T>(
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

export async function abortPiSubmissionsForRecords(
  ctx: ModuleContext,
  childConversationId: string | null,
  records: readonly SubagentSubmissionRecord[],
): Promise<void> {
  if (!childConversationId) return;
  const conversations = ctx.use('conversations');
  for (const rec of records) {
    // Pi may have committed just before a crash left pi_submitted unset.
    const sub = await conversations.submission(childConversationId, rec.submissionId);
    if (sub) await sub.abort(BACKGROUND_CONTEXT);
  }
}

// 'already_placed' is not a successful withdrawal. Recheck after draining the
// run, keeping every outstanding SQLite obligation retryable until then.
// Returns every unsettled submission ID that Pi already placed into the child's
// durable transcript (`state.entry !== undefined`) so outreach constraints stay attached.
export async function confirmWithdrawals(
  ctx: ModuleContext,
  childConversationId: string | null,
  records: readonly SubagentSubmissionRecord[],
): Promise<string[]> {
  if (!childConversationId) return [];
  const placed: string[] = [];
  for (const record of records) {
    const sub = await ctx.use('conversations').submission(childConversationId, record.submissionId);
    if (!sub && !record.piSubmitted) continue;
    const state = await sub?.status(BACKGROUND_CONTEXT);
    if (state?.status !== 'done' && state?.status !== 'unanswered') {
      throw new Error('Child submission has not settled.');
    }
    if (state.entry !== undefined) {
      placed.push(record.submissionId);
    }
  }
  return placed;
}
