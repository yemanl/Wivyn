import { LiveDoc, type Conversation } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT, type ModuleContext, ModuleError } from '../../runtime/module.js';

const TASK_REPORT_ENTRY_KIND = 'wivyn.task-report' as const;
import {
  renderCoalescedMailboxMessages,
  renderInterAgentPlainText,
} from './helpers.js';
import {
  deterministicUuidV5,
  reportRequestIdFor,
  type MailboxMessageRecord,
  type TasksLedger,
} from './ledger.js';
import { taskNameOf } from './paths.js';

const DEFAULT_COALESCE_WINDOW_MS = 40;
const RETRY_BASE_MS = 250;
const RETRY_MAX_MS = 5_000;
const MAX_RETRY_ATTEMPTS = 10;

export type MailboxProvenancePayload = {
  readonly taskId: string;
  readonly status: 'finished' | 'failed';
  readonly kind: 'subagent';
  readonly description: string;
  readonly senderPath: string;
  readonly recipientPath: string;
  readonly messageKind: 'NEW_TASK' | 'MESSAGE' | 'FINAL_ANSWER';
  readonly originRequestId: string | null;
  readonly subagentTurnNumber: number | null;
};

function parseProvenance(raw: string): MailboxProvenancePayload | undefined {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return undefined;
    return parsed as MailboxProvenancePayload;
  } catch {
    return undefined;
  }
}

function isConversationIdleError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { name?: unknown; code?: unknown; message?: unknown };
  const name = typeof err.name === 'string' ? err.name : '';
  const code = typeof err.code === 'string' ? err.code : '';
  const msg = typeof err.message === 'string' ? err.message : '';
  return (
    name === 'ConversationIdle' ||
    code === 'ConversationIdle' ||
    /\bConversationIdle\b/i.test(msg)
  );
}

export function createMailboxWaiters() {
  const waiters = new Map<string, Set<() => void>>();

  const keyFor = (treeId: string, recipientAgentId: string) => `${treeId}\0${recipientAgentId}`;

  function notify(treeId: string, recipientAgentId: string): void {
    const set = waiters.get(keyFor(treeId, recipientAgentId));
    if (!set || set.size === 0) return;
    for (const wake of [...set]) {
      try {
        wake();
      } catch {
        /* ignore waiter errors */
      }
    }
  }

  function subscribe(treeId: string, recipientAgentId: string, onMessage: () => void): () => void {
    const key = keyFor(treeId, recipientAgentId);
    let set = waiters.get(key);
    if (!set) {
      set = new Set();
      waiters.set(key, set);
    }
    set.add(onMessage);
    return () => {
      const existing = waiters.get(key);
      if (!existing) return;
      existing.delete(onMessage);
      if (existing.size === 0) waiters.delete(key);
    };
  }

  function hasWaiters(treeId: string, recipientAgentId: string): boolean {
    return (waiters.get(keyFor(treeId, recipientAgentId))?.size ?? 0) > 0;
  }

  return { notify, subscribe, hasWaiters, clear: () => waiters.clear() };
}

