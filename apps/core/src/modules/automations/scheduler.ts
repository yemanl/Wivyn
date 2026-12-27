import { planCatchUp } from './cron.js';
import { DEFER_RETRY_MS } from './runner-helpers.js';
import type { AutomationRun, AutomationRunTriggerKind } from './schema.js';
import type { AutomationRecord, AutomationsStore, DisposedDeferredEvent } from './store.js';

export type SchedulerDeps = {
  store: () => AutomationsStore;
  now: () => number;
  maxCatchUpMs: number;
  isStopped: () => boolean;
  emitChanged: () => void;
  withAdmissionLock: <T>(automationId: string, fn: () => Promise<T>) => Promise<T>;
  checkTimeGates: (automation: AutomationRecord, nowMs: number) => string | null;
  checkGates: (automation: AutomationRecord, nowMs: number) => Promise<string | null>;
  createRunningRecord: (
    automation: AutomationRecord,
    opts: {
      reason: string | null;
      triggerKind: AutomationRunTriggerKind;
      startedAtMs?: number;
      emitChange?: boolean;
    },
  ) => AutomationRun;
  executeRunningRecord: (
    automation: AutomationRecord,
    running: AutomationRun,
    opts: { reason: string | null; scheduled: boolean },
  ) => Promise<AutomationRun>;
  trackInFlight: <T>(promise: Promise<T>) => Promise<T>;
  reconcileRunningRuns: () => Promise<void>;
  drainAllDeferred: () => Promise<void>;
  settleDisposedDeferred: (disposed: readonly DisposedDeferredEvent[]) => void;
};

function gateConfigChanged(prev: AutomationRecord, next: AutomationRecord): boolean {
  return (
    prev.respectQuietHours !== next.respectQuietHours ||
    prev.idleOnly !== next.idleOnly ||
    prev.activeHoursStartMinute !== next.activeHoursStartMinute ||
    prev.activeHoursEndMinute !== next.activeHoursEndMinute
  );
}

