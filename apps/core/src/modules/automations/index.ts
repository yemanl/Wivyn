import { EVENT_INGEST_RESULT_LIMIT, ModuleError, serve, WIRE_LIMITS } from '@wivyn/protocol';
import { type ConversationId, defineModule, section } from '../../runtime/module.js';
import { guardStandingOrderFields } from '../../runtime/mind-secrets.js';
import { createAutomationRunner, type RunnerOptions } from './runner.js';
import {
  type Automation,
  type AutomationEventDecision,
  type AutomationEventDecisionKind,
  type AutomationRun,
  type AutomationRunStatus,
  automationsContract,
  type CreateAutomationInput,
  ROUTINE_SILENT_TOOL,
  type StandingOrder,
  type UpdateAutomationInput,
  type UpsertStandingOrderInput,
} from './schema.js';
import { type AutomationsStore, type DeferredQueueLimits, openAutomationsStore } from './store.js';
import { automationTools } from './tools.js';
import {
  type EventIngestResult,
  type EventSource,
  type EventSourceContext,
  type RoutineEvent,
  type WebhookConfig,
  WebhookEventSource,
} from './webhook.js';

const POLL_INTERVAL_MS = 15_000;
const MAX_IPC_REPLY_BYTES = WIRE_LIMITS.replyBytes - 512_000;

function packBoundedItems<T>(
  source: readonly T[],
  maxRecords: number,
  budgetBytes: number,
): { items: T[]; usedBytes: number; truncated: boolean } {
  const items: T[] = [];
  let usedBytes = 0;
  for (const entry of source) {
    if (items.length >= maxRecords) {
      return { items, usedBytes, truncated: true };
    }
    const entryBytes = Buffer.byteLength(JSON.stringify(entry), 'utf8') + (items.length > 0 ? 1 : 0);
    if (usedBytes + entryBytes > budgetBytes) {
      return { items, usedBytes, truncated: true };
    }
    items.push(entry);
    usedBytes += entryBytes;
  }
  return { items, usedBytes, truncated: false };
}

export type { EventIngestResult, EventSink, EventSource, EventSourceContext, RoutineEvent, WebhookConfig } from './webhook.js';
export { WebhookEventSource } from './webhook.js';

export type AutomationsApi = {
  list(options?: { includeDisabled?: boolean }): Automation[];
  create(input: CreateAutomationInput): Automation;
  update(input: UpdateAutomationInput): Automation;
  remove(id: string): boolean;
  runNow(
    id: string,
    options?: { callerConversationId?: string; callerConversationIds?: readonly string[] },
  ): Promise<AutomationRun>;
  runs(options?: {
    automationId?: string;
    eventSource?: string;
    eventId?: string;
    status?: AutomationRunStatus;
    limit?: number;
    offset?: number;
  }): AutomationRun[];
  ingestEvent(event: RoutineEvent, options?: { wait?: boolean }): Promise<EventIngestResult>;
  eventDecisions(options?: {
    automationId?: string;
    source?: string;
    eventId?: string;
    decision?: AutomationEventDecisionKind;
    limit?: number;
    offset?: number;
  }): AutomationEventDecision[];
  getEventCursor(sourceId: string): string | null;
  setEventCursor(sourceId: string, cursor: string | null): void;
  webhookAddress(): { host: string; port: number } | null;
  onRunCompleted(listener: (run: AutomationRun) => void): () => void;
  standingOrders(options?: { includeDisabled?: boolean; limit?: number | null }): StandingOrder[];
  upsertStandingOrder(input: UpsertStandingOrderInput): StandingOrder;
  deleteStandingOrder(id: string): boolean;
  onStandingOrderChanged(
    listener: (event: { kind: 'upsert'; order: StandingOrder } | { kind: 'delete'; id: string }) => void,
  ): () => void;
  drainDue(): Promise<AutomationRun[]>;
  tickDue(): Promise<void>;
  deferredStorageStats(): { totalCount: number; totalBytes: number; payloadCount: number };
};

