import { randomBytes } from 'node:crypto';
import {
  configure,
  LiveDoc,
  type Conversation,
  type ConversationDocToken,
  type Submission,
} from '@earendil-works/pi-durable';
import type { AgentStatus } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, type ModuleContext } from '../../runtime/module.js';
import {
  abortAndDrainActiveTurnUnlocked,
} from './background-execution.js';
import type { SubagentState } from './background-spawn.js';
import {
  type SubagentRecord,
  type SubagentSubmissionRecord,
  type TasksLedger,
  toVisibleAgentStatus,
} from './ledger.js';
import type { TurnWorkspaceManager, WorkspaceLease } from './workspace.js';

export function createLeaseController(deps: {
  readonly ctx: ModuleContext;
  readonly getLedger: () => TasksLedger | undefined;
  readonly subagentDoc: ConversationDocToken<SubagentState>;
  readonly workspaces: TurnWorkspaceManager;
  readonly activeLeases: Map<string, WorkspaceLease>;
  readonly childMounts: Map<Conversation['id'], { projectCwd: string; mountPath: string }>;
}) {
  const { ctx, getLedger, subagentDoc, workspaces, activeLeases, childMounts } = deps;
  const conversations = () => ctx.use('conversations');

  async function releaseLeaseFor(
    agentId: string,
    childNativeId: Conversation['id'] | null,
    row?: SubagentRecord,
  ): Promise<void> {
    const lease = activeLeases.get(agentId);
    if (lease) {
      await lease.release();
      activeLeases.delete(agentId);
      if (childNativeId !== null) childMounts.delete(childNativeId);
      getLedger()?.clearWorkspaceRuntime(agentId);
      return;
    }

    const persisted = row ?? getLedger()?.get(agentId);
    if (
      persisted &&
      (persisted.workspaceHomeDir ||
        persisted.workspaceHandle ||
        persisted.workspaceBranch ||
        persisted.workspaceMountPath)
    ) {
      await workspaces.cleanupPersistedLease({
        homeDir: persisted.workspaceHomeDir,
        workspaceHandle: persisted.workspaceHandle,
        branch: persisted.workspaceBranch,
        mountPath: persisted.workspaceMountPath,
      });
      if (childNativeId !== null) childMounts.delete(childNativeId);
      getLedger()?.clearWorkspaceRuntime(agentId);
      return;
    }

    if (childNativeId !== null) childMounts.delete(childNativeId);
  }

  async function resetToCheckpoint(row: SubagentRecord): Promise<void> {
    if (row.workspaceMode !== 'dry_run' || !row.workspaceProjectCwd) return;
    const lease = activeLeases.get(row.id);
    if (!lease) return;
    const childNativeId = row.childNativeId as Conversation['id'] | null;

    if (lease.resetToCheckpoint) {
      const remounted = await lease.resetToCheckpoint();
      if (childNativeId !== null) {
        await ctx.harness().commit(async tx => {
          await configure(tx, childNativeId, { cwd: remounted.mountPath });
          const subDoc = await tx.doc(subagentDoc, childNativeId);
          subDoc.workspaceProjectCwd = lease.projectCwd;
          subDoc.workspaceBranch = lease.branch;
          subDoc.workspaceMountPath = remounted.mountPath;
        }, BACKGROUND_CONTEXT);
        childMounts.set(childNativeId, {
          projectCwd: lease.projectCwd,
          mountPath: remounted.mountPath,
        });
      }
      getLedger()?.setWorkspace(row.id, lease.projectCwd, lease.branch, {
        workspaceHandle: remounted.workspaceHandle,
        workspaceMountPath: remounted.mountPath,
        workspaceHomeDir: lease.homeDir ?? null,
      });
      return;
    }

    await releaseLeaseFor(row.id, childNativeId, row);
  }

  async function ensureLiveLeaseForResume(row: SubagentRecord): Promise<void> {
    if (row.workspaceMode !== 'dry_run' || !row.workspaceProjectCwd) return;
    if (activeLeases.has(row.id)) return;
    if (row.childNativeId === null) throw new Error('Child workspace is not initialized');
    if (row.workspaceBranch || row.workspaceHandle || row.workspaceHomeDir || row.workspaceMountPath) {
      await releaseLeaseFor(row.id, row.childNativeId as Conversation['id'], row);
    }
    const childNativeId = row.childNativeId as Conversation['id'];
    const turnKey = `${row.ownerConversationId}:${row.parentRequestId ?? 'session'}`;
    const branch = `t-${randomBytes(4).toString('hex')}`;
    const lease = await workspaces.acquire({
      turnKey,
      projectCwd: row.workspaceProjectCwd,
      branch,
    });
    try {
      await ctx.harness().commit(async tx => {
        await configure(tx, childNativeId, { cwd: lease.mountPath });
        const subDoc = await tx.doc(subagentDoc, childNativeId);
        subDoc.workspaceProjectCwd = lease.projectCwd;
        subDoc.workspaceBranch = lease.branch;
        subDoc.workspaceMountPath = lease.mountPath;
      }, BACKGROUND_CONTEXT);
      getLedger()?.setWorkspace(row.id, lease.projectCwd, lease.branch, {
        workspaceHandle: lease.workspaceHandle,
        workspaceMountPath: lease.mountPath,
        workspaceHomeDir: lease.homeDir ?? null,
      });
    } catch (error) {
      await lease.release().catch(() => {});
      throw error;
    }
    activeLeases.set(row.id, lease);
    childMounts.set(childNativeId, { projectCwd: lease.projectCwd, mountPath: lease.mountPath });
  }

  async function latestParentEntryId(ownerConversationId: string): Promise<number | null> {
    try {
      const parentConv = await conversations().resolve(ownerConversationId);
      const page = await parentConv.entries({ order: 'descending' }, 1, undefined, BACKGROUND_CONTEXT);
      const latest = page.items[0];
      return latest ? (latest.id as number) : null;
    } catch {
      return null;
    }
  }

  return {
    releaseLeaseFor,
    resetToCheckpoint,
    ensureLiveLeaseForResume,
    latestParentEntryId,
  };
}

