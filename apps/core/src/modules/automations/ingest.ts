import { randomUUID } from 'node:crypto';
import { ModuleError } from '@wivyn/protocol';
import { evaluateEventFilter, formatPayloadPreview, matchEventTypes } from './filter.js';
import type { AutomationEventDecision, AutomationRun, AutomationRunTriggerKind } from './schema.js';
import {
  assertValidEventId,
  type AutomationRecord,
  type AutomationsStore,
  type DeferredEventRecord,
  type DisposedDeferredEvent,
  droppedReasonForStop,
} from './store.js';
import type { EventIngestResult, RoutineEvent } from './webhook.js';

export type EventIngestorDeps = {
  store: () => AutomationsStore;
  now: () => number;
  isStopped: () => boolean;
  emitChanged: () => void;
  withAdmissionLock: <T>(automationId: string, fn: () => Promise<T>) => Promise<T>;
  hasActiveLocalRun: (automationId: string) => boolean;
  checkTimeGates: (automation: AutomationRecord, nowMs: number) => string | null;
  checkGates: (automation: AutomationRecord, nowMs: number) => Promise<string | null>;
  createRunningRecord: (
    automation: AutomationRecord,
    opts: {
      reason: string | null;
      triggerKind: AutomationRunTriggerKind;
      event?: RoutineEvent;
      startedAtMs?: number;
      emitChange?: boolean;
    },
  ) => AutomationRun;
  executeRunningRecord: (
    automation: AutomationRecord,
    running: AutomationRun,
    opts: { reason: string | null; scheduled: boolean; event?: RoutineEvent },
  ) => Promise<AutomationRun>;
  trackInFlight: <T>(promise: Promise<T>) => Promise<T>;
};

const MAX_GATE_RETRIES = 3;
const INITIAL_DEFERRED_RETRY_MS = 50;
const MAX_DEFERRED_RETRY_MS = 5_000;

type DeferredOutcome = {
  decision: AutomationEventDecision | null;
  run: AutomationRun | null;
  deferred?: boolean;
  cancelled?: boolean;
};

type CandidateResult = {
  decision?: AutomationEventDecision;
  run?: AutomationRun;
  deferred?: boolean;
  cancelled?: boolean;
};

type DeferredWaiter = {
  automationId: string;
  promise: Promise<DeferredOutcome>;
  resolve: (outcome: DeferredOutcome) => void;
};

function gateConfigChanged(prev: AutomationRecord, next: AutomationRecord): boolean {
  return (
    prev.respectQuietHours !== next.respectQuietHours ||
    prev.idleOnly !== next.idleOnly ||
    prev.activeHoursStartMinute !== next.activeHoursStartMinute ||
    prev.activeHoursEndMinute !== next.activeHoursEndMinute
  );
}

function matchesUntilEvent(record: AutomationRecord, event: RoutineEvent): boolean {
  if (record.until?.kind !== 'event') return false;
  if (record.until.source !== event.source) return false;
  if (!matchEventTypes(record.until.eventTypes, event.type)) return false;
  return evaluateEventFilter(event, record.until.filter).matched;
}

function eventSubject(event: RoutineEvent): string | null {
  return event.subject !== undefined && event.subject !== null ? event.subject : null;
}

