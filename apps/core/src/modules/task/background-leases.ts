import { withAbortSignal } from '@earendil-works/chord/context';
import { randomBytes } from 'node:crypto';
import {
  configure,
  type Conversation,
  type ConversationDocToken,
  type SettledSubmissionRecord,
  type Submission,
} from '@earendil-works/pi-durable';
import { SUBAGENT_LIMITS, type AgentStatus } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, type ModuleContext, ModuleError } from '../../runtime/module.js';
import type { SubagentState } from './background-spawn.js';
import { renderSubagentReport, reportStatusFor } from './helpers.js';
import {
  type SubagentRecord,
  type SubagentReportOutboxRecord,
  type SubagentSubmissionRecord,
  type TasksLedger,
  toVisibleAgentStatus,
} from './ledger.js';
import type { TurnWorkspaceManager, WorkspaceLease } from './workspace.js';

const OUTBOX_RETRY_BASE_MS = 250;
const OUTBOX_RETRY_MAX_MS = 5_000;
const OUTBOX_MAX_BACKOFF_ATTEMPTS = 10;

export function createOutboxDeliverer(deps: {
  readonly ctx: ModuleContext;
  readonly getLedger: () => TasksLedger | undefined;
  readonly isStopped: () => boolean;
  readonly modelsReady: () => boolean;
}) {
  const { ctx, getLedger, isStopped, modelsReady } = deps;
  const conversations = () => ctx.use('conversations');

  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryAttempts = 0;

  function clearRetryTimer(): void {
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
  }

  function resetBackoff(): void {
    retryAttempts = 0;
  }

  function scheduleRetry(): void {
    if (isStopped() || retryTimer !== undefined) return;
    if (retryAttempts >= OUTBOX_MAX_BACKOFF_ATTEMPTS) return;
    const delay = Math.min(OUTBOX_RETRY_BASE_MS * 2 ** retryAttempts, OUTBOX_RETRY_MAX_MS);
    retryAttempts += 1;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (isStopped()) return;
      void deliverPending().catch(error => {
        if (!isStopped()) {
          console.error(
            'subagent outbox retry failed',
            error instanceof Error ? error.name : 'Error',
          );
        }
      });
    }, delay);
    retryTimer.unref?.();
  }

  async function deliverEntry(entry: SubagentReportOutboxRecord): Promise<boolean> {
    if (isStopped() || !modelsReady()) return false;
    try {
      await conversations().admitInternalReport({
        conversationId: entry.ownerConversationId,
        requestId: entry.reportRequestId,
        message: entry.renderedMessage,
        report: {
          taskId: entry.agentId,
          status: reportStatusFor(entry.status),
          kind: entry.role,
          description: entry.description,
        },
      });
      if (!isStopped()) {
        getLedger()?.markOutboxReported(entry.reportRequestId);
        retryAttempts = 0;
      }
      return true;
    } catch (error) {
      if (error instanceof ModuleError) {
        if (error.code === 'conversation_archived' || error.code === 'unknown_conversation') {
          if (!isStopped()) {
            getLedger()?.markOutboxReported(entry.reportRequestId, {
              note: `report_skipped:${error.code}`,
            });
          }
          return true;
        }
        if (error.code === 'agent_not_configured' || error.code === 'runtime_unavailable') {
          scheduleRetry();
          return false;
        }
      }
      if (!isStopped()) {
        console.error(
          'subagent report delivery failed',
          error instanceof Error ? error.name : 'Error',
        );
        scheduleRetry();
      }
      return false;
    }
  }

  async function deliverPending(agentId?: string): Promise<void> {
    const ledger = getLedger();
    if (!ledger || isStopped() || !modelsReady()) return;
    const entries = agentId
      ? ledger.listOutboxByAgent(agentId).filter(item => item.reportedAt === null)
      : ledger.listPendingOutboxReports();
    for (const entry of entries) {
      if (isStopped()) return;
      await deliverEntry(entry);
    }
  }

  async function deliverLegacyUnreportedRow(row: SubagentRecord): Promise<void> {
    if (isStopped() || !modelsReady() || row.reportedAt !== null) return;
    if (row.status !== 'completed' && row.status !== 'errored') return;
    const message = renderSubagentReport(row);
    try {
      await conversations().admitInternalReport({
        conversationId: row.ownerConversationId,
        requestId: row.reportRequestId,
        message,
        report: {
          taskId: row.id,
          status: reportStatusFor(row.status),
          kind: row.role,
          description: row.description,
        },
      });
      if (!isStopped()) getLedger()?.markReported(row.id);
    } catch (error) {
      if (error instanceof ModuleError) {
        if (error.code === 'conversation_archived' || error.code === 'unknown_conversation') {
          if (!isStopped()) getLedger()?.markReported(row.id, { note: `report_skipped:${error.code}` });
          return;
        }
        if (error.code === 'agent_not_configured' || error.code === 'runtime_unavailable') {
          scheduleRetry();
          return;
        }
      }
      if (!isStopped()) {
        console.error(
          'subagent report delivery failed',
          error instanceof Error ? error.name : 'Error',
        );
        scheduleRetry();
      }
    }
  }

  return {
    clearRetryTimer,
    resetBackoff,
    deliverPending,
    deliverLegacyUnreportedRow,
  };
}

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
      (persisted.workspaceHomeDir || persisted.workspaceHandle || persisted.workspaceBranch || persisted.workspaceMountPath)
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
    if (!row.workspaceProjectCwd || row.role === 'explorer') return;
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
    if (!row.workspaceProjectCwd || row.role === 'explorer') return;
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

