import { LiveDoc, type Conversation } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT, type ModuleContext, ModuleError } from '../../runtime/module.js';
import {
  MAX_MAILBOX_BATCH_CHARS,
  partitionMailboxMessagesForDelivery,
  renderSingleMailboxMessage,
} from './helpers.js';
import {
  deterministicUuidV5,
  type MailboxBatchContributor,
  type MailboxBatchRecord,
  type MailboxBatchReportMeta,
  type MailboxMessageKind,
  type MailboxMessageRecord,
  reportRequestIdFor,
  type TasksLedger,
} from './ledger.js';
import { taskNameOf } from './paths.js';

const TASK_REPORT_ENTRY_KIND = 'wivyn.task-report' as const;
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

function buildBatchReportMeta(
  messages: readonly MailboxMessageRecord[],
): MailboxBatchReportMeta {
  const contributors: MailboxBatchContributor[] = messages.map(msg => {
    const prov = parseProvenance(msg.provenanceJson);
    return {
      messageId: msg.messageId,
      agentId: prov?.taskId ?? msg.senderAgentId,
      agentPath: msg.senderPath,
      kind: msg.kind,
      status: prov?.status === 'failed' ? 'failed' : 'finished',
      turnNumber: msg.subagentTurnNumber,
    };
  });
  const primary = messages.find(m => m.kind === 'FINAL_ANSWER') ?? messages[0]!;
  const primaryProv = parseProvenance(primary.provenanceJson);
  const anyFailed = contributors.some(c => c.status === 'failed');
  const description =
    messages.length === 1
      ? (primaryProv?.description ?? taskNameOf(primary.senderPath)).slice(0, 100)
      : `${messages.length} subagent updates`;
  return {
    taskId: primaryProv?.taskId ?? primary.senderAgentId,
    status: anyFailed ? 'failed' : 'finished',
    kind: 'subagent',
    description,
    contributors,
  };
}