export function createDueScheduler(deps: SchedulerDeps) {
  let scanChain: Promise<void> = Promise.resolve();
  let activeTick: Promise<void> | null = null;
  let tickPending = false;

  async function admitScheduledCandidate(candidateId: string): Promise<{ execution: Promise<AutomationRun> } | null> {
    type ScheduledAdmission =
      | { kind: 'none'; changed: boolean; disposedDeferred?: readonly DisposedDeferredEvent[] }
      | { kind: 'skipped'; run: AutomationRun }
      | { kind: 'launched'; record: AutomationRecord; run: AutomationRun; catchUpNote: string | null };

    const admission = await deps.withAdmissionLock(candidateId, async (): Promise<ScheduledAdmission> => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (deps.isStopped()) return { kind: 'none', changed: false };
        const checkNowMs = deps.now();
        const record = deps.store().getRecord(candidateId);
        if (!record || !record.enabled || record.triggerKind !== 'schedule') {
          return { kind: 'none', changed: false };
        }
        if (record.expiresAtMs !== null && checkNowMs >= record.expiresAtMs) {
          const dis = deps.store().disableAutomationWithDispose(record.id, 'expired', checkNowMs);
          return { kind: 'none', changed: dis.changed, disposedDeferred: dis.disposedDeferred };
        }
        const runningCount = deps.store().countRunningRuns(record.id);
        if (record.maxRuns !== null && record.runCount + runningCount >= record.maxRuns) {
          const dis =
            record.runCount >= record.maxRuns
              ? deps.store().disableAutomationWithDispose(record.id, 'max_runs_reached', checkNowMs)
              : { changed: false, disposedDeferred: [] };
          return { kind: 'none', changed: dis.changed, disposedDeferred: dis.disposedDeferred };
        }
        if (runningCount > 0) return { kind: 'none', changed: false };

        const plan = planCatchUp(
          {
            scheduleKind: record.scheduleKind,
            cronExpr: record.cronExpr,
            intervalMinutes: record.intervalMinutes,
            runAtMs: record.runAtMs,
          },
          record.nextRunAtMs,
          checkNowMs,
          deps.maxCatchUpMs,
        );
        if (plan.kind === 'not_due') return { kind: 'none', changed: false };

        if (plan.kind === 'expired') {
          const skipped = deps.store().inTransaction(() => {
            const latest = deps.store().getRecord(record.id);
            if (!latest || !latest.enabled || latest.triggerKind !== 'schedule') return null;
            if (latest.configRev !== record.configRev) return null;
            deps.store().updateSchedulePointers(latest.id, { nextRunAtMs: plan.nextRunAt });
            return deps.store().createRun({
              automationId: latest.id,
              status: 'skipped',
              reason: `missed_window_expired: ${plan.missedCount} slot(s) older than 7d`,
              startedAtMs: checkNowMs,
              finishedAtMs: checkNowMs,
              triggerKind: 'schedule',
              mode: latest.mode,
            });
          });
          return skipped ? { kind: 'skipped', run: skipped } : { kind: 'none', changed: false };
        }

        const gateReason = await deps.checkGates(record, checkNowMs);
        if (deps.isStopped()) return { kind: 'none', changed: false };

        type ScheduledCommitOutcome =
          | { kind: 'abort'; changed: boolean; disposedDeferred?: readonly DisposedDeferredEvent[] }
          | { kind: 'retry_gates' }
          | { kind: 'skipped'; run: AutomationRun }
          | { kind: 'launched'; record: AutomationRecord; run: AutomationRun; catchUpNote: string | null };

        const commitOutcome = deps.store().inTransaction((): ScheduledCommitOutcome => {
          const commitNowMs = deps.now();
          const latest = deps.store().getRecord(candidateId);
          if (!latest || !latest.enabled || latest.triggerKind !== 'schedule') {
            return { kind: 'abort', changed: false };
          }
          if (latest.expiresAtMs !== null && commitNowMs >= latest.expiresAtMs) {
            const dis = deps.store().disableAutomationWithDispose(latest.id, 'expired', commitNowMs);
            return { kind: 'abort', changed: dis.changed, disposedDeferred: dis.disposedDeferred };
          }
          const latestRunning = deps.store().countRunningRuns(latest.id);
          if (latest.maxRuns !== null && latest.runCount + latestRunning >= latest.maxRuns) {
            const dis =
              latest.runCount >= latest.maxRuns
                ? deps.store().disableAutomationWithDispose(latest.id, 'max_runs_reached', commitNowMs)
                : { changed: false, disposedDeferred: [] };
            return { kind: 'abort', changed: dis.changed, disposedDeferred: dis.disposedDeferred };
          }
          if (latestRunning > 0) return { kind: 'abort', changed: false };

          if (gateConfigChanged(record, latest)) {
            return attempt + 1 < 3 ? { kind: 'retry_gates' } : { kind: 'abort', changed: false };
          }

          const effectivePlan = planCatchUp(
            {
              scheduleKind: latest.scheduleKind,
              cronExpr: latest.cronExpr,
              intervalMinutes: latest.intervalMinutes,
              runAtMs: latest.runAtMs,
            },
            latest.nextRunAtMs,
            commitNowMs,
            deps.maxCatchUpMs,
          );
          if (effectivePlan.kind === 'not_due') return { kind: 'abort', changed: false };
          if (effectivePlan.kind === 'expired') {
            deps.store().updateSchedulePointers(latest.id, { nextRunAtMs: effectivePlan.nextRunAt });
            const skipped = deps.store().createRun({
              automationId: latest.id,
              status: 'skipped',
              reason: `missed_window_expired: ${effectivePlan.missedCount} slot(s) older than 7d`,
              startedAtMs: commitNowMs,
              finishedAtMs: commitNowMs,
              triggerKind: 'schedule',
              mode: latest.mode,
            });
            return { kind: 'skipped', run: skipped };
          }

          const catchUpNote =
            effectivePlan.collapsedCount > 0
              ? `catch_up: collapsed ${effectivePlan.collapsedCount} older missed slot(s)`
              : null;
          const effectiveGateReason = deps.checkTimeGates(latest, commitNowMs) ?? gateReason;
          if (effectiveGateReason) {
            const nextAfterGate =
              latest.scheduleKind === 'once' ? commitNowMs + DEFER_RETRY_MS : effectivePlan.nextRunAt;
            deps.store().updateSchedulePointers(latest.id, { nextRunAtMs: nextAfterGate });
            const skipped = deps.store().createRun({
              automationId: latest.id,
              status: 'skipped',
              reason: catchUpNote ? `${effectiveGateReason} (${catchUpNote})` : effectiveGateReason,
              startedAtMs: commitNowMs,
              finishedAtMs: commitNowMs,
              triggerKind: 'schedule',
              mode: latest.mode,
            });
            return { kind: 'skipped', run: skipped };
          }

          deps.store().updateSchedulePointers(latest.id, {
            lastRunAtMs: commitNowMs,
            nextRunAtMs: effectivePlan.nextRunAt,
          });
          const running = deps.createRunningRecord(latest, {
            reason: catchUpNote,
            triggerKind: 'schedule',
            startedAtMs: commitNowMs,
            emitChange: false,
          });
          return { kind: 'launched', record: latest, run: running, catchUpNote };
        });

        if (commitOutcome.kind === 'retry_gates') continue;
        if (commitOutcome.kind === 'abort') {
          return {
            kind: 'none',
            changed: commitOutcome.changed,
            ...(commitOutcome.disposedDeferred ? { disposedDeferred: commitOutcome.disposedDeferred } : {}),
          };
        }
        return commitOutcome;
      }
      return { kind: 'none', changed: false };
    });

    if (admission.kind === 'none') {
      if (admission.changed) deps.emitChanged();
      if (admission.disposedDeferred?.length) deps.settleDisposedDeferred(admission.disposedDeferred);
      return null;
    }
    if (admission.kind === 'skipped') {
      deps.emitChanged();
      return { execution: Promise.resolve(admission.run) };
    }

    deps.emitChanged();
    // Launch execution tracked independently so subsequent scheduler scans never wait on settlement.
    return {
      execution: deps.trackInFlight(
        deps.executeRunningRecord(admission.record, admission.run, {
          reason: admission.catchUpNote,
          scheduled: true,
        }),
      ),
    };
  }

  async function scanAndAdmitDueInternal(): Promise<Array<Promise<AutomationRun>>> {
    if (deps.isStopped()) return [];
    await deps.reconcileRunningRuns().catch(() => {});
    if (deps.isStopped()) return [];
    await deps.drainAllDeferred().catch(() => {});
    if (deps.isStopped()) return [];

    const scanNowMs = deps.now();
    const { expired, disposedDeferred } = deps.store().disableExpiredAutomationsWithDispose(scanNowMs);
    if (expired.length > 0) deps.emitChanged();
    if (disposedDeferred.length > 0) deps.settleDisposedDeferred(disposedDeferred);

    const due = deps.store().dueAutomations(scanNowMs);
    const launched = await Promise.all(due.map(candidate => admitScheduledCandidate(candidate.id)));
    return launched
      .filter((item): item is { execution: Promise<AutomationRun> } => item !== null)
      .map(item => item.execution);
  }

  function runSerializedScan(): Promise<Array<Promise<AutomationRun>>> {
    const next = scanChain.catch(() => {}).then(() => scanAndAdmitDueInternal());
    scanChain = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  function tickDue(): Promise<void> {
    if (deps.isStopped()) return Promise.resolve();
    if (activeTick) {
      tickPending = true;
      return activeTick;
    }
    activeTick = (async () => {
      try {
        do {
          tickPending = false;
          await runSerializedScan();
        } while (tickPending && !deps.isStopped());
      } finally {
        activeTick = null;
        tickPending = false;
      }
    })();
    return activeTick;
  }

  async function drainDue(): Promise<AutomationRun[]> {
    const launched = await runSerializedScan();
    return Promise.all(launched);
  }

  return { tickDue, drainDue };
}