export async function closeSubagentUnlocked(
  deps: {
    readonly getLedger: () => TasksLedger | undefined;
    readonly isStopped: () => boolean;
    readonly activeWatchers: ReadonlySet<string>;
    readonly interruptedTurns: Set<string>;
    readonly activeLeases: ReadonlyMap<string, WorkspaceLease>;
    readonly notifyStatusChange: (agentId: string) => void;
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
    notifyStatusChange,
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
    const abortedQueued = ledger.abortQueuedSubmissions(current.id, { reason: 'agent_shutdown' });
    await abortPiSubmissionsForRecords(current.childConversationId, abortedQueued);
    ledger.shutdown(target, { cleanupPending: true });
    notifyStatusChange(target);
  }

  const after = ledger.get(target)!;
  if (after.status === 'shutdown' && (after.cleanupPending || activeLeases.has(target))) {
    try {
      await cleanupShutdownAgentUnlocked(after);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (!isStopped()) console.error('subagent close cleanup failed', target, msg);
      return {
        ok: false,
        error: `Failed to finish cleanup while closing agent \`${target}\`: ${msg}. Cleanup remains pending; retry close_agent.`,
      };
    }
  }

  const finalRow = getLedger()?.get(target) ?? after;
  if (finalRow.cleanupPending) {
    return {
      ok: false,
      error: `Cleanup for agent \`${target}\` is still pending; retry close_agent.`,
    };
  }
  return { ok: true, previousStatus, record: finalRow };
}

export async function resumeSubagentUnlocked(
  deps: {
    readonly getLedger: () => TasksLedger | undefined;
    readonly activeLeases: ReadonlyMap<string, WorkspaceLease>;
    readonly cleanupShutdownAgentUnlocked: (row: SubagentRecord) => Promise<void>;
  },
  params: { ownerConversationId: string; id: string },
): Promise<{ ok: true; status: AgentStatus } | { ok: false; error: string }> {
  const { getLedger, activeLeases, cleanupShutdownAgentUnlocked } = deps;
  const innerLedger = getLedger();
  if (!innerLedger) return { ok: false, error: 'Subagent ledger is not open.' };
  const latest = innerLedger.get(params.id);
  if (!latest || latest.ownerConversationId !== params.ownerConversationId) {
    return { ok: false, error: `Agent \`${params.id}\` not found.` };
  }
  if (latest.status !== 'shutdown') {
    return { ok: true, status: toVisibleAgentStatus(innerLedger, latest) };
  }

  if (latest.cleanupPending || activeLeases.has(params.id)) {
    try {
      await cleanupShutdownAgentUnlocked(latest);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        error: `Cannot resume agent \`${params.id}\` because previous shutdown cleanup failed: ${msg}`,
      };
    }
  }

  const afterCleanup = innerLedger.get(params.id);
  if (!afterCleanup || afterCleanup.cleanupPending) {
    return {
      ok: false,
      error: `Cannot resume agent \`${params.id}\` while shutdown cleanup is still pending.`,
    };
  }

  if (innerLedger.countOpenByOwner(params.ownerConversationId) >= SUBAGENT_LIMITS.maxThreads) {
    return {
      ok: false,
      error:
        `Agent concurrency limit reached (${SUBAGENT_LIMITS.maxThreads} open agents). ` +
        'Call close_agent on another agent before resuming.',
    };
  }

  const reopened = innerLedger.reopen(params.id);
  if (!reopened) return { ok: false, error: `Agent \`${params.id}\` could not be reopened.` };
  return { ok: true, status: toVisibleAgentStatus(innerLedger, reopened) };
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

export function createStatusWaiters() {
  const waiters = new Map<string, Set<() => void>>();

  function notify(agentId: string): void {
    const set = waiters.get(agentId);
    if (!set || set.size === 0) return;
    for (const wake of [...set]) {
      try {
        wake();
      } catch {
        /* ignore waiter callback errors */
      }
    }
  }

  function subscribe(agentId: string, onChange: () => void): () => void {
    let set = waiters.get(agentId);
    if (!set) {
      set = new Set();
      waiters.set(agentId, set);
    }
    set.add(onChange);
    return () => {
      const existing = waiters.get(agentId);
      if (!existing) return;
      existing.delete(onChange);
      if (existing.size === 0) waiters.delete(agentId);
    };
  }

  return { notify, subscribe, clear: () => waiters.clear() };
}