export function createEventIngestor(deps: EventIngestorDeps) {
  const deferredWaiters = new Map<string, DeferredWaiter>();
  const activeDrains = new Map<string, Promise<void>>();
  const drainRequested = new Set<string>();
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const retryAttempts = new Map<string, number>();

  function registerDeferredWaiter(automationId: string, deferredId: string): Promise<DeferredOutcome> {
    const existing = deferredWaiters.get(deferredId);
    if (existing) return existing.promise;
    let resolve!: (outcome: DeferredOutcome) => void;
    const promise = new Promise<DeferredOutcome>(r => {
      resolve = r;
    });
    deferredWaiters.set(deferredId, { automationId, promise, resolve });
    return promise;
  }

  function resolveDeferredWaiter(deferredId: string | undefined, outcome: DeferredOutcome): void {
    if (!deferredId) return;
    const waiter = deferredWaiters.get(deferredId);
    if (!waiter) return;
    deferredWaiters.delete(deferredId);
    waiter.resolve(outcome);
  }

  function settleDisposedDeferred(disposed: readonly DisposedDeferredEvent[]): void {
    for (const item of disposed) {
      resolveDeferredWaiter(item.deferredId, { decision: item.decision, run: null });
    }
  }

  function clearRetryTimer(automationId: string): void {
    const timer = retryTimers.get(automationId);
    if (timer !== undefined) {
      clearTimeout(timer);
      retryTimers.delete(automationId);
    }
    retryAttempts.delete(automationId);
  }

  function scheduleDeferredRetry(automationId: string): void {
    if (deps.isStopped() || retryTimers.has(automationId)) return;
    const attempt = retryAttempts.get(automationId) ?? 0;
    retryAttempts.set(automationId, attempt + 1);
    const delayMs = Math.min(INITIAL_DEFERRED_RETRY_MS * 2 ** attempt, MAX_DEFERRED_RETRY_MS);
    const timer = setTimeout(() => {
      retryTimers.delete(automationId);
      if (deps.isStopped()) return;
      void deps.trackInFlight(drainDeferredForAutomation(automationId).catch(() => {}));
    }, delayMs);
    timer.unref?.();
    retryTimers.set(automationId, timer);
  }

  function onAutomationDeleted(automationId: string, deferredIds: readonly string[]): void {
    clearRetryTimer(automationId);
    for (const id of deferredIds) {
      resolveDeferredWaiter(id, { decision: null, run: null, cancelled: true });
    }
    for (const [id, waiter] of deferredWaiters) {
      if (waiter.automationId === automationId) {
        deferredWaiters.delete(id);
        waiter.resolve({ decision: null, run: null, cancelled: true });
      }
    }
  }

  function stop(): void {
    for (const timer of retryTimers.values()) clearTimeout(timer);
    retryTimers.clear();
    retryAttempts.clear();
    for (const [id, waiter] of deferredWaiters) {
      deferredWaiters.delete(id);
      // Persisted in SQLite; report as deferred rather than hanging or silently vanishing.
      waiter.resolve({ decision: null, run: null, deferred: true });
    }
  }

  function recordDropped(
    automationId: string,
    event: RoutineEvent,
    reason: string,
    payloadPreview: string | null,
    decidedAtMs: number,
  ): AutomationEventDecision {
    return deps.store().recordDroppedEventDecision({
      automationId,
      source: event.source,
      eventType: event.type,
      eventId: event.eventId,
      subject: eventSubject(event),
      reason,
      payloadPreview,
      decidedAtMs,
    });
  }

  type LockOutcome =
    | { kind: 'none'; changed?: boolean; disposedDeferred?: readonly DisposedDeferredEvent[]; cancelled?: boolean }
    | { kind: 'already_claimed' }
    | { kind: 'still_busy' }
    | {
        kind: 'dropped';
        decision: AutomationEventDecision;
        changed: boolean;
        disposedDeferred?: readonly DisposedDeferredEvent[];
      }
    | { kind: 'skipped'; decision: AutomationEventDecision; run: AutomationRun }
    | {
        kind: 'deferred';
        deferredId: string;
        waitPromise: Promise<DeferredOutcome> | null;
        triggerDrain: boolean;
      }
    | { kind: 'launched'; record: AutomationRecord; decision: AutomationEventDecision; run: AutomationRun };

  async function admitEventLocked(
    automationId: string,
    eventInput: RoutineEvent | null,
    payloadPreviewInput: string | null,
    opts: { wait: boolean; fromDeferredQueue?: boolean; sharedPayloadId?: string },
  ): Promise<CandidateResult & { stillBusy?: boolean; empty?: boolean; alreadyClaimed?: boolean }> {
    let resolvedDeferred: DeferredEventRecord | undefined;
    let resolvedEvent: RoutineEvent | undefined = eventInput ?? undefined;
    let resolvedPreview: string | null = payloadPreviewInput;

    const lockOutcome = await deps.withAdmissionLock(automationId, async (): Promise<LockOutcome> => {
      if (opts.fromDeferredQueue) {
        if (deps.isStopped()) return { kind: 'still_busy' };
        resolvedDeferred = deps.store().peekDeferredEvent(automationId);
        if (!resolvedDeferred) return { kind: 'none' };
        resolvedEvent = resolvedDeferred.event;
        resolvedPreview = resolvedDeferred.payloadPreview;
      }

      const deferredId = resolvedDeferred?.id;
      const deferredLifecycleGen = resolvedDeferred?.lifecycleGen;
      const event = resolvedEvent!;
      const payloadPreview = resolvedPreview;

      for (let attempt = 0; attempt < MAX_GATE_RETRIES; attempt += 1) {
        if (deps.isStopped()) {
          if (!deferredId) throw new ModuleError('automations_stopping');
          return { kind: 'still_busy' };
        }
        const checkNowMs = deps.now();

        type PreOutcome =
          | { kind: 'proceed'; record: AutomationRecord; filterReason: string }
          | { kind: 'already_claimed' }
          | { kind: 'none'; changed?: boolean; disposedDeferred?: readonly DisposedDeferredEvent[]; cancelled?: boolean }
          | { kind: 'still_busy' }
          | {
              kind: 'dropped';
              decision: AutomationEventDecision;
              changed: boolean;
              disposedDeferred?: readonly DisposedDeferredEvent[];
            }
          | { kind: 'deferred'; deferredId: string; triggerDrain: boolean; canWait: boolean };

        const pre = deps.store().inTransaction((): PreOutcome => {
          if (deferredId && !deps.store().getDeferredEvent(deferredId)) {
            return { kind: 'already_claimed' };
          }
          const fresh = deps.store().getRecord(automationId);
          if (!fresh) {
            if (deferredId) deps.store().deleteDeferredEvent(deferredId);
            return { kind: 'none', cancelled: Boolean(deferredId) };
          }
          if (!fresh.enabled) {
            if (!deferredId) return { kind: 'none' };
            deps.store().deleteDeferredEvent(deferredId);
            const decision = recordDropped(
              fresh.id,
              event,
              droppedReasonForStop(fresh.disabledReason),
              payloadPreview,
              checkNowMs,
            );
            return { kind: 'dropped', decision, changed: false };
          }
          if (deferredId && deferredLifecycleGen !== undefined && deferredLifecycleGen !== fresh.lifecycleGen) {
            deps.store().deleteDeferredEvent(deferredId);
            const decision = recordDropped(fresh.id, event, 'routine_disabled', payloadPreview, checkNowMs);
            return { kind: 'dropped', decision, changed: false };
          }

          // Always evaluate expiry and until.event BEFORE excluding on trigger kind/source change.
          if (fresh.expiresAtMs !== null && checkNowMs >= fresh.expiresAtMs) {
            const stopped = deps.store().disableAutomationWithDispose(fresh.id, 'expired', checkNowMs, deferredId);
            if (deferredId) deps.store().deleteDeferredEvent(deferredId);
            const sameSourceTrigger = fresh.trigger.kind === 'event' && fresh.trigger.source === event.source;
            if (deferredId || sameSourceTrigger) {
              const decision = recordDropped(fresh.id, event, 'routine_expired', payloadPreview, checkNowMs);
              return {
                kind: 'dropped',
                decision,
                changed: stopped.changed,
                disposedDeferred: stopped.disposedDeferred,
              };
            }
            return { kind: 'none', changed: stopped.changed, disposedDeferred: stopped.disposedDeferred };
          }

          if (matchesUntilEvent(fresh, event)) {
            const reason = `until_event_matched: ${event.source}:${event.type}`;
            const stopped = deps.store().disableAutomationWithDispose(fresh.id, reason, checkNowMs, deferredId);
            if (deferredId) deps.store().deleteDeferredEvent(deferredId);
            const decision = recordDropped(fresh.id, event, reason, payloadPreview, checkNowMs);
            return {
              kind: 'dropped',
              decision,
              changed: stopped.changed,
              disposedDeferred: stopped.disposedDeferred,
            };
          }

          if (fresh.trigger.kind !== 'event' || fresh.trigger.source !== event.source) {
            if (!deferredId) return { kind: 'none' };
            deps.store().deleteDeferredEvent(deferredId);
            const decision = recordDropped(fresh.id, event, 'trigger_changed', payloadPreview, checkNowMs);
            return { kind: 'dropped', decision, changed: false };
          }

          if (!matchEventTypes(fresh.trigger.eventTypes, event.type)) {
            if (deferredId) deps.store().deleteDeferredEvent(deferredId);
            const decision = recordDropped(
              fresh.id,
              event,
              `event_type_mismatch: ${event.type}`,
              payloadPreview,
              checkNowMs,
            );
            return { kind: 'dropped', decision, changed: false };
          }

          const filterOutcome = evaluateEventFilter(event, fresh.trigger.filter);
          if (!filterOutcome.matched) {
            if (deferredId) deps.store().deleteDeferredEvent(deferredId);
            const decision = recordDropped(fresh.id, event, filterOutcome.reason, payloadPreview, checkNowMs);
            return { kind: 'dropped', decision, changed: false };
          }

          if (deps.store().hasAllowedEventDecision(fresh.id, event.source, event.eventId)) {
            if (deferredId) deps.store().deleteDeferredEvent(deferredId);
            const decision = recordDropped(fresh.id, event, 'duplicate_event', payloadPreview, checkNowMs);
            return { kind: 'dropped', decision, changed: false };
          }
          if (!deferredId && deps.store().hasDeferredEvent(fresh.id, event.source, event.eventId)) {
            const decision = recordDropped(fresh.id, event, 'duplicate_event', payloadPreview, checkNowMs);
            return { kind: 'dropped', decision, changed: false };
          }

          const runningCount = deps.store().countRunningRuns(fresh.id);
          if (fresh.maxRuns !== null && fresh.runCount + runningCount >= fresh.maxRuns) {
            const stopped =
              fresh.runCount >= fresh.maxRuns
                ? deps.store().disableAutomationWithDispose(fresh.id, 'max_runs_reached', checkNowMs, deferredId)
                : { changed: false, disposedDeferred: [] };
            if (deferredId) deps.store().deleteDeferredEvent(deferredId);
            const decision = recordDropped(fresh.id, event, 'max_runs_reached', payloadPreview, checkNowMs);
            return {
              kind: 'dropped',
              decision,
              changed: stopped.changed,
              disposedDeferred: stopped.disposedDeferred,
            };
          }

          if (runningCount > 0) {
            if (deferredId) return { kind: 'still_busy' };
            const enqueued = deps.store().enqueueDeferredEvent({
              automationId: fresh.id,
              event,
              payloadPreview,
              enqueuedAtMs: checkNowMs,
              lifecycleGen: fresh.lifecycleGen,
              ...(opts.sharedPayloadId ? { sharedPayloadId: opts.sharedPayloadId } : {}),
            });
            if (enqueued.duplicate || !enqueued.id) {
              const decision = recordDropped(fresh.id, event, 'duplicate_event', payloadPreview, checkNowMs);
              return { kind: 'dropped', decision, changed: false };
            }
            return {
              kind: 'deferred',
              deferredId: enqueued.id,
              triggerDrain: false,
              canWait: deps.hasActiveLocalRun(automationId),
            };
          }

          // Preserve FIFO ordering: if a backlog already exists, enqueue fresh arrivals behind it.
          if (!deferredId && deps.store().countDeferredEvents(fresh.id) > 0) {
            const enqueued = deps.store().enqueueDeferredEvent({
              automationId: fresh.id,
              event,
              payloadPreview,
              enqueuedAtMs: checkNowMs,
              lifecycleGen: fresh.lifecycleGen,
              ...(opts.sharedPayloadId ? { sharedPayloadId: opts.sharedPayloadId } : {}),
            });
            if (enqueued.duplicate || !enqueued.id) {
              const decision = recordDropped(fresh.id, event, 'duplicate_event', payloadPreview, checkNowMs);
              return { kind: 'dropped', decision, changed: false };
            }
            return {
              kind: 'deferred',
              deferredId: enqueued.id,
              triggerDrain: true,
              canWait: true,
            };
          }

          return { kind: 'proceed', record: fresh, filterReason: filterOutcome.reason };
        });

        if (pre.kind === 'already_claimed') return { kind: 'already_claimed' };
        if (pre.kind === 'none') return pre;
        if (pre.kind === 'still_busy') return { kind: 'still_busy' };
        if (pre.kind === 'dropped') return pre;
        if (pre.kind === 'deferred') {
          const waitPromise =
            opts.wait && pre.canWait ? registerDeferredWaiter(automationId, pre.deferredId) : null;
          return {
            kind: 'deferred',
            deferredId: pre.deferredId,
            waitPromise,
            triggerDrain: pre.triggerDrain,
          };
        }

        const current = pre.record;
        const gateReason = await deps.checkGates(current, checkNowMs);
        if (deps.isStopped()) {
          if (!deferredId) throw new ModuleError('automations_stopping');
          return { kind: 'still_busy' };
        }

        type CommitOutcome =
          | { kind: 'already_claimed' }
          | { kind: 'abort'; changed?: boolean; disposedDeferred?: readonly DisposedDeferredEvent[]; cancelled?: boolean }
          | { kind: 'still_busy' }
          | { kind: 'retry_gates' }
          | { kind: 'deferred'; deferredId: string; canWait: boolean; triggerDrain: boolean }
          | {
              kind: 'dropped';
              decision: AutomationEventDecision;
              changed: boolean;
              disposedDeferred?: readonly DisposedDeferredEvent[];
            }
          | { kind: 'skipped'; decision: AutomationEventDecision; run: AutomationRun }
          | { kind: 'launched'; record: AutomationRecord; decision: AutomationEventDecision; run: AutomationRun };

        const commit = deps.store().inTransaction((): CommitOutcome => {
          const commitNowMs = deps.now();
          if (deferredId && !deps.store().getDeferredEvent(deferredId)) {
            return { kind: 'already_claimed' };
          }
          const latest = deps.store().getRecord(automationId);
          if (!latest) {
            if (deferredId) deps.store().deleteDeferredEvent(deferredId);
            return { kind: 'abort', cancelled: Boolean(deferredId) };
          }
          if (!latest.enabled) {
            if (!deferredId) return { kind: 'abort' };
            deps.store().deleteDeferredEvent(deferredId);
            const decision = recordDropped(
              latest.id,
              event,
              droppedReasonForStop(latest.disabledReason),
              payloadPreview,
              commitNowMs,
            );
            return { kind: 'dropped', decision, changed: false };
          }
          if (
            (deferredId && deferredLifecycleGen !== undefined && deferredLifecycleGen !== latest.lifecycleGen) ||
            latest.lifecycleGen !== current.lifecycleGen
          ) {
            if (deferredId) deps.store().deleteDeferredEvent(deferredId);
            const decision = recordDropped(latest.id, event, 'routine_disabled', payloadPreview, commitNowMs);
            return { kind: 'dropped', decision, changed: false };
          }

          // Re-evaluate expiry and until.event BEFORE excluding on changed trigger kind/source.
          if (latest.expiresAtMs !== null && commitNowMs >= latest.expiresAtMs) {
            const stopped = deps.store().disableAutomationWithDispose(latest.id, 'expired', commitNowMs, deferredId);
            if (deferredId) deps.store().deleteDeferredEvent(deferredId);
            const sameSourceTrigger = latest.trigger.kind === 'event' && latest.trigger.source === event.source;
            if (deferredId || sameSourceTrigger) {
              const decision = recordDropped(latest.id, event, 'routine_expired', payloadPreview, commitNowMs);
              return {
                kind: 'dropped',
                decision,
                changed: stopped.changed,
                disposedDeferred: stopped.disposedDeferred,
              };
            }
            return { kind: 'abort', changed: stopped.changed, disposedDeferred: stopped.disposedDeferred };
          }

          if (matchesUntilEvent(latest, event)) {
            const reason = `until_event_matched: ${event.source}:${event.type}`;
            const stopped = deps.store().disableAutomationWithDispose(latest.id, reason, commitNowMs, deferredId);
            if (deferredId) deps.store().deleteDeferredEvent(deferredId);
            const decision = recordDropped(latest.id, event, reason, payloadPreview, commitNowMs);
            return {
              kind: 'dropped',
              decision,
              changed: stopped.changed,
              disposedDeferred: stopped.disposedDeferred,
            };
          }

          if (latest.trigger.kind !== 'event' || latest.trigger.source !== event.source) {
            if (!deferredId) return { kind: 'abort' };
            deps.store().deleteDeferredEvent(deferredId);
            const decision = recordDropped(latest.id, event, 'trigger_changed', payloadPreview, commitNowMs);
            return { kind: 'dropped', decision, changed: false };
          }

          if (!matchEventTypes(latest.trigger.eventTypes, event.type)) {
            if (deferredId) deps.store().deleteDeferredEvent(deferredId);
            const decision = recordDropped(
              latest.id,
              event,
              `event_type_mismatch: ${event.type}`,
              payloadPreview,
              commitNowMs,
            );
            return { kind: 'dropped', decision, changed: false };
          }
          const latestFilter = evaluateEventFilter(event, latest.trigger.filter);
          if (!latestFilter.matched) {
            if (deferredId) deps.store().deleteDeferredEvent(deferredId);
            const decision = recordDropped(latest.id, event, latestFilter.reason, payloadPreview, commitNowMs);
            return { kind: 'dropped', decision, changed: false };
          }

          const latestRunning = deps.store().countRunningRuns(latest.id);
          if (latest.maxRuns !== null && latest.runCount + latestRunning >= latest.maxRuns) {
            const stopped =
              latest.runCount >= latest.maxRuns
                ? deps.store().disableAutomationWithDispose(latest.id, 'max_runs_reached', commitNowMs, deferredId)
                : { changed: false, disposedDeferred: [] };
            if (deferredId) deps.store().deleteDeferredEvent(deferredId);
            const decision = recordDropped(latest.id, event, 'max_runs_reached', payloadPreview, commitNowMs);
            return {
              kind: 'dropped',
              decision,
              changed: stopped.changed,
              disposedDeferred: stopped.disposedDeferred,
            };
          }

          if (latestRunning > 0 || (!deferredId && deps.store().countDeferredEvents(latest.id) > 0)) {
            if (deferredId) return { kind: 'still_busy' };
            if (deps.store().hasAllowedEventDecision(latest.id, event.source, event.eventId)) {
              const decision = recordDropped(latest.id, event, 'duplicate_event', payloadPreview, commitNowMs);
              return { kind: 'dropped', decision, changed: false };
            }
            const enqueued = deps.store().enqueueDeferredEvent({
              automationId: latest.id,
              event,
              payloadPreview,
              enqueuedAtMs: commitNowMs,
              lifecycleGen: latest.lifecycleGen,
              ...(opts.sharedPayloadId ? { sharedPayloadId: opts.sharedPayloadId } : {}),
            });
            if (enqueued.duplicate || !enqueued.id) {
              const decision = recordDropped(latest.id, event, 'duplicate_event', payloadPreview, commitNowMs);
              return { kind: 'dropped', decision, changed: false };
            }
            return {
              kind: 'deferred',
              deferredId: enqueued.id,
              triggerDrain: latestRunning === 0,
              canWait: latestRunning === 0 || deps.hasActiveLocalRun(automationId),
            };
          }

          if (gateConfigChanged(current, latest)) {
            if (attempt + 1 < MAX_GATE_RETRIES) {
              return { kind: 'retry_gates' };
            }
            if (deferredId) return { kind: 'still_busy' };
            const enqueued = deps.store().enqueueDeferredEvent({
              automationId: latest.id,
              event,
              payloadPreview,
              enqueuedAtMs: commitNowMs,
              lifecycleGen: latest.lifecycleGen,
              ...(opts.sharedPayloadId ? { sharedPayloadId: opts.sharedPayloadId } : {}),
            });
            if (enqueued.duplicate || !enqueued.id) {
              const decision = recordDropped(latest.id, event, 'duplicate_event', payloadPreview, commitNowMs);
              return { kind: 'dropped', decision, changed: false };
            }
            return { kind: 'deferred', deferredId: enqueued.id, triggerDrain: false, canWait: false };
          }

          const commitTimeGate = deps.checkTimeGates(latest, commitNowMs);
          const effectiveGateReason = commitTimeGate ?? gateReason;

          if (deferredId && !deps.store().deleteDeferredEvent(deferredId)) {
            return { kind: 'already_claimed' };
          }

          const claim = deps.store().tryAllowEventDecision({
            automationId: latest.id,
            source: event.source,
            eventType: event.type,
            eventId: event.eventId,
            subject: eventSubject(event),
            reason: latestFilter.reason,
            payloadPreview,
            decidedAtMs: commitNowMs,
          });
          if (!claim.allowed) {
            return { kind: 'dropped', decision: claim.decision, changed: false };
          }

          if (effectiveGateReason) {
            const skipped = deps.store().createRun({
              automationId: latest.id,
              status: 'skipped',
              reason: effectiveGateReason,
              conversationId: latest.conversationId,
              startedAtMs: commitNowMs,
              finishedAtMs: commitNowMs,
              triggerKind: 'event',
              eventSource: event.source,
              eventType: event.type,
              eventId: event.eventId,
              mode: latest.mode,
            });
            const linked = deps.store().linkEventDecisionRun(claim.decision.id, skipped.id);
            return { kind: 'skipped', decision: linked, run: skipped };
          }

          deps.store().updateSchedulePointers(latest.id, {
            lastRunAtMs: commitNowMs,
            nextRunAtMs: null,
          });
          const running = deps.createRunningRecord(latest, {
            reason: `event: ${event.source}:${event.type}`,
            triggerKind: 'event',
            event,
            startedAtMs: commitNowMs,
            emitChange: false,
          });
          const linked = deps.store().linkEventDecisionRun(claim.decision.id, running.id);
          return { kind: 'launched', record: latest, decision: linked, run: running };
        });

        if (commit.kind === 'retry_gates') continue;
        if (commit.kind === 'already_claimed') return { kind: 'already_claimed' };
        if (commit.kind === 'abort') {
          return {
            kind: 'none',
            ...(commit.changed ? { changed: true } : {}),
            ...(commit.disposedDeferred ? { disposedDeferred: commit.disposedDeferred } : {}),
            ...(commit.cancelled ? { cancelled: true } : {}),
          };
        }
        if (commit.kind === 'still_busy') return { kind: 'still_busy' };
        if (commit.kind === 'dropped') return commit;
        if (commit.kind === 'skipped') return commit;
        if (commit.kind === 'deferred') {
          const waitPromise =
            commit.canWait && opts.wait ? registerDeferredWaiter(automationId, commit.deferredId) : null;
          return {
            kind: 'deferred',
            deferredId: commit.deferredId,
            waitPromise,
            triggerDrain: commit.triggerDrain,
          };
        }
        return commit;
      }
      return { kind: 'none' };
    });

    const deferredId = resolvedDeferred?.id;
    const event = resolvedEvent;

    if (lockOutcome.kind === 'already_claimed') {
      return { alreadyClaimed: true };
    }
    if (lockOutcome.kind === 'none') {
      if (lockOutcome.changed) deps.emitChanged();
      if (lockOutcome.disposedDeferred?.length) settleDisposedDeferred(lockOutcome.disposedDeferred);
      if (deferredId) {
        resolveDeferredWaiter(deferredId, {
          decision: null,
          run: null,
          ...(lockOutcome.cancelled ? { cancelled: true } : {}),
        });
      }
      return opts.fromDeferredQueue && !deferredId ? { empty: true } : {};
    }
    if (lockOutcome.kind === 'still_busy') {
      return { stillBusy: true };
    }
    if (lockOutcome.kind === 'dropped') {
      if (lockOutcome.changed) deps.emitChanged();
      if (lockOutcome.disposedDeferred?.length) settleDisposedDeferred(lockOutcome.disposedDeferred);
      resolveDeferredWaiter(deferredId, { decision: lockOutcome.decision, run: null });
      return { decision: lockOutcome.decision };
    }
    if (lockOutcome.kind === 'skipped') {
      deps.emitChanged();
      resolveDeferredWaiter(deferredId, { decision: lockOutcome.decision, run: lockOutcome.run });
      return { decision: lockOutcome.decision, run: lockOutcome.run };
    }
    if (lockOutcome.kind === 'deferred') {
      if (lockOutcome.triggerDrain && !deps.isStopped()) {
        void deps.trackInFlight(drainDeferredForAutomation(automationId).catch(() => {}));
      }
      if (lockOutcome.waitPromise) {
        const settled = await lockOutcome.waitPromise;
        return {
          ...(settled.decision ? { decision: settled.decision } : {}),
          ...(settled.run ? { run: settled.run } : {}),
          ...(settled.deferred ? { deferred: true } : {}),
          ...(settled.cancelled ? { cancelled: true } : {}),
        };
      }
      return { deferred: true };
    }

    deps.emitChanged();
    const execution = deps.trackInFlight(
      deps
        .executeRunningRecord(lockOutcome.record, lockOutcome.run, {
          reason: lockOutcome.run.reason,
          scheduled: false,
          ...(event ? { event } : {}),
        })
        .then(settledRun => {
          resolveDeferredWaiter(deferredId, { decision: lockOutcome.decision, run: settledRun });
          return settledRun;
        })
        .catch(error => {
          resolveDeferredWaiter(deferredId, { decision: lockOutcome.decision, run: null });
          throw error;
        }),
    );
    if (opts.wait) {
      const settledRun = await execution;
      return { decision: lockOutcome.decision, run: settledRun };
    }
    return { decision: lockOutcome.decision, run: lockOutcome.run };
  }

  async function drainDeferredLoop(automationId: string): Promise<void> {
    while (!deps.isStopped()) {
      try {
        const result = await admitEventLocked(automationId, null, null, {
          wait: false,
          fromDeferredQueue: true,
        });
        if (result.empty) {
          clearRetryTimer(automationId);
          return;
        }
        if (result.stillBusy) {
          return;
        }
        if (result.alreadyClaimed) {
          continue;
        }
        clearRetryTimer(automationId);
        if (result.run && result.run.status === 'running') {
          // Launched a live run; finalizeAndNotify will trigger the next drain pass when it settles.
          return;
        }
      } catch {
        // Transient error (e.g., gate exception): keep head queued and schedule retry.
        scheduleDeferredRetry(automationId);
        return;
      }
    }
  }

  function drainDeferredForAutomation(automationId: string): Promise<void> {
    if (deps.isStopped()) return Promise.resolve();
    const existing = activeDrains.get(automationId);
    if (existing) {
      drainRequested.add(automationId);
      return existing;
    }
    const run = (async () => {
      try {
        do {
          drainRequested.delete(automationId);
          await drainDeferredLoop(automationId);
        } while (drainRequested.has(automationId) && !deps.isStopped());
      } finally {
        activeDrains.delete(automationId);
        drainRequested.delete(automationId);
      }
    })();
    activeDrains.set(automationId, run);
    return run;
  }

  async function drainAllDeferred(): Promise<void> {
    if (deps.isStopped()) return;
    const ids = deps.store().listAutomationIdsWithDeferredEvents();
    await Promise.all(ids.map(id => drainDeferredForAutomation(id).catch(() => {})));
  }

  async function processIncomingCandidate(
    automationId: string,
    event: RoutineEvent,
    payloadPreview: string | null,
    wait: boolean,
    sharedPayloadId: string,
  ): Promise<CandidateResult> {
    if (deps.isStopped()) throw new ModuleError('automations_stopping');

    const preNowMs = deps.now();
    const preCurrent = deps.store().getRecord(automationId);
    if (!preCurrent || !preCurrent.enabled || preCurrent.trigger.kind !== 'event') return {};
    if (preCurrent.trigger.source !== event.source) return {};

    if (preCurrent.expiresAtMs !== null && preNowMs >= preCurrent.expiresAtMs) {
      const stopped = deps.store().inTransaction(() => {
        const fresh = deps.store().getRecord(automationId);
        if (!fresh || !fresh.enabled || fresh.expiresAtMs === null || preNowMs < fresh.expiresAtMs) {
          return null;
        }
        const dis = deps.store().disableAutomationWithDispose(fresh.id, 'expired', preNowMs);
        const decision = recordDropped(fresh.id, event, 'routine_expired', payloadPreview, preNowMs);
        return { changed: dis.changed, disposedDeferred: dis.disposedDeferred, decision };
      });
      if (stopped) {
        if (stopped.changed) deps.emitChanged();
        settleDisposedDeferred(stopped.disposedDeferred);
        return { decision: stopped.decision };
      }
    }

    if (matchesUntilEvent(preCurrent, event)) {
      const reason = `until_event_matched: ${event.source}:${event.type}`;
      const stopped = deps.store().inTransaction(() => {
        const fresh = deps.store().getRecord(automationId);
        if (!fresh || !fresh.enabled || !matchesUntilEvent(fresh, event)) return null;
        const dis = deps.store().disableAutomationWithDispose(fresh.id, reason, preNowMs);
        const decision = recordDropped(fresh.id, event, reason, payloadPreview, preNowMs);
        return { changed: dis.changed, disposedDeferred: dis.disposedDeferred, decision };
      });
      if (stopped) {
        if (stopped.changed) deps.emitChanged();
        settleDisposedDeferred(stopped.disposedDeferred);
        return { decision: stopped.decision };
      }
    }

    if (!matchEventTypes(preCurrent.trigger.eventTypes, event.type)) {
      const decision = recordDropped(
        preCurrent.id,
        event,
        `event_type_mismatch: ${event.type}`,
        payloadPreview,
        preNowMs,
      );
      return { decision };
    }

    const preFilterOutcome = evaluateEventFilter(event, preCurrent.trigger.filter);
    if (!preFilterOutcome.matched) {
      const decision = recordDropped(preCurrent.id, event, preFilterOutcome.reason, payloadPreview, preNowMs);
      return { decision };
    }

    if (
      deps.store().hasAllowedEventDecision(preCurrent.id, event.source, event.eventId) ||
      deps.store().hasDeferredEvent(preCurrent.id, event.source, event.eventId)
    ) {
      const decision = recordDropped(preCurrent.id, event, 'duplicate_event', payloadPreview, preNowMs);
      return { decision };
    }

    return admitEventLocked(automationId, event, payloadPreview, { wait, sharedPayloadId });
  }

  async function ingestEvent(
    event: RoutineEvent,
    ingestOptions: { wait?: boolean } = {},
  ): Promise<EventIngestResult> {
    assertValidEventId(event.eventId);
    if (deps.isStopped()) throw new ModuleError('automations_stopping');
    const payloadPreview = formatPayloadPreview(event.payload);
    const sharedPayloadId = randomUUID();
    const decisions: AutomationEventDecision[] = [];
    const runs: AutomationRun[] = [];
    let deferredCount = 0;
    let cancelledCount = 0;
    const stoppedByUntil = new Set<string>();

    // 1. Atomic boundary sweep for `until.kind === 'event'` across scheduled and event-triggered routines.
    const untilCandidates = deps.store().listEnabledWithUntilEvent(event.source);
    for (const candidate of untilCandidates) {
      if (deps.isStopped()) throw new ModuleError('automations_stopping');
      const stepNowMs = deps.now();
      const outcome = deps.store().inTransaction(() => {
        const current = deps.store().getRecord(candidate.id);
        if (!current || !current.enabled || current.until?.kind !== 'event') return null;
        if (current.until.source !== event.source) return null;

        if (current.expiresAtMs !== null && stepNowMs >= current.expiresAtMs) {
          const dis = deps.store().disableAutomationWithDispose(current.id, 'expired', stepNowMs);
          const sameSourceTrigger =
            current.trigger.kind === 'event' && current.trigger.source === event.source;
          const decision = sameSourceTrigger
            ? recordDropped(current.id, event, 'routine_expired', payloadPreview, stepNowMs)
            : null;
          return {
            changed: dis.changed,
            disposedDeferred: dis.disposedDeferred,
            decision,
            stopEventCandidate: sameSourceTrigger,
          };
        }

        if (!matchEventTypes(current.until.eventTypes, event.type)) return null;
        if (!evaluateEventFilter(event, current.until.filter).matched) return null;

        const reason = `until_event_matched: ${event.source}:${event.type}`;
        const dis = deps.store().disableAutomationWithDispose(current.id, reason, stepNowMs);
        const decision = recordDropped(current.id, event, reason, payloadPreview, stepNowMs);
        return {
          changed: dis.changed,
          disposedDeferred: dis.disposedDeferred,
          decision,
          stopEventCandidate: true,
        };
      });
      if (!outcome) continue;
      if (outcome.changed) deps.emitChanged();
      settleDisposedDeferred(outcome.disposedDeferred);
      if (outcome.decision) decisions.push(outcome.decision);
      if (outcome.stopEventCandidate) stoppedByUntil.add(candidate.id);
    }

    if (deps.isStopped()) throw new ModuleError('automations_stopping');

    // 2. Candidate selection & independent parallel admission (preserves candidate order in results).
    const eventCandidates = deps
      .store()
      .listEnabledEventTriggered(event.source)
      .filter(candidate => !stoppedByUntil.has(candidate.id));
    const candidateResults = await Promise.all(
      eventCandidates.map(candidate =>
        processIncomingCandidate(
          candidate.id,
          event,
          payloadPreview,
          ingestOptions.wait ?? false,
          sharedPayloadId,
        ),
      ),
    );

    for (const res of candidateResults) {
      if (res.decision) decisions.push(res.decision);
      if (res.run) runs.push(res.run);
      if (res.deferred) deferredCount += 1;
      if (res.cancelled) cancelledCount += 1;
    }

    return {
      decisions,
      runs,
      ...(deferredCount > 0 ? { deferredCount } : {}),
      ...(cancelledCount > 0 ? { cancelledCount } : {}),
    };
  }

  return {
    ingestEvent,
    drainDeferredForAutomation,
    drainAllDeferred,
    settleDisposedDeferred,
    onAutomationDeleted,
    stop,
  };
}
