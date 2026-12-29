import type { TaskBriefingOptions, TaskOrigin } from './ledger.js';
import { withAbortSignal } from '@earendil-works/chord/context';
import type {
  Agent,
  Conversation,
  ConversationDocToken,
  SettledSubmissionRecord,
  Submission,
  ToolRegistration,
} from '@earendil-works/pi-durable';
import { TASK_LIMITS, type TaskKind } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, type ModuleContext, ModuleError } from '../../runtime/module.js';
import { abortConversationWhilePaused } from '../../runtime/paused-abort.js';
import type { InternalReportMeta, LegacyReportLookup } from '../conversations/types.js';
import type { BackgroundTaskRecord, TasksLedger } from './ledger.js';

const MAX_REPORT_CHARS = 4_000;
const MAX_SUMMARY_CHARS = 3_500;
const LIST_PREVIEW_CHARS = 200;
const STOP_DRAIN_TIMEOUT_MS = 2_000;

export type SubagentState = {
  role: TaskKind | null;
  parentConversationId: string | null;
  parentPlanning: boolean;
  /** Durable host project cwd when this child is bound to an isolated LayerFS workspace (M1). */
  workspaceProjectCwd?: string | null;
  /** Durable LayerFS mount path when this child is bound to an isolated workspace (M1). */
  workspaceMountPath?: string | null;
  workspaceBranch?: string | null;
};

export type BackgroundTaskItem = {
  taskId: string;
  childRequestId: string;
  kind: TaskKind;
  description: string;
  prompt: string;
};

export type BackgroundDispatchContext = {
  outreachOrigin: TaskOrigin;
  ownerConversationId: string;
  parentRequestId: string | null;
  parentPlanning: boolean;
  parentAgent: Agent;
  projectCwd: string | null;
  items: readonly BackgroundTaskItem[];
};

