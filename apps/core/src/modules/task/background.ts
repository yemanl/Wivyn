import { withAbortSignal } from '@earendil-works/chord/context';
import type {
  Agent,
  Conversation,
  ConversationDocToken,
  SettledSubmissionRecord,
  Submission,
  ToolRegistration,
} from '@earendil-works/pi-durable';
import type { TaskKind } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, type ModuleContext, ModuleError } from '../../runtime/module.js';
import type { BackgroundTaskRecord, TasksLedger } from './ledger.js';

const MAX_REPORT_CHARS = 4_000;
const MAX_SUMMARY_CHARS = 3_500;
const LIST_PREVIEW_CHARS = 200;

export type SubagentState = {
  role: TaskKind | null;
  parentConversationId: string | null;
  parentPlanning: boolean;
};

export type BackgroundTaskItem = {
  taskId: string;
  childRequestId: string;
  kind: TaskKind;
  description: string;
  prompt: string;
};

export type BackgroundDispatchContext = {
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
  const header =
    rows.length === 1
      ? 'Started background task:'
      : `Started ${rows.length} background tasks:`;
  const body = rows
    .map(row => `- ${row.id} [${row.status}] (${row.kind}) ${row.description}`)
    .join('\n');
  const footer =
    'Completion reports will be delivered automatically when each task finishes. ' +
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

  const taskLocks = new Map<string, Promise<unknown>>();
  const activeWatchers = new Set<string>();
  let stopController = new AbortController();
  let stopped = false;
  let reconcilePromise: Promise<void> | undefined;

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

  async function cleanupStoppedTaskUnlocked(row: BackgroundTaskRecord): Promise<void> {
    const ledger = getLedger();
    if (!ledger || stopped) return;

    let childNativeId = row.childNativeId as Conversation['id'] | null;
    let childConversationId = row.childConversationId;
    if (childNativeId === null || !childConversationId) {
      const discovered = await conversations().findBackgroundChild(row.id).catch(() => undefined);
      if (discovered) {
        childNativeId = discovered.nativeId;
        childConversationId = discovered.conversationId;
      }
    }

    if (childNativeId !== null) {
      const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT).catch(() => undefined);
      await handle?.abort(BACKGROUND_CONTEXT).catch(() => {});
    }
    if (childConversationId && ctx.has('processes')) {
      await ctx.use('processes').killForChild(childConversationId).catch(() => {});
    }
    ledger.clearCleanupPending(row.id);
  }

  async function deliverReportUnlocked(taskId: string): Promise<void> {
    const ledger = getLedger();
    if (!ledger || stopped) return;
    const row = ledger.get(taskId);
    if (!row || row.reportedAt !== null) return;
    if (row.status !== 'finished' && row.status !== 'failed') return;

    const message = renderBackgroundTaskReport(row);
    try {
      await conversations().admitInternalReport({
        conversationId: row.ownerConversationId,
        requestId: row.reportRequestId,
        message,
      });
      ledger.markReported(row.id);
    } catch (error) {
      if (error instanceof ModuleError) {
        if (error.code === 'conversation_archived' || error.code === 'unknown_conversation') {
          ledger.markReported(row.id, { note: `report_skipped:${error.code}` });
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
      const errorText = `The subagent stopped without an answer (${outcome.reason}).`;
      if (ledger.fail(taskId, errorText)) {
        await deliverReportUnlocked(taskId);
      }
      return;
    }

    const childResult = await conversations().requestResult(childConversationId, childRequestId);
    if (childResult.status !== 'answered') {
      const detail = childResult.truncation ? `length_${childResult.truncation}` : childResult.status;
      const errorText = `The subagent stopped without an answer (${detail}).`;
      if (ledger.fail(taskId, errorText)) {
        await deliverReportUnlocked(taskId);
      }
      return;
    }

    const { messages } = await conversations().messages(childConversationId);
    const answer =
      messages.filter(m => m.role === 'wivyn').at(-1)?.text ||
      childResult.reply ||
      'The subagent finished without an answer.';
    if (ledger.finish(taskId, boundSummary(answer))) {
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
    })();
  }

  async function dispatchOne(
    input: BackgroundDispatchContext,
    item: BackgroundTaskItem,
  ): Promise<BackgroundTaskRecord> {
    const ledger = getLedger();
    if (!ledger) throw new Error('Background task ledger is not open.');

    ledger.insertQueued({
      id: item.taskId,
      ownerConversationId: input.ownerConversationId,
      parentRequestId: input.parentRequestId,
      childRequestId: item.childRequestId,
      kind: item.kind,
      description: item.description,
      prompt: item.prompt,
    });

    return withTaskLock(item.taskId, async () => {
      const current = ledger.get(item.taskId);
      if (!current) throw new Error(`Background task ${item.taskId} disappeared.`);
      if (current.status !== 'queued') return current;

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
        ledger.setChild(item.taskId, childConversationId, childNativeId);
      }

      const afterChild = ledger.get(item.taskId);
      if (!afterChild || (afterChild.status !== 'queued' && afterChild.status !== 'running')) {
        return afterChild ?? current;
      }

      const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT);
      if (!handle) throw new Error('Background subagent conversation is unavailable.');
      const submission = await handle.submit(
        { type: 'input', content: item.prompt, requestId: item.childRequestId },
        BACKGROUND_CONTEXT,
      );
      ledger.markRunning(item.taskId, { childConversationId, childNativeId });
      watchSubmission(item.taskId, childConversationId, item.childRequestId, submission);
      return ledger.get(item.taskId)!;
    });
  }

  async function dispatch(input: BackgroundDispatchContext): Promise<BackgroundTaskRecord[]> {
    return Promise.all(input.items.map(item => dispatchOne(input, item)));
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
    const ledger = getLedger();
    if (!ledger) return undefined;
    const initial = ledger.get(taskId);
    if (!initial || initial.ownerConversationId !== ownerConversationId) return undefined;

    return withTaskLock(taskId, async () => {
      const current = ledger.get(taskId);
      if (!current || current.ownerConversationId !== ownerConversationId) return undefined;
      if (current.status === 'queued' || current.status === 'running') {
        ledger.stop(taskId);
      }
      const after = ledger.get(taskId)!;
      if (after.status === 'stopped' && after.cleanupPending) {
        await cleanupStoppedTaskUnlocked(after);
      }
      return ledger.get(taskId);
    });
  }

  async function reconcileAll(): Promise<void> {
    const ledger = getLedger();
    if (!ledger || stopped) return;

    // 1. Finish pending cleanups for stopped tasks.
    for (const row of ledger.listCleanupPending()) {
      if (stopped) return;
      await withTaskLock(row.id, async () => {
        const current = getLedger()?.get(row.id);
        if (!current || !current.cleanupPending || stopped) return;
        await cleanupStoppedTaskUnlocked(current);
      });
    }

    // 2. Resume or finalize queued / running tasks.
    for (const row of ledger.listUnsettled()) {
      if (stopped) return;
      await withTaskLock(row.id, async () => {
        const currentLedger = getLedger();
        if (!currentLedger || stopped) return;
        let current = currentLedger.get(row.id);
        if (!current || (current.status !== 'queued' && current.status !== 'running')) return;

        if (current.childNativeId === null || !current.childConversationId) {
          const discovered = await conversations().findBackgroundChild(current.id).catch(() => undefined);
          if (discovered) {
            currentLedger.setChild(current.id, discovered.conversationId, discovered.nativeId);
            current = currentLedger.get(current.id)!;
          } else {
            if (currentLedger.fail(current.id, 'interrupted_before_start')) {
              await deliverReportUnlocked(current.id);
            }
            return;
          }
        }

        const childConversationId = current.childConversationId!;
        const childNativeId = current.childNativeId as Conversation['id'];
        let submission = await conversations()
          .submission(childConversationId, current.childRequestId)
          .catch(() => undefined);

        if (!submission && current.status === 'queued') {
          if (ctx.has('models') && ctx.use('models').readiness() !== 'ready') return;
          const handle = await ctx.harness().conversation(childNativeId, BACKGROUND_CONTEXT);
          if (handle) {
            submission = await handle.submit(
              { type: 'input', content: current.prompt, requestId: current.childRequestId },
              BACKGROUND_CONTEXT,
            );
          }
        }

        if (!submission) {
          if (currentLedger.fail(current.id, 'missing_child_submission')) {
            await deliverReportUnlocked(current.id);
          }
          return;
        }

        const record = await submission.status(BACKGROUND_CONTEXT);
        if (record.status === 'done' || record.status === 'unanswered') {
          await finalizeFromSubmissionUnlocked(
            current.id,
            childConversationId,
            current.childRequestId,
            record,
          );
          return;
        }

        currentLedger.markRunning(current.id, { childConversationId, childNativeId });
        watchSubmission(current.id, childConversationId, current.childRequestId, submission);
      });
    }

    // 3. Deliver reports for finished / failed tasks that were not yet reported.
    for (const row of ledger.listUnreported()) {
      if (stopped) return;
      await withTaskLock(row.id, () => deliverReportUnlocked(row.id));
    }
  }

  function start(): void {
    stopped = false;
    stopController = new AbortController();
  }

  function ready(): void {
    if (ctx.has('models')) {
      ctx.use('models').onChange(async () => {
        if (stopped || ctx.use('models').readiness() !== 'ready') return;
        await reconcileAll().catch(error => {
          if (!stopped) {
            console.error(
              'background task model-ready reconciliation failed',
              error instanceof Error ? error.name : 'Error',
            );
          }
        });
      });
    }

    reconcilePromise = (async () => {
      await conversations().recovered();
      if (stopped) return;
      await reconcileAll();
    })().catch(error => {
      if (!stopped) {
        console.error(
          'background task reconciliation failed',
          error instanceof Error ? error.name : 'Error',
        );
      }
    });
  }

  async function stop(): Promise<void> {
    stopped = true;
    stopController.abort();
    await reconcilePromise?.catch(() => {});
    await drainTaskLocks();
  }

  return {
    dispatch,
    listTasks,
    getTask,
    stopTask,
    start,
    ready,
    stop,
  };
}