/**
 * Interrupts a running subagent cleanly without closing it or emitting `FINAL_ANSWER`
 * (ADR-0041 / Codex V2 spec). Retains a durable `interrupt_pending` obligation until Pi
 * confirms the run has drained, child processes have stopped, and any dry-run checkpoint
 * reset succeeds (H4). Surfaces failures and keeps the active slot occupied until cleanup completes.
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
    readonly resetToCheckpoint: (row: SubagentRecord) => Promise<void>;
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
  },
  ownerConversationId: string,
  agentId: string,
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
    resetToCheckpoint,
    abortPiSubmissionsForRecords,
    scheduleReconcileRetry,
    watchSubmission,
  } = deps;
  const ledger = getLedger();
  if (!ledger) return { ok: false, error: 'Subagent ledger is not open.' };
  const current = ledger.get(agentId);
  if (!current || current.ownerConversationId !== ownerConversationId || current.retired) {
    return { ok: false, error: `Agent not found.` };
  }

  const previousStatus = toVisibleAgentStatus(ledger, current);
  if (
    current.status !== 'pending_init' &&
    current.status !== 'running' &&
    !current.interruptPending
  ) {
    return { ok: true, previousStatus };
  }

  // Persist durable interruption obligation BEFORE attempting abort so crash/failure keeps slot occupied (H4).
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
              ctx,
              conversations: ctx.use('conversations'),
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

    await resetToCheckpoint(current);

    if (activeWatchers.has(watchKey)) interruptedTurns.add(watchKey);
    await confirmWithdrawals(ctx, current.childConversationId, abortedQueued);
    if (isStopped()) return { ok: false, error: 'Subagent manager is stopped.' };
    ledger.abortQueuedSubmissions(current.id, { reason: 'agent_interrupted' });
    ledger.markInterrupted(current.id);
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
    readonly activeLeases: ReadonlyMap<string, WorkspaceLease>;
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
    activeLeases,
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
  if (after.status === 'shutdown' && (after.cleanupPending || activeLeases.has(target))) {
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
export async function confirmWithdrawals(
  ctx: ModuleContext,
  childConversationId: string | null,
  records: readonly SubagentSubmissionRecord[],
): Promise<void> {
  if (!childConversationId) return;
  for (const record of records) {
    const sub = await ctx.use('conversations').submission(childConversationId, record.submissionId);
    if (!sub && !record.piSubmitted) continue;
    const state = await sub?.status(BACKGROUND_CONTEXT);
    if (state?.status !== 'done' && state?.status !== 'unanswered') {
      throw new Error('Child submission has not settled.');
    }
  }
}