export async function abortPiSubmissionsForRecords(
  ctx: ModuleContext,
  childConversationId: string | null,
  records: readonly SubagentSubmissionRecord[],
): Promise<void> {
  if (!childConversationId) return;
  const conversations = ctx.use('conversations');
  for (const rec of records) {
    if (!rec.piSubmitted) continue;
    const sub = await conversations
      .submission(childConversationId, rec.submissionId)
      .catch(() => undefined);
    await sub?.abort(BACKGROUND_CONTEXT).catch(() => {});
  }
}

function isUnknownConversation(error: unknown): boolean {
  return error instanceof ModuleError && error.code === 'unknown_conversation';
}

type StalePendingDeps = {
  readonly conversations: {
    submission(conversationId: string, submissionId: string): Promise<Submission | undefined>;
  };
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
  ) => Promise<void>;
};

export async function resolveStalePendingUnlocked(
deps: StalePendingDeps,
  ledger: TasksLedger,
  initialRow: SubagentRecord,
  incomingSubmissionId: string,
): Promise<{ ok: true; row: SubagentRecord } | { ok: false; error: string }> {
  let current = initialRow;
  for (let i = 0; i < 2; i++) {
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
    // A redirect left on an `interrupted` agent is a durable recovery obligation
    // (e.g. persisted before a restart); replay it via reconciliation, never supersede it.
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
        if (st && (st.status === 'done' || st.status === 'unanswered')) {
          await deps.finalizeFromSubmission(
            current.id,
            activated.turnCount,
            current.childConversationId,
            staleId,
            st,
          );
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
      const refreshed = ledger.get(current.id);
      if (!refreshed) return { ok: false, error: `Agent \`${current.id}\` not found.` };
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
    if (!refreshed) return { ok: false, error: `Agent \`${current.id}\` not found.` };
    current = refreshed;
  }
  return { ok: false, error: 'Agent submission is still pending.' };
}

/** Bounded-backoff retry of reconciliation after an indeterminate lookup or uncertain admission. */
export function createReconcileRetry(deps: {
  readonly isStopped: () => boolean;
  readonly run: () => Promise<void>;
}) {
  const delays = [250, 1_000, 3_000, 10_000, 30_000];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  function schedule(): void {
    if (timer || deps.isStopped()) return;
    const delay = delays[Math.min(attempt, delays.length - 1)]!;
    attempt++;
    timer = setTimeout(() => {
      timer = undefined;
      if (deps.isStopped()) return;
      void deps.run().catch(() => schedule());
    }, delay);
    timer.unref?.();
  }
  function clear(): void {
    if (timer) clearTimeout(timer);
    timer = undefined;
    attempt = 0;
  }
  return { schedule, clear };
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
  deps: { conversations: { submission(c: string, s: string): Promise<Submission | undefined> }; scheduleReconcileRetry: () => void },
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
      inPi = await deps.conversations.submission(current.childConversationId, redirectId);
    } catch (error) {
      // Only a confirmed-missing conversation proves the redirect was never admitted.
      if (!isUnknownConversation(error)) {
        deps.scheduleReconcileRetry();
        return undefined;
      }
    }
  }
  if (inPi) return undefined;
  ledger.settleRedirectSubmission(current.id, redirectId, 'aborted', { error: reason });
  const updated = ledger.get(current.id);
  return updated && updated.status !== 'shutdown' ? updated : undefined;
}

export async function abortAndDrainActiveTurnUnlocked(
  deps: AbortDrainDeps,
  row: SubagentRecord,
  handle: Conversation,
): Promise<void> {
  const watchKey = `${row.id}:${row.turnCount}`;
  const activeSub =
    deps.activeSubmissions.get(watchKey) ??
    (await deps.conversations.submission(row.childConversationId!, row.childRequestId));
  if (activeSub) {
    const state = await activeSub.status(BACKGROUND_CONTEXT);
    if (state.status !== 'done' && state.status !== 'unanswered') {
      await handle.abort(BACKGROUND_CONTEXT);
      const signal = AbortSignal.any([
        deps.stopSignal(),
        AbortSignal.timeout(deps.interruptDrainTimeoutMs),
      ]);
      try {
        await activeSub.wait(withAbortSignal(signal, BACKGROUND_CONTEXT));
      } catch (error) {
        if (!deps.isStopped() && !deps.stopSignal().aborted && !deps.activeWatchers.has(watchKey)) {
          deps.watchSubmission(row.id, row.turnCount, row.childConversationId!, row.childRequestId, activeSub);
        }
        throw error;
      }
    }
  }

  if (row.childConversationId && deps.ctx.has('processes')) {
    await deps.ctx.use('processes').killForChild(row.childConversationId);
  }
}
