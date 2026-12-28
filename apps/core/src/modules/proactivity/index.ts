import { type AutomationRun, serve } from '@wivyn/protocol';
import { defineModule, section } from '../../runtime/module.js';
import { type BriefingEngine, createBriefingEngine } from './briefing.js';
import { createProactivityGate, type ProactivityGate, sanitizeOutreachText } from './gate.js';
import {
  BRIEFING_POLL_INTERVAL_MS,
  type ProactivityApi,
  proactivityContract,
} from './schema.js';
import { openProactivityStore, type ProactivityStore } from './store.js';
import { isInQuietHours } from './time.js';
import { proactivityTools, renderProactivitySection } from './tools.js';

export type {
  Briefing,
  BriefingKind,
  BriefingOutcome,
  BriefingSections,
  DeliveryChannel,
  DigestItem,
  OverrideMode,
  OverrideScopeKind,
  ProactiveCandidate,
  ProactiveDeliveryOutcome,
  ProactiveLedgerEntry,
  ProactiveSubmitResult,
  ProactivityApi,
  ProactivityDecision,
  ProactivityOverride,
  ProactivityPreferences,
  ProactivityPreferencesPatch,
  ProactivitySourceKind,
  ProactivityUrgency,
  QuietHoursConfig,
  SetOverrideInput,
} from './schema.js';

export type ProactivityModuleOptions = {
  pollIntervalMs?: number;
};

function formatRoutineTelegramText(run: AutomationRun, automationName: string): string {
  if (run.status === 'succeeded') {
    const body = run.summary?.trim() || 'Completed.';
    const branchLine = run.stagedBranch ? `\nStaged branch: ${run.stagedBranch}` : '';
    return `[Automation succeeded] ${automationName}\n${body}${branchLine}`;
  }
  const detail = run.error?.trim() || run.reason?.trim() || 'Execution failed.';
  return `[Automation failed] ${automationName}\n${detail}`;
}