function toInternalReportContributors(
  meta: MailboxBatchReportMeta,
): Array<{ taskId: string; status: 'finished' | 'failed' }> {
  const byTask = new Map<string, 'finished' | 'failed'>();
  for (const c of meta.contributors) {
    const prev = byTask.get(c.agentId);
    if (prev === undefined || c.status === 'failed') {
      byTask.set(c.agentId, c.status);
    }
  }
  return [...byTask.entries()].map(([taskId, status]) => ({ taskId, status }));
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
  const recipientLocks = new Map<string, Promise<unknown>>();
  const parentWakeLocks = new Map<string, Promise<unknown>>();
  const inFlightParentWakeBatches = new Set<string>();

  function withKeyLock<T>(
    map: Map<string, Promise<unknown>>,
    key: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const prev = map.get(key);
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const current = prev ? prev.then(() => gate) : gate;
    map.set(key, current);
    const run = async (): Promise<T> => {
      if (prev) await prev;
      return fn();
    };
    return run().finally(() => {
      release();
      if (map.get(key) === current) map.delete(key);
    });
  }

  const withRecipientLock = <T>(treeId: string, recipientAgentId: string, fn: () => Promise<T>) =>
    withKeyLock(recipientLocks, `${treeId}\0${recipientAgentId}`, fn);

  const withParentWakeLock = <T>(treeId: string, fn: () => Promise<T>) =>
    withKeyLock(parentWakeLocks, treeId, fn);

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
   * Filters parent-bound mailbox messages against sender lifecycle and originating request
   * cancellation (H3). Durably retires any ineligible messages so they never wake the parent,
   * while preserving legitimate outstanding background work after an ordinary parent reply.
   */
  async function filterAndRetireIneligibleParentMessages(
    ledger: TasksLedger,
    treeId: string,
    messages: readonly MailboxMessageRecord[],
  ): Promise<MailboxMessageRecord[]> {
    if (messages.length === 0) return [];
    let cancelledOriginIds: Set<string> | undefined;
    const hasOriginIds = messages.some(m => m.originRequestId !== null);
    if (hasOriginIds) {
      try {
        const turns = await conversations().turns(treeId);
        cancelledOriginIds = new Set(
          turns.filter(turn => turn.status === 'cancelled').map(turn => turn.requestId),
        );
      } catch (error) {
        if (error instanceof ModuleError && error.code === 'unknown_conversation') {
          ledger.retireMailboxMessages(
            messages.map(m => m.messageId),
            'suppressed:unknown_conversation',
          );
          for (const msg of messages) {
            if (msg.kind === 'FINAL_ANSWER') {
              ledger.markReported(msg.senderAgentId, {
                note: 'report_skipped:unknown_conversation',
                turnNumber: msg.subagentTurnNumber,
              });
            }
          }
          return [];
        }
        // Transient lookup failure — let caller retry rather than erroneously suppressing.
        throw error;
      }
    }

    const eligible: MailboxMessageRecord[] = [];
    for (const msg of messages) {
      if (msg.senderAgentId === treeId) {
        eligible.push(msg);
        continue;
      }
      const sender = ledger.get(msg.senderAgentId);
      let suppressReason: string | undefined;
      if (!sender || sender.retired || sender.status === 'shutdown') {
        suppressReason = `suppressed:sender_${sender?.retired ? 'retired' : (sender?.status ?? 'missing')}`;
      } else if (
        msg.kind === 'FINAL_ANSWER' &&
        (sender.status === 'interrupted' || sender.interruptPending) &&
        (msg.subagentTurnNumber === null || msg.subagentTurnNumber === sender.turnCount)
      ) {
        suppressReason = 'suppressed:sender_interrupted';
      } else if (cancelledOriginIds && msg.originRequestId && cancelledOriginIds.has(msg.originRequestId) &&
        (msg.kind !== 'FINAL_ANSWER' || !msg.subagentTurnNumber ||
          !ledger.turnOrigins(msg.senderAgentId, msg.subagentTurnNumber).some(id => !cancelledOriginIds.has(id)))) {
        suppressReason = 'suppressed:origin_cancelled';
      }

      if (suppressReason) {
        ledger.retireMailboxMessages([msg.messageId], suppressReason);
        if (msg.kind === 'FINAL_ANSWER') {
          ledger.markReported(msg.senderAgentId, {
            note: suppressReason,
            turnNumber: msg.subagentTurnNumber,
          });
        }
      } else {
        eligible.push(msg);
      }
    }
    return eligible;
  }

  /**
   * Reconciles any existing `pending` passive_write batches for `(treeId, recipientAgentId)`
   * against Pi Durable before creating new batches (H2).
   */
  async function reconcileRecipientBatches(
    ledger: TasksLedger,
    treeId: string,
    recipientAgentId: string,
    handle: Conversation,
  ): Promise<void> {
    const pending = ledger.listPendingMailboxBatches({
      treeId,
      recipientAgentId,
    });
    for (const batch of pending) {
      if (batch.deliveryKind === 'child_turn' || inFlightParentWakeBatches.has(batch.batchId)) continue;
      const existing = await handle.commit(
        tx => tx.submissionByRequest(handle.id, batch.submissionId),
        BACKGROUND_CONTEXT,
      );
      if (existing) {
        ledger.acknowledgeMailboxBatch(batch.batchId, {
          markReported: recipientAgentId === treeId,
        });
      } else {
        ledger.deletePendingMailboxBatch(batch.batchId);
      }
    }
  }

  function buildPassiveWriteEntryData(batch: MailboxBatchRecord) {
    const meta = batch.reportMeta;
    return {
      taskId: meta?.taskId ?? batch.recipientAgentId,
      status: meta?.status ?? ('finished' as const),
      kind: 'subagent' as const,
      description: meta?.description ?? 'subagent mailbox update',
      ...(meta?.contributors?.length ? { contributors: toInternalReportContributors(meta) } : {}),
      messageIds: [...batch.messageIds],
      inTurn: true,
    };
  }

  /**
   * Atomically delivers a `QueueOnly` `MESSAGE` to an actively running conversation (child OR root)
   * using ONLY a passive Pi Durable `type: 'write'` entry — NEVER `type: 'input'` (`steer`) —
   * so it can NEVER start an independent run when arriving during final generation, `yield`, or
   * `afterRun` (H1 + M1 + H2).
   */
  async function tryDeliverPassiveMessage(
    handle: Conversation,
    msg: MailboxMessageRecord,
  ): Promise<'delivered' | 'idle'> {
    if (isStopped()) return 'idle';
    return withRecipientLock(msg.treeId, msg.recipientAgentId, async () => {
      const ledger = getLedger();
      if (!ledger || isStopped()) return 'idle';
      await reconcileRecipientBatches(ledger, msg.treeId, msg.recipientAgentId, handle);
      const current = ledger.getMailboxMessage(msg.messageId);
      if (!current || current.deliveredAt !== null) return 'delivered';

      const rendered = renderSingleMailboxMessage(current);
      const meta = buildBatchReportMeta([current]);
      const submissionId = current.submissionId ?? deterministicUuidV5(`passive-write:${current.messageId}`);
      const batchId = deterministicUuidV5(`batch:passive:${submissionId}`);
      const { record: batch } = ledger.createMailboxBatch({
        batchId,
        treeId: current.treeId,
        recipientAgentId: current.recipientAgentId,
        deliveryKind: 'passive_write',
        submissionId,
        messageIds: [current.messageId],
        renderedPayload: rendered,
        reportMeta: meta,
      });

      const outcome = await handle.commit(async tx => {
        const existing = await tx.submissionByRequest(handle.id, batch.submissionId);
        if (existing) return 'delivered' as const;
        const live = await tx.doc(LiveDoc, handle.id);
        // Only enqueue passive write during an active tool round (guaranteed next generation in
        // the SAME turn, outside `yield`/`afterRun` and never appending past a final answer).
        // Messages arriving during a tool-calling `request` are drained by `afterTools`; messages
        // arriving during final generation stay cleanly queued for the next turn.
        if (
          !live.run ||
          live.run.afterRun !== undefined ||
          live.run.yield !== undefined ||
          live.run.inputs.length === 0 ||
          !live.tools?.length
        ) {
          return 'idle' as const;
        }
        await handle.admit(tx, {
          type: 'write',
          requestId: batch.submissionId,
          entry: {
            kind: TASK_REPORT_ENTRY_KIND,
            data: buildPassiveWriteEntryData(batch),
            model: [{ role: 'user', content: batch.renderedPayload, timestamp: ctx.now() }],
          },
        });
        return 'delivered' as const;
      }, BACKGROUND_CONTEXT);

      if (outcome === 'delivered') {
        ledger.acknowledgeMailboxBatch(batch.batchId, {
          markReported: current.recipientAgentId === current.treeId,
        });
      } else {
        ledger.deletePendingMailboxBatch(batch.batchId);
      }
      return outcome;
    });
  }

  /**
   * Drains undelivered mailbox messages for `(treeId, recipientAgentId)` into an active or about-to-start
   * conversation via chunked, durable passive `type: 'write'` entries (H1 + H2 + H3 + M1 + M3 + M4).
   * Never starts an independent run.
   */
  async function drainMailboxToActiveConversation(
    treeId: string,
    recipientAgentId: string,
    conversationHandle: Conversation,
    options?: { readonly kinds?: readonly MailboxMessageKind[] | undefined },
  ): Promise<number> {
    return withRecipientLock(treeId, recipientAgentId, async () => {
      const ledger = getLedger();
      if (!ledger || isStopped()) return 0;

      await reconcileRecipientBatches(ledger, treeId, recipientAgentId, conversationHandle);

      const joined = recipientAgentId !== treeId && !options?.kinds
        ? await joinWaitingChild(ledger, recipientAgentId, conversationHandle)
        : 0;
      const kinds = options?.kinds ?? (recipientAgentId === treeId ? undefined : ['MESSAGE'] as const);
      let undelivered = ledger.listUndeliveredMailbox(treeId, recipientAgentId, { kinds });
      if (undelivered.length === 0) return joined;

      if (recipientAgentId === treeId) {
        undelivered = await filterAndRetireIneligibleParentMessages(ledger, treeId, undelivered);
        if (undelivered.length === 0) return joined;
      }

      return joined + await writePassiveChunks(ledger, treeId, recipientAgentId, conversationHandle, undelivered);
    });
  }

  async function writePassiveChunks(
    ledger: TasksLedger,
    treeId: string,
    recipientAgentId: string,
    conversationHandle: Conversation,
    undelivered: readonly MailboxMessageRecord[],
  ): Promise<number> {
    const chunks = partitionMailboxMessagesForDelivery(undelivered, MAX_MAILBOX_BATCH_CHARS);
    let deliveredCount = 0;

    for (const chunk of chunks) {
      if (isStopped()) break;
      const ids = chunk.messages.map(m => m.messageId);
      const writeRequestId = deterministicUuidV5(
        `mailbox-write:${treeId}:${recipientAgentId}:${ids.join(',')}`,
      );
      const batchId = deterministicUuidV5(`batch:write:${writeRequestId}`);
      const meta = buildBatchReportMeta(chunk.messages);

      const { record: batch } = ledger.createMailboxBatch({
        batchId,
        treeId,
        recipientAgentId,
        deliveryKind: 'passive_write',
        submissionId: writeRequestId,
        messageIds: ids,
        renderedPayload: chunk.rendered,
        reportMeta: meta,
      });

      await conversationHandle.submit(
        {
          type: 'write',
          requestId: batch.submissionId,
          entry: {
            kind: TASK_REPORT_ENTRY_KIND,
            data: buildPassiveWriteEntryData(batch),
            model: [{ role: 'user', content: batch.renderedPayload, timestamp: ctx.now() }],
          },
        },
        BACKGROUND_CONTEXT,
      );

      ledger.acknowledgeMailboxBatch(batch.batchId, {
        markReported: recipientAgentId === treeId,
      });
      deliveredCount += ids.length;
    }

    return deliveredCount;
  }

  // wait_agent holds the child lock. Consume a queued follow-up with its original
  // claim and Pi request ID, so even a crash before the ACK cannot create a second input.
  async function joinWaitingChild(ledger: TasksLedger, id: string, handle: Conversation) {
    const row = ledger.get(id);
    if (!row || row.interruptPending || row.status !== 'running') return 0;
    let joined = 0;
    for (const sub of ledger.listPendingQueuedSubmissions(id)) {
      const batch = ledger.getMailboxBatchBySubmission(sub.submissionId);
      if (!batch || batch.status !== 'pending') continue;
      const write = await handle.commit(async tx => {
        const existing = await tx.submissionByRequest(handle.id, sub.submissionId);
        if (existing) return existing.type === 'write';
        await handle.admit(tx, {
          type: 'write',
          requestId: sub.submissionId,
          entry: {
            kind: TASK_REPORT_ENTRY_KIND,
            data: buildPassiveWriteEntryData(batch),
            model: [{ role: 'user', content: batch.renderedPayload, timestamp: ctx.now() }],
          },
        });
        return true;
      }, BACKGROUND_CONTEXT);
      ledger.acknowledgeMailboxBatch(batch.batchId, { joinedWrite: write });
      joined++;
    }
    return joined;
  }

  /**
   * Reconciles a persisted `pending` `parent_wake` batch before creating any new batch (H2 + H3).
   */
  async function deliverParentWakeBatch(
    ledger: TasksLedger,
    treeId: string,
    batch: MailboxBatchRecord,
  ): Promise<'delivered' | 'retired' | 'retry'> {
    // Check if Pi ALREADY admitted this exact batch before a crash.
    let existingInPi = false;
    try {
      existingInPi = Boolean(await conversations().submission(treeId, batch.submissionId));
    } catch (error) {
      if (error instanceof ModuleError && error.code === 'unknown_conversation') {
        ledger.retireMailboxBatch(batch.batchId, 'suppressed:unknown_conversation', {
          retireMessages: true,
          markReportedNote: 'report_skipped:unknown_conversation',
        });
        return 'retired';
      }
      scheduleRetry(treeId);
      return 'retry';
    }
    if (isStopped()) return 'retry';

    if (existingInPi) {
      ledger.acknowledgeMailboxBatch(batch.batchId, { markReported: true });
      retryCounts.delete(treeId);
      return 'delivered';
    }

    // Revalidate eligibility of messages in the persisted batch before admitting (H3).
    const rows = ledger.getMailboxMessagesByIds(batch.messageIds);
    const eligible = await filterAndRetireIneligibleParentMessages(ledger, treeId, rows);
    if (eligible.length === 0 || !eligible.some(m => m.wakeParent)) {
      ledger.retireMailboxBatch(batch.batchId, 'suppressed:ineligible', {
        retireMessages: false,
      });
      return 'retired';
    }

    // If some messages in an unsubmitted batch were suppressed (e.g., one of two agents shut down before admission),
    // retire this unsubmitted batch so the remaining eligible messages form a clean new batch.
    if (eligible.length < rows.length) {
      ledger.deletePendingMailboxBatch(batch.batchId);
      return 'retired';
    }

    const meta = batch.reportMeta ?? buildBatchReportMeta(rows);
    const contributors = toInternalReportContributors(meta);

    try {
      await conversations().admitInternalReport({
        conversationId: treeId,
        requestId: batch.submissionId,
        message: batch.renderedPayload,
        report: {
          taskId: meta.taskId,
          status: meta.status,
          kind: meta.kind,
          description: meta.description,
          ...(contributors.length > 0 ? { contributors } : {}),
        },
      });
      if (!isStopped()) {
        ledger.acknowledgeMailboxBatch(batch.batchId, { markReported: true });
        retryCounts.delete(treeId);
      }
      return 'delivered';
    } catch (error) {
      if (error instanceof ModuleError) {
        if (error.code === 'conversation_archived' || error.code === 'unknown_conversation') {
          if (!isStopped()) {
            ledger.retireMailboxBatch(batch.batchId, `suppressed:${error.code}`, {
              retireMessages: true,
              markReportedNote: `report_skipped:${error.code}`,
            });
          }
          return 'retired';
        }
        if (error.code === 'agent_not_configured' || error.code === 'runtime_unavailable') {
          scheduleRetry(treeId);
          return 'retry';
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
      return 'retry';
    }
  }

  /**
   * Flushes pending `wake_parent = 1` mailbox messages for `treeId` if (and only if) the parent
   * conversation is currently idle and active/unarchived. Persists an immutable delivery batch
   * BEFORE Pi admission (H2), revalidates cancellation/shutdown/archive (H3), preserves per-agent
   * provenance (M3), and splits oversized batches cleanly (M4).
   */
  async function flushParentWake(treeId: string): Promise<boolean> {
    // Serialize parent wakes per tree outside `withRecipientLock` so `conversations().admitInternalReport`
    // (which acquires `conversations`'s mutation queue) never inverts lock order with `conversations.submit`
    // -> `drainRootMailboxBeforeTurn` (which acquires `withRecipientLock` inside `conversations`'s queue).
    return withParentWakeLock(treeId, async () => {
      type WakePlan =
        | { readonly kind: 'done'; readonly result: boolean }
        | { readonly kind: 'deliver'; readonly batch: MailboxBatchRecord; readonly fromExisting: boolean };

      const deliverPrepared = async (batch: MailboxBatchRecord): Promise<'delivered' | 'retired' | 'retry'> => {
        try {
          const ledger = getLedger();
          if (!ledger || isStopped()) return 'retry';
          return await deliverParentWakeBatch(ledger, treeId, batch);
        } finally {
          inFlightParentWakeBatches.delete(batch.batchId);
        }
      };

      while (true) {
        const plan: WakePlan = await withRecipientLock(treeId, treeId, async () => {
          const ledger = getLedger();
          if (!ledger || isStopped() || !modelsReady()) return { kind: 'done', result: false };

          // Reconcile any persisted pending `parent_wake` batch first (H2).
          const pendingBatches = ledger.listPendingMailboxBatches({
            treeId,
            recipientAgentId: treeId,
            deliveryKind: 'parent_wake',
          });
          for (const existingBatch of pendingBatches) {
            if (isStopped()) return { kind: 'done', result: false };
            let alreadyInPi = false;
            try {
              alreadyInPi = Boolean(await conversations().submission(treeId, existingBatch.submissionId));
            } catch (error) {
              if (!(error instanceof ModuleError && error.code === 'unknown_conversation')) {
                scheduleRetry(treeId);
                return { kind: 'done', result: false };
              }
            }
            if (alreadyInPi) {
              ledger.acknowledgeMailboxBatch(existingBatch.batchId, { markReported: true });
              retryCounts.delete(treeId);
              continue;
            }
            if (waiters.hasWaiters(treeId, treeId)) {
              waiters.notify(treeId, treeId);
              return { kind: 'done', result: false };
            }
            const parentHandle = await conversations().resolve(treeId).catch(() => undefined);
            if (parentHandle) {
              const live = await ctx.harness().snapshot(LiveDoc, parentHandle.id, BACKGROUND_CONTEXT);
              if (live?.run) return { kind: 'done', result: false };
            }
            inFlightParentWakeBatches.add(existingBatch.batchId);
            return { kind: 'deliver', batch: existingBatch, fromExisting: true };
          }

          const wakeRows = ledger.listPendingParentWakeMessages(treeId);
          if (wakeRows.length === 0) return { kind: 'done', result: false };

          // If parent is actively waiting in `wait_agent`, let `wait_agent` drain the mailbox in-turn.
          if (waiters.hasWaiters(treeId, treeId)) {
            waiters.notify(treeId, treeId);
            return { kind: 'done', result: false };
          }

          let parentHandle: Conversation;
          try {
            parentHandle = await conversations().resolve(treeId);
          } catch (error) {
            if (error instanceof ModuleError && error.code === 'unknown_conversation') {
              ledger.retireMailboxMessages(
                wakeRows.map(r => r.messageId),
                'suppressed:unknown_conversation',
              );
              for (const row of wakeRows) {
                ledger.markReported(row.senderAgentId, {
                  note: 'report_skipped:unknown_conversation',
                  turnNumber: row.subagentTurnNumber,
                });
              }
              return { kind: 'done', result: true };
            }
            scheduleRetry(treeId);
            return { kind: 'done', result: false };
          }

          // Check whether parent conversation is currently busy; if so, defer wake until `onRunEnd`.
          const live = await ctx.harness().snapshot(LiveDoc, parentHandle.id, BACKGROUND_CONTEXT);
          if (isStopped()) return { kind: 'done', result: false };
          if (live?.run) {
            return { kind: 'done', result: false };
          }

          await reconcileRecipientBatches(ledger, treeId, treeId, parentHandle);
          // Collect ALL undelivered mailbox messages for `/root`, filter out ineligible rows durably (H3).
          const allUndelivered = ledger.listUndeliveredMailbox(treeId, treeId);
          let eligible: MailboxMessageRecord[];
          try {
            eligible = await filterAndRetireIneligibleParentMessages(ledger, treeId, allUndelivered);
          } catch {
            scheduleRetry(treeId);
            return { kind: 'done', result: false };
          }
          if (eligible.length === 0 || !eligible.some(m => m.wakeParent)) {
            return { kind: 'done', result: false };
          }

          // Split into bounded chunks so nothing is truncated or dropped (M4); deliver first chunk now.
          const chunks = partitionMailboxMessagesForDelivery(eligible, MAX_MAILBOX_BATCH_CHARS);
          const wakeIndex = chunks.findIndex(chunk => chunk.messages.some(message => message.wakeParent));
          const prefix = chunks.slice(0, wakeIndex).flatMap(chunk => chunk.messages);
          if (prefix.length) {
            try {
              await writePassiveChunks(ledger, treeId, treeId, parentHandle, prefix);
            } catch {
              scheduleRetry(treeId);
              return { kind: 'done', result: false };
            }
          }
          if (isStopped()) return { kind: 'done', result: false };
          const firstChunk = chunks[wakeIndex]!;
          const chunkMessages = firstChunk.messages;
          const messageIds = chunkMessages.map(m => m.messageId);
          const singleFinal =
            chunkMessages.length === 1 &&
            chunkMessages[0]!.kind === 'FINAL_ANSWER' &&
            chunkMessages[0]!.subagentTurnNumber !== null
              ? chunkMessages[0]!
              : undefined;
          const batchRequestId = singleFinal
            ? reportRequestIdFor(singleFinal.senderAgentId, singleFinal.subagentTurnNumber!)
            : deterministicUuidV5(`mailbox-wake:${treeId}:${messageIds.join(',')}`);
          const batchId = deterministicUuidV5(`batch:wake:${batchRequestId}`);
          const reportMeta = buildBatchReportMeta([...prefix, ...chunkMessages]);

          // Persist immutable delivery batch BEFORE calling Pi admission (H2).
          const { record: persistedBatch } = ledger.createMailboxBatch({
            batchId,
            treeId,
            recipientAgentId: treeId,
            deliveryKind: 'parent_wake',
            submissionId: batchRequestId,
            messageIds,
            renderedPayload: firstChunk.rendered,
            reportMeta,
          });
          inFlightParentWakeBatches.add(persistedBatch.batchId);
          return { kind: 'deliver', batch: persistedBatch, fromExisting: false };
        });

        if (plan.kind === 'done') return plan.result;

        const outcome = await deliverPrepared(plan.batch);
        if (plan.fromExisting) {
          if (outcome === 'delivered') return true;
          if (outcome === 'retry') return false;
          // Retired an existing pending batch; loop to inspect any remaining pending batches or messages.
          continue;
        }
        const ledger = getLedger();
        if (outcome !== 'retry' && ledger && ledger.listPendingParentWakeMessages(treeId).length) {
          scheduleParentWake(treeId);
        }
        return outcome === 'delivered' || outcome === 'retired';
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
    tryDeliverPassiveMessage,
    drainMailboxToActiveConversation,
    flushParentWake,
    scheduleParentWake,
    flushAllPendingParentWakes,
    clearTimers,
    resetBackoff,
  };
}