declare module '../../runtime/module.js' {
  interface ModuleApis {
    automations: AutomationsApi;
  }
}

export type AutomationsModuleOptions = Pick<
  RunnerOptions,
  'scriptTimeoutMs' | 'maxCatchUpMs' | 'getQuietHours' | 'isIdle' | 'agentHandler'
> & {
  pollIntervalMs?: number;
  eventSources?: readonly EventSource[];
  webhookConfig?: WebhookConfig;
  disableBuiltinWebhook?: boolean;
  deferredLimits?: DeferredQueueLimits;
};

export function automationsModule(options: AutomationsModuleOptions = {}) {
  return defineModule(ctx => {
    let store: AutomationsStore | undefined;
    let runner: ReturnType<typeof createAutomationRunner> | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let unsubscribeWorking = () => {};
    let unsubscribeRecovered = () => {};
    let stopped = false;
    let resolveStopSignal = () => {};
    let stopSignalPromise = new Promise<void>(resolve => {
      resolveStopSignal = resolve;
    });
    let startupPromise: Promise<void> | undefined;
    let builtinWebhook: WebhookEventSource | undefined;
    const startedSources: EventSource[] = [];
    const activeOwnerConversations = new Set<string>();
    const runCompletedListeners = new Set<(run: AutomationRun) => void>();
    const standingOrderListeners = new Set<
      (event: { kind: 'upsert'; order: StandingOrder } | { kind: 'delete'; id: string }) => void
    >();
    const emitStandingOrderChanged = (
      event: { kind: 'upsert'; order: StandingOrder } | { kind: 'delete'; id: string },
    ) => {
      for (const listener of standingOrderListeners) {
        try {
          listener(event);
        } catch {
          // Listener failure must not break standing order persistence.
        }
      }
    };

    const requireStore = (): AutomationsStore => {
      if (!store) throw new Error('automations_not_started');
      return store;
    };

    const requireRunner = () => {
      if (!runner) throw new Error('automations_not_started');
      return runner;
    };

    const emitChanged = () => ctx.emit('changed', {});

    const notifyRunCompleted = (run: AutomationRun) => {
      ctx.emit('runCompleted', run);
      for (const listener of runCompletedListeners) {
        try {
          listener(run);
        } catch {
          // Isolate listener errors from scheduler flow.
        }
      }
    };

    async function checkSystemIdle(): Promise<boolean> {
      if (options.isIdle) return options.isIdle();
      if (activeOwnerConversations.size > 0) return false;
      if (!ctx.has('conversations')) return true;
      const conversations = ctx.use('conversations');
      const list = await conversations.list();
      return !list.some(item => conversations.isWorking(item.conversationId));
    }

    async function isRoutineTurn(native: ConversationId): Promise<boolean> {
      if (!ctx.has('conversations')) return false;
      const conversations = ctx.use('conversations');
      if (typeof conversations.activeTurnOf !== 'function') return false;
      const active = await conversations.activeTurnOf(native);
      return Boolean(active && !active.childConversationId && active.origin === 'routine');
    }

    async function isOwnerTurn(native: ConversationId, taskId?: number): Promise<boolean> {
      if (!ctx.has('conversations')) return false;
      const conversations = ctx.use('conversations');
      if (typeof conversations.activeTurnOf !== 'function') return false;
      const active = await conversations.activeTurnOf(native, taskId !== undefined ? { taskId } : undefined);
      return Boolean(active && !active.childConversationId && active.rootRequestId && active.origin === 'owner');
    }

    async function resolveCallerConversationIds(native?: ConversationId): Promise<string[]> {
      if (!native || !ctx.has('conversations')) return [];
      const conversations = ctx.use('conversations');
      const ids = new Set<string>();
      if (typeof conversations.idOf === 'function') {
        const selfId = await conversations.idOf(native).catch(() => undefined);
        if (selfId) ids.add(selfId);
      }
      if (typeof conversations.activeTurnOf === 'function') {
        const active = await conversations.activeTurnOf(native).catch(() => undefined);
        if (active?.rootConversationId) ids.add(active.rootConversationId);
        if (active?.childConversationId) ids.add(active.childConversationId);
      }
      return [...ids];
    }

    const sourceContext: EventSourceContext = {
      now: ctx.now,
      sink: {
        ingest: (event, ingestOpts) => {
          if (stopped) return Promise.reject(new ModuleError('automations_stopping'));
          return requireRunner().ingestEvent(event, ingestOpts);
        },
      },
      getCursor: sourceId => requireStore().getEventCursor(sourceId),
      setCursor: (sourceId, cursor) => requireStore().setEventCursor(sourceId, cursor),
    };

    function collectEventSources(): EventSource[] {
      const byId = new Map<string, EventSource>();
      if (!options.disableBuiltinWebhook) {
        builtinWebhook = new WebhookEventSource(
          options.webhookConfig ? { config: options.webhookConfig } : { home: ctx.home },
        );
        byId.set(builtinWebhook.id, builtinWebhook);
      } else {
        builtinWebhook = undefined;
      }
      for (const contributed of ctx.contributions('automations.eventSource')) {
        byId.set(contributed.id, contributed);
      }
      for (const injected of options.eventSources ?? []) {
        byId.set(injected.id, injected);
      }
      return [...byId.values()];
    }

    const api: AutomationsApi = {
      list: opts => requireStore().listAutomations(opts?.includeDisabled ?? true),
      create: input => {
        const created = requireStore().createAutomation(input);
        emitChanged();
        return created;
      },
      update: input => {
        const { automation, disposedDeferred } = requireStore().updateAutomationWithDisposed(input);
        emitChanged();
        if (disposedDeferred.length > 0 && runner) {
          runner.settleDisposedDeferred(disposedDeferred);
        }
        return automation;
      },
      remove: id => {
        const { deleted, deferredIds } = requireStore().deleteAutomationWithDeferred(id);
        if (deleted) {
          runner?.onAutomationDeleted(id, deferredIds);
          emitChanged();
        }
        return deleted;
      },
      runNow: (id, runOpts) => requireRunner().runNow(id, runOpts),
      runs: opts => requireStore().listRuns(opts),
      ingestEvent: (event, ingestOpts) => {
        if (stopped) return Promise.reject(new ModuleError('automations_stopping'));
        return requireRunner().ingestEvent(event, ingestOpts);
      },
      eventDecisions: opts => requireStore().listEventDecisions(opts),
      getEventCursor: sourceId => requireStore().getEventCursor(sourceId),
      setEventCursor: (sourceId, cursor) => requireStore().setEventCursor(sourceId, cursor),
      webhookAddress: () => builtinWebhook?.address() ?? null,
      onRunCompleted(listener) {
        runCompletedListeners.add(listener);
        return () => {
          runCompletedListeners.delete(listener);
        };
      },
      standingOrders: opts =>
        requireStore().listStandingOrders(opts?.includeDisabled ?? true, opts?.limit === undefined ? 200 : opts.limit),
      upsertStandingOrder: input => {
        const guarded = guardStandingOrderFields(input);
        if (guarded.blocked) {
          throw new ModuleError('secret_or_pii_blocked');
        }
        const saved = requireStore().upsertStandingOrder(guarded.order);
        emitChanged();
        emitStandingOrderChanged({ kind: 'upsert', order: saved });
        return saved;
      },
      deleteStandingOrder: id => {
        const deleted = requireStore().deleteStandingOrder(id);
        if (deleted) {
          emitChanged();
          emitStandingOrderChanged({ kind: 'delete', id });
        }
        return deleted;
      },
      onStandingOrderChanged(listener) {
        standingOrderListeners.add(listener);
        return () => {
          standingOrderListeners.delete(listener);
        };
      },
      drainDue: () => requireRunner().drainDue(),
      tickDue: () => requireRunner().tickDue(),
      deferredStorageStats: () => ({
        totalCount: requireStore().countDeferredEvents(),
        totalBytes: requireStore().deferredBytesTotal(),
        payloadCount: requireStore().countDeferredPayloads(),
      }),
    };

    return {
      name: 'automations',
      rootOnly: true,
      description:
        'Resident routine engine: scheduled and event-driven watchdogs, background agent routines, code dry-runs, bounded lifecycles, and standing orders.',
      sections: [
        section('automations', () =>
          [
            'Resident automations & standing orders are deferred: call `tool_search({ query: "automation" })` or `tool_search({ query: "standing_order" })` then call them directly.',
            '- One-off ping -> `reminder_set`; ongoing prompt rule -> `standing_order_set`; facts/episodes -> `memory_remember`; scheduled (`cron`/`interval`/`once`) or event-triggered (`trigger: { kind: "event", source, eventTypes?, filter? }`) bounded routine (`expiresAt`/`maxRuns`/`until`) -> `automation_create` (`automation_list`/`automation_update`/`automation_run_now`/`automation_runs`/`automation_event_decisions`, gating: `respectQuietHours`/`idleOnly`/active hours).',
            `- Modes: \`script_only\` (zero-token script under \`${ctx.home}/scripts/\`, secrets stripped; exit 0 + empty stdout = silent, stdout = alert, non-zero = fail), \`agent\`, \`code_dry_run\` (LayerFS staged branch). During a routine run, call \`${ROUTINE_SILENT_TOOL}\` when nothing new needs reporting.`,
          ].join('\n'),
        ),
        section('standing_orders', () => (store ? store.renderStandingOrdersSection(ctx.has('memory') && ctx.has('pulse') ? { onlyTruncated: true } : undefined) : undefined)),
      ],
      tools: automationTools(() => ({
        list: includeDisabled => api.list({ includeDisabled: includeDisabled ?? true }),
        create: input => api.create(input),
        update: input => api.update(input),
        runNow: async (id, callOpts) => {
          const callerConversationIds = await resolveCallerConversationIds(callOpts?.callerNativeConversationId);
          return api.runNow(id, callerConversationIds.length > 0 ? { callerConversationIds } : undefined);
        },
        runs: opts => {
          const filter = {
            ...(opts?.automationId !== undefined ? { automationId: opts.automationId } : {}),
            ...(opts?.status !== undefined ? { status: opts.status } : {}),
          };
          const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200);
          const offset = Math.max(opts?.offset ?? 0, 0);
          return requireStore().inTransaction(() => {
            const runs = requireStore().listRuns({ ...filter, limit, offset });
            const total = requireStore().countRuns(filter);
            return { runs, total, truncated: offset + runs.length < total };
          });
        },
        eventDecisions: opts => api.eventDecisions(opts),
        upsertStandingOrder: input => api.upsertStandingOrder(input),
        isRoutineTurn,
        isOwnerTurn,
      })),
      api,
      methods: serve(automationsContract, {
        list: async ({ includeDisabled }) => ({
          automations: api.list(includeDisabled === undefined ? undefined : { includeDisabled }),
        }),
        create: async input => api.create(input),
        update: async input => api.update(input),
        delete: async ({ id }) => ({ deleted: api.remove(id) }),
        runNow: async ({ id }) => api.runNow(id),
        runs: async ({ automationId, eventSource, eventId, status, limit, offset }) => {
          const filter = {
            ...(automationId !== undefined ? { automationId } : {}),
            ...(eventSource !== undefined ? { eventSource } : {}),
            ...(eventId !== undefined ? { eventId } : {}),
            ...(status !== undefined ? { status } : {}),
          };
          const effectiveLimit = Math.min(Math.max(limit ?? 50, 1), 200);
          const effectiveOffset = Math.max(offset ?? 0, 0);
          const { rawRuns, total } = requireStore().inTransaction(() => ({
            rawRuns: requireStore().listRuns({ ...filter, limit: effectiveLimit, offset: effectiveOffset }),
            total: requireStore().countRuns(filter),
          }));
          const packed = packBoundedItems(rawRuns, effectiveLimit, MAX_IPC_REPLY_BYTES - 160);
          const truncated = packed.truncated || effectiveOffset + packed.items.length < total;
          return {
            runs: packed.items,
            total,
            ...(truncated ? { truncated: true } : {}),
          };
        },
        ingestEvent: async input => {
          const occurredAtMs = input.occurredAt ? Date.parse(input.occurredAt) : ctx.now();
          if (!Number.isFinite(occurredAtMs)) {
            throw new ModuleError('invalid_timestamp');
          }
          const result = await api.ingestEvent(
            {
              source: input.source,
              type: input.type,
              eventId: input.eventId,
              ...(input.subject !== undefined ? { subject: input.subject } : {}),
              occurredAtMs,
              payload: input.payload ?? {},
              ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
            },
            { wait: input.wait ?? false },
          );
          const totalDecisions = result.decisions.length;
          const totalRuns = result.runs.length;
          const deferredCount = result.deferredCount ?? 0;
          const cancelledCount = result.cancelledCount ?? 0;
          const baseBytes = Buffer.byteLength(
            JSON.stringify({
              decisions: [],
              runs: [],
              totalDecisions,
              totalRuns,
              ...(deferredCount > 0 ? { deferredCount } : {}),
              ...(cancelledCount > 0 ? { cancelledCount } : {}),
              truncated: true,
            }),
            'utf8',
          );
          const packedDecisions = packBoundedItems(
            result.decisions,
            EVENT_INGEST_RESULT_LIMIT,
            Math.max(0, MAX_IPC_REPLY_BYTES - baseBytes),
          );
          const packedRuns = packBoundedItems(
            result.runs,
            EVENT_INGEST_RESULT_LIMIT,
            Math.max(0, MAX_IPC_REPLY_BYTES - baseBytes - packedDecisions.usedBytes),
          );
          const truncated = packedDecisions.truncated || packedRuns.truncated;
          return {
            decisions: packedDecisions.items,
            runs: packedRuns.items,
            totalDecisions,
            totalRuns,
            ...(deferredCount > 0 ? { deferredCount } : {}),
            ...(cancelledCount > 0 ? { cancelledCount } : {}),
            truncated,
          };
        },
        eventDecisions: async ({ automationId, source, eventId, decision, limit, offset }) => ({
          decisions: api.eventDecisions({
            ...(automationId !== undefined ? { automationId } : {}),
            ...(source !== undefined ? { source } : {}),
            ...(eventId !== undefined ? { eventId } : {}),
            ...(decision !== undefined ? { decision } : {}),
            ...(limit !== undefined ? { limit } : {}),
            ...(offset !== undefined ? { offset } : {}),
          }),
        }),
        standingOrders: async ({ includeDisabled }) => ({
          orders: api.standingOrders(includeDisabled === undefined ? undefined : { includeDisabled }),
        }),
        upsertStandingOrder: async input => api.upsertStandingOrder(input),
        deleteStandingOrder: async ({ id }) => ({ deleted: api.deleteStandingOrder(id) }),
      }),
      async start() {
        stopped = false;
        stopSignalPromise = new Promise<void>(resolve => {
          resolveStopSignal = resolve;
        });
        startedSources.length = 0;
        store = await openAutomationsStore(ctx.directory, ctx.now, ctx.home, options.deferredLimits);
        store.recoverInterruptedRuns();
        if (ctx.has('conversations')) {
          const convApi = ctx.use('conversations');
          unsubscribeWorking = convApi.onWorking((id, working, activity) => {
            if (activity?.origin === 'pulse') return;
            if (working) activeOwnerConversations.add(id);
            else activeOwnerConversations.delete(id);
          });
          if (typeof convApi.onRecovered === 'function') {
            unsubscribeRecovered = convApi.onRecovered(() => {
              if (!stopped && runner) {
                void runner
                  .reconcileRunningRuns()
                  .then(() => runner?.drainDeferred())
                  .catch(() => {});
              }
            });
          }
        }
        runner = createAutomationRunner(requireStore, ctx, {
          ...(options.scriptTimeoutMs !== undefined ? { scriptTimeoutMs: options.scriptTimeoutMs } : {}),
          ...(options.maxCatchUpMs !== undefined ? { maxCatchUpMs: options.maxCatchUpMs } : {}),
          ...(options.getQuietHours ? { getQuietHours: options.getQuietHours } : {}),
          isIdle: checkSystemIdle,
          ...(options.agentHandler ? { agentHandler: options.agentHandler } : {}),
          onRunCompleted: notifyRunCompleted,
          onChanged: emitChanged,
        });
      },
      ready() {
        if (stopped) return;
        const sources = collectEventSources();
        startupPromise = (async () => {
          if (ctx.has('conversations')) {
            const convApi = ctx.use('conversations');
            if (typeof convApi.recovered === 'function') {
              await Promise.race([convApi.recovered(), stopSignalPromise]);
            }
          }
          if (stopped || !runner) return;

          try {
            await runner.reconcileRunningRuns();
            await runner.drainDeferred();
          } catch (error) {
            if (!stopped) {
              console.error(
                'automations startup reconciliation failed',
                error instanceof Error ? error.name : 'Error',
              );
            }
          }
          if (stopped || !runner) return;

          for (const source of sources) {
            if (stopped) break;
            try {
              await source.start(sourceContext);
              if (stopped) {
                await Promise.resolve(source.stop()).catch(() => {});
                break;
              }
              startedSources.push(source);
            } catch (error) {
              if (!stopped) {
                console.error(
                  `automations event source "${source.id}" failed to start`,
                  error instanceof Error ? error.name : 'Error',
                );
              }
            }
          }
          if (stopped || !runner) return;

          const intervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS;
          if (intervalMs > 0) {
            timer = setInterval(() => {
              if (stopped || !runner) return;
              void runner.tickDue().catch(() => {});
              for (const source of startedSources) {
                if (typeof source.poll === 'function') {
                  void source.poll().catch(() => {});
                }
              }
            }, intervalMs);
            timer.unref();
            await runner.tickDue().catch(() => {});
          }
        })().catch(() => {});
      },
      async stop() {
        stopped = true;
        resolveStopSignal();
        if (timer) {
          clearInterval(timer);
          timer = undefined;
        }
        unsubscribeWorking();
        unsubscribeWorking = () => {};
        unsubscribeRecovered();
        unsubscribeRecovered = () => {};
        activeOwnerConversations.clear();
        // Stop accepting new source requests first, then reject uncommitted in-flight admissions.
        builtinWebhook?.stopAccepting();
        runner?.stop();
        const toStop = startedSources.splice(0, startedSources.length);
        await Promise.allSettled(toStop.map(source => Promise.resolve(source.stop())));
        builtinWebhook = undefined;
        if (startupPromise) {
          let stopTimer: ReturnType<typeof setTimeout> | undefined;
          const timeout = new Promise<void>(resolve => {
            stopTimer = setTimeout(resolve, 1_500);
            stopTimer.unref?.();
          });
          try {
            await Promise.race([startupPromise.catch(() => {}), timeout]);
          } finally {
            if (stopTimer !== undefined) clearTimeout(stopTimer);
          }
          startupPromise = undefined;
        }
        store?.close();
        store = undefined;
        runner = undefined;
      },
    };
  });
}

export default automationsModule();