export function proactivityModule(options: ProactivityModuleOptions = {}) {
  return defineModule(ctx => {
    let store: ProactivityStore | undefined;
    let gate: ProactivityGate | undefined;
    let briefingEngine: BriefingEngine | undefined;
    let unsubscribeAutomations = () => {};
    let timer: ReturnType<typeof setInterval> | undefined;
    let startupRecovery: Promise<void> = Promise.resolve();
    const reconciledRunIds = new Set<string>();
    let stopped = false;

    const requireStore = (): ProactivityStore => {
      if (!store) throw new Error('proactivity_not_started');
      return store;
    };

    const requireGate = (): ProactivityGate => {
      if (!gate) throw new Error('proactivity_not_started');
      return gate;
    };

    const requireBriefings = (): BriefingEngine => {
      if (!briefingEngine) throw new Error('proactivity_not_started');
      return briefingEngine;
    };

    const emitChanged = () => ctx.emit('changed', {});

    const currentSnapshot = () => {
      const s = requireStore();
      const nowMs = ctx.now();
      const preferences = s.getPreferences();
      const overrides = s.listOverrides(nowMs);
      const budget = s.countBudgetUsage(nowMs, preferences.quietHours.timezone);
      return {
        preferences,
        overrides,
        usage: {
          hourUsed: budget.hourUsed,
          dayUsed: budget.dayUsed,
          inQuietHours: isInQuietHours(nowMs, preferences.quietHours),
          pendingDigestCount: s.countPendingDigestItems(),
        },
      };
    };

    function handleAutomationRunCompleted(run: AutomationRun, fromReconcile = false): void {
      if (stopped || !store || !gate) return;
      if (run.status !== 'succeeded' && run.status !== 'failed') return;

      if (!fromReconcile && reconciledRunIds.has(run.id)) {
        reconciledRunIds.delete(run.id);
        return;
      }

      const automation = ctx.has('automations') ? ctx.use('automations').get(run.automationId) : undefined;
      const name = automation?.name ?? run.automationId;
      const delivery = automation?.delivery ?? 'immediate';
      const deliveryChannel = automation?.deliveryChannel ?? 'default';
      const deliveryTarget = automation?.deliveryTarget ?? null;
      const topic = automation?.topic ?? null;
      const urgency = automation?.urgency ?? 'normal';

      const startedMs = Date.parse(run.startedAt);
      const finishedMs = run.finishedAt ? Date.parse(run.finishedAt) : ctx.now();
      const durationMs =
        Number.isFinite(startedMs) && Number.isFinite(finishedMs)
          ? Math.max(0, Math.round(finishedMs - startedMs))
          : 0;

      const body =
        run.status === 'succeeded'
          ? (run.summary?.trim() || 'Completed.')
          : (run.error?.trim() || run.reason?.trim() || 'Execution failed.');

      const noticeKind =
        run.requestId
          ? (run.status === 'succeeded' ? ('completed' as const) : ('failed' as const))
          : (run.status === 'failed' ? ('failed' as const) : ('proactive' as const));
      const noticeEventId = run.requestId
        ? `${run.status === 'succeeded' ? 'completed' : 'failed'}:${run.requestId}`
        : `routine:${run.automationId}:${run.id}`;

      gate.submit({
        dedupKey: `routine:${run.automationId}:${run.id}`,
        sourceKind: 'routine',
        sourceId: run.id,
        automationId: run.automationId,
        topic,
        urgency,
        delivery,
        channelOverride: deliveryChannel,
        deliveryTarget,
        title: name,
        body,
        telegramText: formatRoutineTelegramText(run, name),
        conversationId: run.conversationId ?? null,
        requestId: run.requestId ?? null,
        noticeEventId,
        noticeKind,
        durationMs,
      });
    }

    /** Reconciles terminal automation runs missing a gate decision (e.g. restart-interrupted runs or crash before listener). */
    function reconcileUnhandledRoutineRuns(): void {
      if (stopped || !store || !gate || !ctx.has('automations')) return;
      const s = store;
      const autoApi = ctx.use('automations');
      const recCursor = s.getBriefingCursor('routine_reconcile');
      let wmMs = recCursor.routineRunWatermarkMs;
      let wmId = recCursor.routineRunWatermarkId;
      let advanced = false;

      for (let page = 0; page < 25; page++) {
        const runs = autoApi.runs({
          sinceMs: wmMs,
          afterId: wmId,
          excludeRunning: true,
          order: 'asc',
          limit: 200,
        });
        if (runs.length === 0) break;
        for (const run of runs) {
          const ts = Date.parse(run.finishedAt ?? run.startedAt);
          if (Number.isFinite(ts) && (ts > wmMs || (ts === wmMs && run.id > wmId))) {
            wmMs = ts;
            wmId = run.id;
            advanced = true;
          }
          if (run.status !== 'succeeded' && run.status !== 'failed') continue;
          const dedupKey = `routine:${run.automationId}:${run.id}`;
          if (s.hasAnyLedgerEntryForDedupKey(dedupKey)) continue;
          reconciledRunIds.add(run.id);
          handleAutomationRunCompleted(run, true);
        }
        if (runs.length < 200) break;
      }

      if (advanced) {
        s.saveBriefingCursor({
          ...recCursor,
          key: 'routine_reconcile',
          lastCheckedAt: ctx.now(),
          routineRunWatermarkMs: wmMs,
          routineRunWatermarkId: wmId,
          updatedAt: ctx.now(),
        });
      }
    }

    const api: ProactivityApi = {
      getPreferences: () => requireStore().getPreferences(),
      getQuietHours: () => requireStore().getPreferences().quietHours,
      isInQuietHours: (nowMs = ctx.now()) =>
        isInQuietHours(nowMs, requireStore().getPreferences().quietHours),
      updatePreferences: patch => {
        const updated = requireStore().updatePreferences(patch);
        emitChanged();
        return updated;
      },
      setOverride: input => {
        const updated = requireStore().setOverride(input);
        emitChanged();
        return updated;
      },
      removeOverride: (scopeKind, scopeId) => {
        const removed = requireStore().removeOverride(scopeKind, scopeId);
        if (removed) emitChanged();
        return removed;
      },
      submit: candidate => requireGate().submit(candidate),
      confirmDesktopDelivery: (ledgerId, delivered) =>
        requireGate().confirmDesktopDelivery(ledgerId, delivered),
      sanitizeText: raw => sanitizeOutreachText(raw),
      canSurfacePresence: composedAtMs => requireGate().canSurfacePresence(composedAtMs),
      generateBriefing: opts => requireBriefings().generateBriefing(opts),
      drainDue: () => requireBriefings().drainDue(),
      flushDeliveries: async () => {
        await startupRecovery.catch(() => {});
        if (gate) await gate.flushDeliveries();
      },
    };

    return {
      name: 'proactivity',
      rootOnly: true,
      description:
        'Unified proactive outreach gate, IANA-timezone quiet hours, budgets, overrides, digest batching, and structured briefings.',
      api,
      sections: [
        section('proactivity', () => (store ? renderProactivitySection(store.getPreferences()) : undefined)),
      ],
      tools: proactivityTools(requireStore, requireBriefings, ctx, emitChanged),
      methods: serve(proactivityContract, {
        preferences: async () => currentSnapshot(),
        updatePreferences: async input => {
          requireStore().updatePreferences(input);
          emitChanged();
          return currentSnapshot();
        },
        setOverride: async input => {
          const updated = requireStore().setOverride(input);
          emitChanged();
          return updated;
        },
        removeOverride: async ({ scopeKind, scopeId }) => {
          const removed = requireStore().removeOverride(scopeKind, scopeId);
          if (removed) emitChanged();
          return { removed };
        },
        generateBriefing: async input =>
          requireBriefings().generateBriefing({
            kind: input.kind ?? 'on_demand',
            force: input.force ?? false,
            deliver: input.deliver ?? true,
          }),
        briefings: async input => ({
          briefings: requireStore().listBriefings({
            ...(input.kind !== undefined ? { kind: input.kind } : {}),
            ...(input.outcome !== undefined ? { outcome: input.outcome } : {}),
            ...(input.limit !== undefined ? { limit: input.limit } : {}),
            ...(input.offset !== undefined ? { offset: input.offset } : {}),
          }),
        }),
        digestItems: async input => ({
          items: requireStore().listDigestItems({
            ...(input.status !== undefined ? { status: input.status } : {}),
            ...(input.topic !== undefined ? { topic: input.topic } : {}),
            ...(input.limit !== undefined ? { limit: input.limit } : {}),
            ...(input.offset !== undefined ? { offset: input.offset } : {}),
          }),
        }),
        ledger: async input => ({
          entries: requireStore().listLedger({
            ...(input.sourceKind !== undefined ? { sourceKind: input.sourceKind } : {}),
            ...(input.decision !== undefined ? { decision: input.decision } : {}),
            ...(input.limit !== undefined ? { limit: input.limit } : {}),
            ...(input.offset !== undefined ? { offset: input.offset } : {}),
          }),
        }),
      }),
      async start() {
        stopped = false;
        reconciledRunIds.clear();
        startupRecovery = Promise.resolve();
        store = await openProactivityStore(ctx.directory, ctx.now);
        gate = createProactivityGate(requireStore, ctx, entry => ctx.emit('dispatched', entry));
        briefingEngine = createBriefingEngine(
          requireStore,
          requireGate,
          ctx,
          briefing => ctx.emit('briefing', briefing),
          reconcileUnhandledRoutineRuns,
        );
      },
      ready() {
        if (stopped) return;
        if (ctx.has('automations')) {
          unsubscribeAutomations = ctx.use('automations').onRunCompleted(run => {
            handleAutomationRunCompleted(run, false);
          });
        }
        // Reconcile interrupted/unhandled automation runs & recover any pending crash dispatches.
        reconcileUnhandledRoutineRuns();
        startupRecovery = (async () => {
          if (stopped || !gate || !briefingEngine) return;
          await gate.recoverPendingDispatches();
          if (stopped || !briefingEngine) return;
          await briefingEngine.reconcilePendingBriefingCommits();
        })().catch(() => {});

        const pollMs = options.pollIntervalMs ?? BRIEFING_POLL_INTERVAL_MS;
        if (pollMs > 0) {
          timer = setInterval(() => {
            if (stopped || !briefingEngine) return;
            void briefingEngine.drainDue().catch(() => {});
          }, pollMs);
          timer.unref();
        }
      },
      async stop() {
        stopped = true;
        if (timer) {
          clearInterval(timer);
          timer = undefined;
        }
        unsubscribeAutomations();
        unsubscribeAutomations = () => {};
        await startupRecovery.catch(() => {});
        if (gate) {
          await gate.flushDeliveries().catch(() => {});
        }
        store?.close();
        store = undefined;
        gate = undefined;
        briefingEngine = undefined;
        reconciledRunIds.clear();
      },
    };
  });
}

export default proactivityModule();