export function boundSummary(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_SUMMARY_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_SUMMARY_CHARS - 3).trimEnd()}...`;
}

/** Deterministic report rendered strictly from persisted row fields, capped at 4,000 characters. */
export function renderBackgroundTaskReport(row: BackgroundTaskRecord): string {
  const header = `[Background task ${row.status} · ${row.id} · ${row.description}]`;
  const meta = `Source: background task report (not from the owner)\nKind: ${row.kind}`;
  const body =
    row.status === 'finished'
      ? row.resultSummary?.trim() || 'The subagent finished without an answer.'
      : `Error: ${row.error?.trim() || 'The subagent stopped without an answer.'}`;
  const full = `${header}\n${meta}\n\n${body}`.trim();
  if (full.length <= MAX_REPORT_CHARS) return full;
  return `${full.slice(0, MAX_REPORT_CHARS - 3).trimEnd()}...`;
}

/** Legacy report format emitted before typed report identity (used to reconcile pre-upgrade admissions). */
export function renderLegacyBackgroundTaskReport(row: BackgroundTaskRecord): string {
  const header = `[Background task ${row.status} · ${row.id} · ${row.description}]`;
  const meta = `Kind: ${row.kind}`;
  const body =
    row.status === 'finished'
      ? row.resultSummary?.trim() || 'The subagent finished without an answer.'
      : `Error: ${row.error?.trim() || 'The subagent stopped without an answer.'}`;
  const full = `${header}\n${meta}\n\n${body}`.trim();
  if (full.length <= MAX_REPORT_CHARS) return full;
  return `${full.slice(0, MAX_REPORT_CHARS - 3).trimEnd()}...`;
}

function isoOrDash(ts: number | null): string {
  return ts === null ? '-' : new Date(ts).toISOString();
}

function previewText(text: string | null): string {
  if (!text) return '';
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= LIST_PREVIEW_CHARS) return singleLine;
  return `${singleLine.slice(0, LIST_PREVIEW_CHARS - 3).trimEnd()}...`;
}

export function formatTaskList(rows: readonly BackgroundTaskRecord[]): string {
  if (rows.length === 0) return 'No background tasks for this conversation.';
  return rows
    .map(row => {
      const lines = [
        `- ${row.id} [${row.status}] (${row.kind}) ${row.description}`,
        `  created: ${isoOrDash(row.createdAt)} | started: ${isoOrDash(row.startedAt)} | ended: ${isoOrDash(row.endedAt)}`,
      ];
      if (row.resultSummary) lines.push(`  summary: ${previewText(row.resultSummary)}`);
      else if (row.error) lines.push(`  error: ${previewText(row.error)}`);
      return lines.join('\n');
    })
    .join('\n');
}

export function formatTaskDetail(row: BackgroundTaskRecord): string {
  const lines = [
    `Task: ${row.id}`,
    `Status: ${row.status}`,
    `Kind: ${row.kind}`,
    `Description: ${row.description}`,
    `Created: ${isoOrDash(row.createdAt)}`,
    `Started: ${isoOrDash(row.startedAt)}`,
    `Ended: ${isoOrDash(row.endedAt)}`,
    `Reported: ${isoOrDash(row.reportedAt)}`,
  ];
  if (row.childConversationId) lines.push(`Child conversation: ${row.childConversationId}`);
  if (row.resultSummary) lines.push(`\nSummary:\n${row.resultSummary}`);
  if (row.error) lines.push(`\nError:\n${row.error}`);
  return lines.join('\n');
}

export function formatDispatchResult(rows: readonly BackgroundTaskRecord[]): string {
  const startedCount = rows.filter(row => row.status !== 'failed').length;
  const failedCount = rows.length - startedCount;
  const header =
    rows.length === 1
      ? rows[0]!.status === 'failed'
        ? 'Failed to start background task:'
        : 'Started background task:'
      : failedCount === 0
        ? `Started ${rows.length} background tasks:`
        : startedCount === 0
          ? `Failed to start ${rows.length} background tasks:`
          : `Started ${startedCount} of ${rows.length} background tasks (${failedCount} failed):`;
  const body = rows
    .map(row => {
      const base = `- ${row.id} [${row.status}] (${row.kind}) ${row.description}`;
      return row.status === 'failed' && row.error ? `${base} — ${previewText(row.error)}` : base;
    })
    .join('\n');
  const footer =
    startedCount === 0
      ? 'Check details with task({ action: "list" }) or task({ action: "get", taskId: "<id>" }).'
      : 'Completion reports will be delivered automatically when each task finishes. ' +
        'Check status with task({ action: "list" }) or task({ action: "get", taskId: "<id>" }), ' +
        'or cancel with task({ action: "stop", taskId: "<id>" }).';
  return `${header}\n${body}\n\n${footer}`;
}

export type BackgroundManagerDeps = {
  ctx: ModuleContext;
  getLedger: () => TasksLedger | undefined;
  subagentDoc: ConversationDocToken<SubagentState>;
  toolsFor: (
    kind: TaskKind,
    parentPlanning: boolean,
    offered: readonly ToolRegistration[],
  ) => ToolRegistration[];
  childInstructions: (item: { kind: TaskKind }, isolated: boolean) => string;
};

export function createBackgroundTaskManager(deps: BackgroundManagerDeps) {
  const { ctx, getLedger, subagentDoc, toolsFor, childInstructions } = deps;
  const conversations = () => ctx.use('conversations');

  const dispatchListeners = new Set<(task: BackgroundTaskRecord) => void>();
  function notifyDispatch(row: BackgroundTaskRecord) {
    for (const listener of dispatchListeners) {
      try { listener(row); } catch { console.error('Task dispatch observer failed'); }
    }
  }
  const taskLocks = new Map<string, Promise<unknown>>();
  const activeWatchers = new Set<string>();
  const inFlightReconciles = new Set<Promise<void>>();
  let stopController = new AbortController();
  let stopped = false;
  let unsubscribeRecovered: (() => void) | undefined;
  let legacyRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let legacyRetryDelayMs = 50;
  let inFlightLegacyReconcile: Promise<void> | undefined;

  function clearLegacyRetryTimer(): void {
    if (legacyRetryTimer !== undefined) {
      clearTimeout(legacyRetryTimer);
      legacyRetryTimer = undefined;
    }
  }

  function scheduleLegacyRetry(): void {
    if (stopped || legacyRetryTimer !== undefined) return;
    const delay = legacyRetryDelayMs;
    legacyRetryDelayMs = Math.min(legacyRetryDelayMs * 2, 5_000);
    legacyRetryTimer = setTimeout(() => {
      legacyRetryTimer = undefined;
      if (stopped) return;
      void reconcileLegacyReports();
    }, delay);
    legacyRetryTimer.unref?.();
  }

  const modelsReady = () => !ctx.has('models') || ctx.use('models').readiness() === 'ready';

  async function withTaskLock<T>(taskId: string, fn: () => Promise<T>): Promise<T> {
    const prev = taskLocks.get(taskId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const current = prev.then(() => gate);
    taskLocks.set(taskId, current);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (taskLocks.get(taskId) === current) taskLocks.delete(taskId);
    }
  }

  async function drainTaskLocks(): Promise<void> {
    while (taskLocks.size > 0) {
      await Promise.allSettled([...taskLocks.values()]);
    }
  }

  async function cleanupStoppedTaskUnlocked(
    row: BackgroundTaskRecord,
    options?: { preResume?: boolean },
  ): Promise<void> {
    if (!getLedger() || stopped || stopController.signal.aborted) return;

    let childNativeId = row.childNativeId as Conversation['id'] | null;
    let childConversationId = row.childConversationId;
    if (childNativeId === null || !childConversationId) {
      // Distinguish confirmed absence (undefined) from transient operational errors (thrown).
      const discovered = await conversations().findBackgroundChild(row.id);
      if (discovered) {
        childNativeId = discovered.nativeId;
        childConversationId = discovered.conversationId;
      }
    }

    if (stopped || stopController.signal.aborted) return;

    if (childNativeId !== null) {
      const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT);
      if (handle) {
        if (
          options?.preResume ||
          (await ctx.harness().inspect(BACKGROUND_CONTEXT)).scheduling === 'paused'
        ) {
          await abortConversationWhilePaused(ctx.harness(), childNativeId);
        } else {
          const abortCtx = withAbortSignal(stopController.signal, BACKGROUND_CONTEXT);
          await handle.abort(abortCtx);
        }
      }
    }

    if (stopped || stopController.signal.aborted) return;

    if (childConversationId && ctx.has('processes')) {
      await ctx.use('processes').killForChild(childConversationId);
    }

    if (stopped || stopController.signal.aborted) return;
    getLedger()?.clearCleanupPending(row.id);
  }

  async function deliverReportUnlocked(taskId: string): Promise<void> {
    const ledger = getLedger();
    if (!ledger || stopped) return;
    if (!modelsReady()) return;
    const row = ledger.get(taskId);
    if (!row || row.reportedAt !== null) return;
    if (row.status !== 'finished' && row.status !== 'failed') return;

    const message = renderBackgroundTaskReport(row);
    const legacyMessage = renderLegacyBackgroundTaskReport(row);
    try {
      await conversations().admitInternalReport({
        conversationId: row.ownerConversationId,
        requestId: row.reportRequestId,
        message,
        legacyMessage,
        report: {
          taskId: row.id,
          status: row.status,
          kind: row.kind,
          description: row.description,
        },
      });
      if (!stopped) getLedger()?.markReported(row.id);
    } catch (error) {
      if (error instanceof ModuleError) {
        if (error.code === 'conversation_archived' || error.code === 'unknown_conversation') {
          if (!stopped) getLedger()?.markReported(row.id, { note: `report_skipped:${error.code}` });
          return;
        }
        if (error.code === 'agent_not_configured' || error.code === 'runtime_unavailable') {
          return;
        }
      }
      if (!stopped) {
        console.error(
          'background task report delivery failed',
          error instanceof Error ? error.name : 'Error',
        );
      }
    }
  }

  async function finalizeFromSubmissionUnlocked(
    taskId: string,
    childConversationId: string,
    childRequestId: string,
    outcome: SettledSubmissionRecord,
  ): Promise<void> {
    const ledger = getLedger();
    if (!ledger || stopped) return;
    const current = ledger.get(taskId);
    if (!current || current.status === 'stopped') return;
    if (current.status !== 'queued' && current.status !== 'running') return;

    if (outcome.status !== 'done') {
      if (outcome.reason === 'aborted' && ctx.has('processes')) {
        await ctx.use('processes').killForChild(childConversationId).catch(() => {});
      }
      if (stopped) return;
      const errorText = `The subagent stopped without an answer (${outcome.reason}).`;
      if (getLedger()?.fail(taskId, errorText)) {
        await deliverReportUnlocked(taskId);
      }
      return;
    }

    const childResult = await conversations().requestResult(childConversationId, childRequestId);
    if (stopped) return;
    if (childResult.status !== 'answered') {
      const detail = childResult.truncation ? `length_${childResult.truncation}` : childResult.status;
      const errorText = `The subagent stopped without an answer (${detail}).`;
      if (getLedger()?.fail(taskId, errorText)) {
        await deliverReportUnlocked(taskId);
      }
      return;
    }

    const answer =
      childResult.finalAnswer || childResult.reply || 'The subagent finished without an answer.';
    if (getLedger()?.finish(taskId, boundSummary(answer))) {
      await deliverReportUnlocked(taskId);
    }
  }

  function watchSubmission(
    taskId: string,
    childConversationId: string,
    childRequestId: string,
    submission: Submission,
  ): void {
    if (stopped || activeWatchers.has(taskId)) return;
    activeWatchers.add(taskId);
    const waitCtx = withAbortSignal(stopController.signal, BACKGROUND_CONTEXT);
    void (async () => {
      try {
        const outcome = await submission.wait(waitCtx);
        if (stopped) return;
        await withTaskLock(taskId, () =>
          finalizeFromSubmissionUnlocked(taskId, childConversationId, childRequestId, outcome),
        );
      } catch (error) {
        if (stopped || stopController.signal.aborted) return;
        await withTaskLock(taskId, async () => {
          const ledger = getLedger();
          if (!ledger || stopped) return;
          const current = ledger.get(taskId);
          if (!current || (current.status !== 'queued' && current.status !== 'running')) return;
          const message = error instanceof Error ? error.message : String(error);
          if (ledger.fail(taskId, message)) {
            await deliverReportUnlocked(taskId);
          }
        });
      } finally {
        activeWatchers.delete(taskId);
      }
    })().catch(error => {
      if (!stopped) {
        console.error(
          'background task watcher failed',
          taskId,
          error instanceof Error ? error.name : 'Error',
        );
      }
    });
  }

  async function dispatchOne(
    input: BackgroundDispatchContext,
    item: BackgroundTaskItem,
  ): Promise<BackgroundTaskRecord> {
    const initialLedger = getLedger();
    if (!initialLedger) throw new Error('Background task ledger is not open.');

    const queued = initialLedger.insertQueued({
      id: item.taskId,
      ownerConversationId: input.ownerConversationId,
      parentRequestId: input.parentRequestId,
      outreachOrigin: input.outreachOrigin,
      childRequestId: item.childRequestId,
      kind: item.kind,
      description: item.description,
      prompt: item.prompt,
    });

    notifyDispatch(queued);
    return withTaskLock(item.taskId, async () => {
      const startLedger = getLedger();
      if (!startLedger) throw new Error('Background task ledger is not open.');
      const current = startLedger.get(item.taskId);
      if (!current) throw new Error(`Background task ${item.taskId} disappeared.`);
      if (current.status !== 'queued') return current;

      try {
        let childNativeId = current.childNativeId as Conversation['id'] | null;
        let childConversationId = current.childConversationId;

        if (childNativeId === null || !childConversationId) {
          const existing = await conversations().findBackgroundChild(item.taskId);
          if (existing) {
            childNativeId = existing.nativeId;
            childConversationId = existing.conversationId;
          } else {
            const offeredTools = toolsFor(item.kind, input.parentPlanning, input.parentAgent.tools);
            const childCwd = input.projectCwd ?? undefined;
            let createdConversationId = '';
            const created = await ctx.harness().createConversation(
              {
                ownership: { kind: 'ownerless' },
                agent: {
                  ...(input.parentAgent.model ? { model: input.parentAgent.model } : {}),
                  thinkingLevel: input.parentAgent.thinkingLevel,
                  tools: offeredTools,
                  instructions: childInstructions(item, false),
                  ...(childCwd ? { cwd: childCwd } : {}),
                },
                init: async (tx, native) => {
                  const subDoc = await tx.doc(subagentDoc, native);
                  subDoc.role = item.kind;
                  subDoc.parentConversationId = input.ownerConversationId;
                  subDoc.parentPlanning = input.parentPlanning;
                  createdConversationId = await conversations().child(tx, native, {
                    parent: input.ownerConversationId,
                    title: item.description,
                    requestId: item.childRequestId,
                    message: item.prompt,
                    backgroundTaskId: item.taskId,
                  });
                },
              },
              BACKGROUND_CONTEXT,
            );
            childNativeId = created.id;
            childConversationId = createdConversationId;
          }
          const postChildLedger = getLedger();
          if (!postChildLedger || stopped) return current;
          postChildLedger.setChild(item.taskId, childConversationId, childNativeId);
        }

        const afterChild = getLedger()?.get(item.taskId);
        if (!afterChild || (afterChild.status !== 'queued' && afterChild.status !== 'running')) {
          return afterChild ?? current;
        }

        const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT);
        if (!handle) throw new Error('Background subagent conversation is unavailable.');
        const submission = await handle.submit(
          { type: 'input', content: item.prompt, requestId: item.childRequestId },
          BACKGROUND_CONTEXT,
        );
        const postSubmitLedger = getLedger();
        if (!postSubmitLedger || stopped) return afterChild;
        postSubmitLedger.markRunning(item.taskId, { childConversationId, childNativeId });
        watchSubmission(item.taskId, childConversationId, item.childRequestId, submission);
        const running = postSubmitLedger.get(item.taskId)!;
        notifyDispatch(running);
        return running;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const errLedger = getLedger();
        if (errLedger && !stopped) {
          if (errLedger.fail(item.taskId, message)) {
            await deliverReportUnlocked(item.taskId);
          }
          const failedRow = errLedger.get(item.taskId);
          if (failedRow) return failedRow;
        }
        throw error;
      }
    });
  }

  async function dispatch(input: BackgroundDispatchContext): Promise<BackgroundTaskRecord[]> {
    const normalizedItems = input.items.map(item => {
      const description = item.description.trim();
      if (description.length === 0 || description.length > TASK_LIMITS.description) {
        throw new Error(
          `Each background task requires a non-empty description (1-${TASK_LIMITS.description} characters).`,
        );
      }
      if (item.prompt.trim().length === 0 || item.prompt.length > TASK_LIMITS.prompt) {
        throw new Error(
          `Each background task requires a non-empty prompt (1-${TASK_LIMITS.prompt} characters).`,
        );
      }
      return { ...item, description };
    });
    return Promise.all(normalizedItems.map(item => dispatchOne(input, item)));
  }

  function listTasksForBriefing(options?: TaskBriefingOptions): BackgroundTaskRecord[] {
    const ledger = getLedger();
    if (!ledger) return [];
    return ledger.listTasksForBriefing(options);
  }

  function listTasks(ownerConversationId: string, options?: { limit?: number }): BackgroundTaskRecord[] {
    const ledger = getLedger();
    if (!ledger) return [];
    return ledger.listByOwner(ownerConversationId, options);
  }

  function getTask(ownerConversationId: string, taskId: string): BackgroundTaskRecord | undefined {
    const ledger = getLedger();
    if (!ledger) return undefined;
    const row = ledger.get(taskId);
    return row?.ownerConversationId === ownerConversationId ? row : undefined;
  }

  async function stopTask(
    ownerConversationId: string,
    taskId: string,
  ): Promise<BackgroundTaskRecord | undefined> {
    const initialLedger = getLedger();
    if (!initialLedger) return undefined;
    const initial = initialLedger.get(taskId);
    if (!initial || initial.ownerConversationId !== ownerConversationId) return undefined;

    return withTaskLock(taskId, async () => {
      const ledger = getLedger();
      if (!ledger) return undefined;
      const current = ledger.get(taskId);
      if (!current || current.ownerConversationId !== ownerConversationId) return undefined;
      if (current.status === 'queued' || current.status === 'running') {
        ledger.stop(taskId);
      }
      const after = ledger.get(taskId)!;
      if (after.status === 'stopped' && after.cleanupPending) {
        try {
          await cleanupStoppedTaskUnlocked(after);
        } catch (error) {
          if (!stopped) {
            console.error(
              'background task stop cleanup failed',
              taskId,
              error instanceof Error ? error.name : 'Error',
            );
          }
        }
      }
      return getLedger()?.get(taskId) ?? after;
    });
  }

  /**
   * Synchronous on-demand resolver for unmigrated legacy background task reports (both original owner
   * conversations and pre-upgrade forks), using verified `tasks.sqlite` `report_request_id` linkage.
   */
  function resolveLegacyReport(lookup: LegacyReportLookup): InternalReportMeta | undefined {
    const ledger = getLedger();
    if (!ledger) return undefined;
    const task = ledger.getByReportRequestId(lookup.requestId);
    if (!task || (task.status !== 'finished' && task.status !== 'failed')) return undefined;
    if ((lookup.images ?? 0) !== 0 || (lookup.files?.length ?? 0) !== 0) return undefined;
    if (lookup.message !== renderLegacyBackgroundTaskReport(task)) return undefined;
    if (lookup.inherited) {
      // Pre-upgrade forks omitted `mode` on inherited admissions.
      if (lookup.mode !== undefined && lookup.mode !== 'followUp') return undefined;
    } else {
      if (lookup.conversationId !== task.ownerConversationId) return undefined;
      if (lookup.mode !== 'followUp') return undefined;
    }
    return {
      taskId: task.id,
      status: task.status,
      kind: task.kind,
      description: task.description,
    };
  }

  async function reconcileLegacyReports(): Promise<void> {
    if (inFlightLegacyReconcile) return inFlightLegacyReconcile;
    const run = (async () => {
      const ledger = getLedger();
      if (!ledger || stopped) return;
      let hadFailure = false;
      for (const row of ledger.listReportableTerminal()) {
        if (stopped) return;
        if (row.status !== 'finished' && row.status !== 'failed') continue;
        try {
          await conversations().reconcileLegacyReport({
            conversationId: row.ownerConversationId,
            requestId: row.reportRequestId,
            legacyMessage: renderLegacyBackgroundTaskReport(row),
            report: {
              taskId: row.id,
              status: row.status,
              kind: row.kind,
              description: row.description,
            },
          });
        } catch (error) {
          if (error instanceof ModuleError && error.code === 'unknown_conversation') continue;
          hadFailure = true;
          if (!stopped) {
            console.error(
              'background task legacy report reconciliation failed',
              row.id,
              error instanceof Error ? error.name : 'Error',
            );
          }
        }
      }
      if (hadFailure) {
        scheduleLegacyRetry();
      } else {
        legacyRetryDelayMs = 50;
        clearLegacyRetryTimer();
      }
    })();
    inFlightLegacyReconcile = run;
    inFlightReconciles.add(run);
    try {
      await run;
    } finally {
      inFlightReconciles.delete(run);
      if (inFlightLegacyReconcile === run) inFlightLegacyReconcile = undefined;
    }
  }

  /**
   * Contributes to `'conversations.preResume'` so stopped tasks with `cleanup_pending = 1` have
   * their queued submissions withdrawn and live tasks abort-marked BEFORE `harness().resume()`
   * enables scheduling. Never calls `resume()`. Any pre-resume cleanup failure propagates so
   * scheduling remains paused until cleanup succeeds on retry.
   */
  async function prepareRecovery(): Promise<void> {
    const ledger = getLedger();
    if (!ledger || stopped) return;

    let firstCleanupError: unknown;
    for (const row of ledger.listCleanupPending()) {
      if (stopped) return;
      try {
        await withTaskLock(row.id, async () => {
          const current = getLedger()?.get(row.id);
          if (!current || !current.cleanupPending || stopped) return;
          await cleanupStoppedTaskUnlocked(current, { preResume: true });
        });
      } catch (error) {
        firstCleanupError ??= error;
        if (!stopped) {
          console.error(
            'background task pre-resume cleanup failed',
            row.id,
            error instanceof Error ? error.name : 'Error',
          );
        }
      }
    }

    if (firstCleanupError !== undefined) throw firstCleanupError;
    if (!stopped && (getLedger()?.listCleanupPending().length ?? 0) > 0) {
      throw new Error('background_task_cleanup_pending');
    }

    // Upgrade pre-typed-identity legacy report admissions (including pre-upgrade forks) without
    // enabling scheduling; any transient migration error schedules an independent retry.
    await reconcileLegacyReports();
  }

  async function reconcileAll(): Promise<void> {
    const ledger = getLedger();
    if (!ledger || stopped) return;

    // 1. Finish any remaining pending cleanups for stopped tasks.
    for (const row of ledger.listCleanupPending()) {
      if (stopped) return;
      try {
        await withTaskLock(row.id, async () => {
          const current = getLedger()?.get(row.id);
          if (!current || !current.cleanupPending || stopped) return;
          await cleanupStoppedTaskUnlocked(current);
        });
      } catch (error) {
        if (!stopped) {
          console.error(
            'background task cleanup reconciliation failed',
            row.id,
            error instanceof Error ? error.name : 'Error',
          );
        }
      }
    }

    // Never attach live watchers, submit work, or report while any stopped child still awaits cleanup.
    if (stopped || (getLedger()?.listCleanupPending().length ?? 0) > 0) return;

    // When models are ready, ensure conversations recovery (including pre-resume hooks and resume())
    // has completed before starting live watchers or delivering reports.
    if (modelsReady()) {
      const recovered = await conversations().ensureRecovered();
      if (!recovered || stopped) return;
    }

    // 2. Resume or finalize queued / running tasks.
    for (const row of ledger.listUnsettled()) {
      if (stopped) return;
      try {
        await withTaskLock(row.id, async () => {
          const currentLedger = getLedger();
          if (!currentLedger || stopped) return;
          let current = currentLedger.get(row.id);
          if (!current || (current.status !== 'queued' && current.status !== 'running')) return;

          if (current.childNativeId === null || !current.childConversationId) {
            // Do not swallow errors: only confirmed absence (undefined) fails the task.
            const discovered = await conversations().findBackgroundChild(current.id);
            if (stopped) return;
            const postDiscoverLedger = getLedger();
            if (!postDiscoverLedger) return;
            if (discovered) {
              postDiscoverLedger.setChild(current.id, discovered.conversationId, discovered.nativeId);
              current = postDiscoverLedger.get(current.id)!;
            } else {
              if (postDiscoverLedger.fail(current.id, 'interrupted_before_start')) {
                await deliverReportUnlocked(current.id);
              }
              return;
            }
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
          if (stopped) return;

          if (!submission && !conversationMissing && current.status === 'queued') {
            if (!modelsReady()) return;
            const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT);
            if (stopped) return;
            if (handle) {
              submission = await handle.submit(
                { type: 'input', content: current.prompt, requestId: current.childRequestId },
                BACKGROUND_CONTEXT,
              );
            }
          }

          if (!submission) {
            const missingLedger = getLedger();
            if (!missingLedger || stopped) return;
            if (missingLedger.fail(current.id, 'missing_child_submission')) {
              await deliverReportUnlocked(current.id);
            }
            return;
          }

          const record = await submission.status(BACKGROUND_CONTEXT);
          if (stopped) return;
          if (record.status === 'done' || record.status === 'unanswered') {
            await finalizeFromSubmissionUnlocked(
              current.id,
              childConversationId,
              current.childRequestId,
              record,
            );
            return;
          }

          // Defer attaching watchers (`submission.wait()` enables scheduling) until models are ready.
          if (!modelsReady()) return;

          const liveLedger = getLedger();
          if (!liveLedger || stopped) return;
          liveLedger.markRunning(current.id, { childConversationId, childNativeId });
          watchSubmission(current.id, childConversationId, current.childRequestId, submission);
        });
      } catch (error) {
        if (!stopped) {
          console.error(
            'background task unsettled reconciliation failed',
            row.id,
            error instanceof Error ? error.name : 'Error',
          );
        }
      }
    }

    // 3. Retry any pending legacy report migrations independently of report delivery.
    await reconcileLegacyReports();
    if (stopped) return;

    // 4. Deliver reports for finished / failed tasks that were not yet reported.
    if (!modelsReady()) return;
    for (const row of ledger.listUnreported()) {
      if (stopped) return;
      try {
        await withTaskLock(row.id, () => deliverReportUnlocked(row.id));
      } catch (error) {
        if (!stopped) {
          console.error(
            'background task report reconciliation failed',
            row.id,
            error instanceof Error ? error.name : 'Error',
          );
        }
      }
    }
  }

  function launchReconcile(label: string): Promise<void> {
    const run = (async () => {
      await conversations().recovered();
      if (stopped) return;
      await reconcileAll();
    })().catch(error => {
      if (!stopped) {
        console.error(label, error instanceof Error ? error.name : 'Error');
      }
    });
    inFlightReconciles.add(run);
    void run.finally(() => {
      inFlightReconciles.delete(run);
    });
    return run;
  }

  function start(): void {
    stopped = false;
    stopController = new AbortController();
  }

  function ready(): void {
    unsubscribeRecovered = conversations().onRecovered(() => {
      if (stopped) return;
      void launchReconcile('background task post-recovery reconciliation failed');
    });

    if (ctx.has('models')) {
      ctx.use('models').onChange(async () => {
        if (stopped || ctx.use('models').readiness() !== 'ready') return;
        await launchReconcile('background task model-ready reconciliation failed');
      });
    }

    void launchReconcile('background task reconciliation failed');
  }

  async function stop(): Promise<void> {
    stopped = true;
    clearLegacyRetryTimer();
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
        Promise.allSettled([...inFlightReconciles, drainTaskLocks()]),
        timeout,
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  return {
    dispatch,
    onDispatch(listener: (task: BackgroundTaskRecord) => void) {
      dispatchListeners.add(listener);
      return () => dispatchListeners.delete(listener);
    },
    listTasks,
    listTasksForBriefing,
    getTask,
    stopTask,
    resolveLegacyReport,
    prepareRecovery,
    start,
    ready,
    stop,
  };
}