export function createMailboxController(deps: {
  readonly ctx: ModuleContext;
  readonly getLedger: () => TasksLedger | undefined;
  readonly isStopped: () => boolean;
  readonly modelsReady: () => boolean;
  readonly waiters: ReturnType<typeof createMailboxWaiters>;
  readonly coalesceMs?: number | undefined;
}) {
  const { ctx, getLedger, isStopped, modelsReady, waiters } = deps;
  const coalesceMs = deps.coalesceMs ?? DEFAULT_COALESCE_WINDOW_MS;
  const conversations = () => ctx.use('conversations');

  const coalesceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const retryCounts = new Map<string, number>();
  const wakeQueues = new Map<string, Promise<unknown>>();

  function withTreeWakeLock<T>(treeId: string, fn: () => Promise<T>): Promise<T> {
    const prev = wakeQueues.get(treeId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const current = prev.then(() => gate);
    wakeQueues.set(treeId, current);
    return prev.then(fn).finally(() => {
      release();
      if (wakeQueues.get(treeId) === current) wakeQueues.delete(treeId);
    });
  }

  function clearTimers(): void {
    for (const t of coalesceTimers.values()) clearTimeout(t);
    coalesceTimers.clear();
    for (const t of retryTimers.values()) clearTimeout(t);
    retryTimers.clear();
    retryCounts.clear();
  }

  function resetBackoff(): void {
    retryCounts.clear();
  }

  function scheduleRetry(treeId: string): void {
    if (isStopped() || retryTimers.has(treeId)) return;
    const attempts = retryCounts.get(treeId) ?? 0;
    if (attempts >= MAX_RETRY_ATTEMPTS) return;
    retryCounts.set(treeId, attempts + 1);
    const delay = Math.min(RETRY_BASE_MS * 2 ** attempts, RETRY_MAX_MS);
    const timer = setTimeout(() => {
      retryTimers.delete(treeId);
      if (isStopped()) return;
      void flushParentWake(treeId).catch(error => {
        if (!isStopped()) {
          console.error(
            'subagent mailbox wake retry failed',
            treeId,
            error instanceof Error ? error.name : 'Error',
          );
        }
      });
    }, delay);
    timer.unref?.();
    retryTimers.set(treeId, timer);
  }

  /**
   * Atomically attempts to steer an actively running child conversation with a `QueueOnly`
   * `MESSAGE` without EVER waking an idle child or one already executing `afterRun` (Risk 2).
   */
  async function trySteerRunningChild(
    childHandle: Conversation,
    msg: MailboxMessageRecord,
  ): Promise<'steered' | 'idle'> {
    if (isStopped()) return 'idle';
    const taskName = taskNameOf(msg.recipientPath);
    const rendered = renderInterAgentPlainText({
      kind: msg.kind,
      taskName,
      senderPath: msg.senderPath,
      payload: msg.body,
    });
    const prov = parseProvenance(msg.provenanceJson);
    const entryData = prov
      ? {
          taskId: prov.taskId,
          status: prov.status,
          kind: prov.kind,
          description: prov.description,
          senderPath: prov.senderPath,
          recipientPath: prov.recipientPath,
          messageKind: prov.messageKind,
          originRequestId: prov.originRequestId ?? null,
          subagentTurnNumber: prov.subagentTurnNumber ?? null,
        }
      : {
          taskId: msg.senderAgentId,
          status: 'finished' as const,
          kind: 'subagent' as const,
          description: `message from ${msg.senderPath}`,
          senderPath: msg.senderPath,
          recipientPath: msg.recipientPath,
          messageKind: msg.kind,
          originRequestId: msg.originRequestId ?? null,
          subagentTurnNumber: msg.subagentTurnNumber ?? null,
        };

    try {
      const outcome = await childHandle.commit(async tx => {
        const live = await tx.doc(LiveDoc, childHandle.id);
        // Never steer an idle conversation or one already finished and running `afterRun` hooks.
        if (!live.run || live.run.afterRun !== undefined || live.run.inputs.length === 0) {
          return 'idle' as const;
        }
        await childHandle.admit(tx, {
          type: 'input',
          content: rendered,
          requestId: msg.submissionId ?? msg.messageId,
          whenBusy: 'steer',
          whenIdle: 'reject',
          onAbort: 'keep',
          entry: {
            kind: TASK_REPORT_ENTRY_KIND,
            data: entryData,
          },
        });
        return 'steered' as const;
      }, BACKGROUND_CONTEXT);
      if (outcome === 'steered') {
        getLedger()?.markMailboxDelivered([msg.messageId], msg.submissionId ?? msg.messageId);
      }
      return outcome;
    } catch (error) {
      if (isConversationIdleError(error)) return 'idle';
      throw error;
    }
  }

  /**
   * Drains all undelivered mailbox messages for `(treeId, recipientAgentId)` into an active
   * conversation via a passive `type: 'write'` entry carrying `TASK_REPORT_ENTRY_KIND` provenance,
   * so payloads enter context before the next LLM step without disrupting active owner turn attribution
   * or waking an idle conversation.
   */
  async function drainMailboxToActiveConversation(
    treeId: string,
    recipientAgentId: string,
    conversationHandle: Conversation,
  ): Promise<number> {
    const ledger = getLedger();
    if (!ledger || isStopped()) return 0;
    const undelivered = ledger.listUndeliveredMailbox(treeId, recipientAgentId);
    if (undelivered.length === 0) return 0;

    const rendered = renderCoalescedMailboxMessages(undelivered);
    const ids = undelivered.map(m => m.messageId);
    const writeRequestId = deterministicUuidV5(`mailbox-write:${treeId}:${recipientAgentId}:${ids.join(',')}`);
    const primary = undelivered.find(m => m.kind === 'FINAL_ANSWER') ?? undelivered[0]!;
    const primaryProv = parseProvenance(primary.provenanceJson);
    const anyFailed = undelivered.some(m => parseProvenance(m.provenanceJson)?.status === 'failed');

    await conversationHandle.submit(
      {
        type: 'write',
        requestId: writeRequestId,
        entry: {
          kind: TASK_REPORT_ENTRY_KIND,
          data: {
            taskId: primaryProv?.taskId ?? primary.senderAgentId,
            status: anyFailed ? 'failed' : 'finished',
            kind: 'subagent',
            description:
              undelivered.length === 1
                ? (primaryProv?.description ?? taskNameOf(primary.senderPath))
                : `${undelivered.length} subagent updates`,
            messageIds: ids,
            inTurn: true,
          },
          model: [{ role: 'user', content: rendered, timestamp: ctx.now() }],
        },
      },
      BACKGROUND_CONTEXT,
    );

    ledger.markMailboxDelivered(ids, writeRequestId);
    for (const msg of undelivered) {
      if (msg.kind === 'FINAL_ANSWER') {
        ledger.markReported(msg.senderAgentId, { turnNumber: msg.subagentTurnNumber });
      }
    }
    return undelivered.length;
  }

  /**
   * Flushes pending `wake_parent = 1` mailbox messages for `treeId` if (and only if) the parent
   * conversation is currently idle and active/unarchived. Coalesces all undelivered mailbox items
   * for `/root` into a single `admitInternalReport` wake-up.
   */
  async function flushParentWake(treeId: string): Promise<boolean> {
    return withTreeWakeLock(treeId, async () => {
      const ledger = getLedger();
      if (!ledger || isStopped() || !modelsReady()) return false;

      const wakeRows = ledger.listPendingParentWakeMessages(treeId);
      if (wakeRows.length === 0) return false;

      // If parent is actively waiting in `wait_agent`, let `wait_agent` drain the mailbox in-turn.
      if (waiters.hasWaiters(treeId, treeId)) {
        waiters.notify(treeId, treeId);
        return false;
      }

      let parentHandle: Conversation;
      try {
        parentHandle = await conversations().resolve(treeId);
      } catch (error) {
        if (error instanceof ModuleError && error.code === 'unknown_conversation') {
          ledger.markMailboxDelivered(
            wakeRows.map(r => r.messageId),
            'skipped:unknown_conversation',
          );
          for (const row of wakeRows) {
            ledger.markReported(row.senderAgentId, { note: 'report_skipped:unknown_conversation' });
          }
          return true;
        }
        scheduleRetry(treeId);
        return false;
      }

      // Check whether parent conversation is currently busy; if so, defer wake until `onRunEnd`.
      const live = await ctx.harness().snapshot(LiveDoc, parentHandle.id, BACKGROUND_CONTEXT);
      if (isStopped()) return false;
      if (live?.run) {
        return false;
      }

      // Collect ALL undelivered mailbox messages for `/root` (FINAL_ANSWERs + any queued MESSAGEs).
      const batch = ledger.listUndeliveredMailbox(treeId, treeId);
      if (batch.length === 0) return false;
      if (!batch.some(m => m.wakeParent)) return false;

      const messageIds = batch.map(m => m.messageId);
      const singleFinal =
        batch.length === 1 &&
        batch[0]!.kind === 'FINAL_ANSWER' &&
        batch[0]!.subagentTurnNumber !== null
          ? batch[0]!
          : undefined;
      const batchRequestId = singleFinal
        ? reportRequestIdFor(singleFinal.senderAgentId, singleFinal.subagentTurnNumber!)
        : deterministicUuidV5(`mailbox-wake:${treeId}:${messageIds.join(',')}`);
      const rendered = renderCoalescedMailboxMessages(batch);
      const primary = batch.find(m => m.kind === 'FINAL_ANSWER') ?? batch[0]!;
      const primaryProv = parseProvenance(primary.provenanceJson);
      const anyFailed = batch.some(m => parseProvenance(m.provenanceJson)?.status === 'failed');
      const description =
        batch.length === 1
          ? (primaryProv?.description ?? taskNameOf(primary.senderPath)).slice(0, 100)
          : `${batch.length} subagent updates`;

      try {
        await conversations().admitInternalReport({
          conversationId: treeId,
          requestId: batchRequestId,
          message: rendered,
          report: {
            taskId: primaryProv?.taskId ?? primary.senderAgentId,
            status: anyFailed ? 'failed' : 'finished',
            kind: 'subagent',
            description,
          },
        });
        if (!isStopped()) {
          ledger.markMailboxDelivered(messageIds, batchRequestId);
          for (const msg of batch) {
            if (msg.kind === 'FINAL_ANSWER') {
              ledger.markReported(msg.senderAgentId, { turnNumber: msg.subagentTurnNumber });
            }
          }
          retryCounts.delete(treeId);
        }
        return true;
      } catch (error) {
        if (error instanceof ModuleError) {
          if (error.code === 'conversation_archived' || error.code === 'unknown_conversation') {
            if (!isStopped()) {
              ledger.markMailboxDelivered(messageIds, `skipped:${error.code}`);
              for (const msg of batch) {
                if (msg.kind === 'FINAL_ANSWER') {
                  ledger.markReported(msg.senderAgentId, {
                    note: `report_skipped:${error.code}`,
                    turnNumber: msg.subagentTurnNumber,
                  });
                }
              }
            }
            return true;
          }
          if (error.code === 'agent_not_configured' || error.code === 'runtime_unavailable') {
            scheduleRetry(treeId);
            return false;
          }
        }
        if (!isStopped()) {
          console.error(
            'subagent parent wake failed',
            treeId,
            error instanceof Error ? error.name : 'Error',
          );
          scheduleRetry(treeId);
        }
        return false;
      }
    });
  }

  /**
   * Schedules a coalesced idle-parent wake-up for `treeId`. Multiple completions arriving within
   * `coalesceMs` share one timer and batch into a single parent wake-up.
   */
  function scheduleParentWake(treeId: string, options?: { readonly immediate?: boolean }): void {
    if (isStopped() || !modelsReady()) return;
    if (waiters.hasWaiters(treeId, treeId)) {
      waiters.notify(treeId, treeId);
      return;
    }
    if (options?.immediate || coalesceMs <= 0) {
      const existing = coalesceTimers.get(treeId);
      if (existing) {
        clearTimeout(existing);
        coalesceTimers.delete(treeId);
      }
      void flushParentWake(treeId).catch(() => {});
      return;
    }
    if (coalesceTimers.has(treeId)) return;
    const timer = setTimeout(() => {
      coalesceTimers.delete(treeId);
      if (isStopped()) return;
      void flushParentWake(treeId).catch(() => {});
    }, coalesceMs);
    timer.unref?.();
    coalesceTimers.set(treeId, timer);
  }

  async function flushAllPendingParentWakes(): Promise<void> {
    const ledger = getLedger();
    if (!ledger || isStopped() || !modelsReady()) return;
    const treeIds = ledger.listTreesWithPendingParentWake();
    for (const treeId of treeIds) {
      if (isStopped()) return;
      await flushParentWake(treeId);
    }
  }

  return {
    trySteerRunningChild,
    drainMailboxToActiveConversation,
    flushParentWake,
    scheduleParentWake,
    flushAllPendingParentWakes,
    clearTimers,
    resetBackoff,
  };
}
