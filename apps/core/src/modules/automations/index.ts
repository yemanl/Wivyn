import { serve } from '@wivyn/protocol';
import { defineModule, section } from '../../runtime/module.js';
import { createAutomationRunner, type RunnerOptions } from './runner.js';
import {
  type Automation,
  type AutomationRun,
  automationsContract,
  type CreateAutomationInput,
  type StandingOrder,
  type UpdateAutomationInput,
  type UpsertStandingOrderInput,
} from './schema.js';
import { type AutomationsStore, openAutomationsStore } from './store.js';
import { automationTools } from './tools.js';

const POLL_INTERVAL_MS = 15_000;

export type AutomationsApi = {
  list(options?: { includeDisabled?: boolean }): Automation[];
  create(input: CreateAutomationInput): Automation;
  update(input: UpdateAutomationInput): Automation;
  remove(id: string): boolean;
  runNow(id: string): Promise<AutomationRun>;
  runs(options?: { automationId?: string; limit?: number }): AutomationRun[];
  onRunCompleted(listener: (run: AutomationRun) => void): () => void;
  standingOrders(options?: { includeDisabled?: boolean }): StandingOrder[];
  upsertStandingOrder(input: UpsertStandingOrderInput): StandingOrder;
  deleteStandingOrder(id: string): boolean;
  drainDue(): Promise<AutomationRun[]>;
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
};

export function automationsModule(options: AutomationsModuleOptions = {}) {
  return defineModule(ctx => {
    let store: AutomationsStore | undefined;
    let runner: ReturnType<typeof createAutomationRunner> | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let unsubscribeWorking = () => {};
    let stopped = false;
    const activeOwnerConversations = new Set<string>();
    const runCompletedListeners = new Set<(run: AutomationRun) => void>();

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

    const api: AutomationsApi = {
      list: opts => requireStore().listAutomations(opts?.includeDisabled ?? true),
      create: input => {
        const created = requireStore().createAutomation(input);
        emitChanged();
        return created;
      },
      update: input => {
        const updated = requireStore().updateAutomation(input);
        emitChanged();
        return updated;
      },
      remove: id => {
        const deleted = requireStore().deleteAutomation(id);
        if (deleted) emitChanged();
        return deleted;
      },
      runNow: id => requireRunner().runNow(id),
      runs: opts => requireStore().listRuns(opts),
      onRunCompleted(listener) {
        runCompletedListeners.add(listener);
        return () => {
          runCompletedListeners.delete(listener);
        };
      },
      standingOrders: opts => requireStore().listStandingOrders(opts?.includeDisabled ?? true),
      upsertStandingOrder: input => {
        const saved = requireStore().upsertStandingOrder(input);
        emitChanged();
        return saved;
      },
      deleteStandingOrder: id => {
        const deleted = requireStore().deleteStandingOrder(id);
        if (deleted) emitChanged();
        return deleted;
      },
      drainDue: () => requireRunner().drainDue(),
    };

    return {
      name: 'automations',
      rootOnly: true,
      description:
        'Resident delegation engine: scheduled watchdogs, background agent automations, code dry-runs, and standing orders.',
      sections: [
        section('automations', () =>
          [
            'Resident automations & standing orders are deferred: call `tool_search({ query: "automation" })` or `tool_search({ query: "standing_order" })` then call them directly.',
            '- One-off ping -> `reminder_set`; ongoing prompt rule -> `standing_order_set`; facts/episodes -> `memory_remember`; scheduled run (`cron`/`interval`/`once`) -> `automation_create` (`automation_list`/`automation_update`/`automation_run_now`, gating: `respectQuietHours`/`idleOnly`/active hours).',
            `- Modes: \`script_only\` (zero-token script under \`${ctx.home}/scripts/\`, secrets stripped; exit 0 + empty stdout = silent, stdout = alert, non-zero = fail), \`agent\`, \`code_dry_run\` (LayerFS staged branch).`,
          ].join('\n'),
        ),
        section('standing_orders', () => (store ? store.renderStandingOrdersSection() : undefined)),
      ],
      tools: automationTools(() => ({
        list: includeDisabled => api.list({ includeDisabled: includeDisabled ?? true }),
        create: input => api.create(input),
        update: input => api.update(input),
        runNow: id => api.runNow(id),
        upsertStandingOrder: input => api.upsertStandingOrder(input),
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
        runs: async ({ automationId, limit }) => ({
          runs: api.runs({
            ...(automationId !== undefined ? { automationId } : {}),
            ...(limit !== undefined ? { limit } : {}),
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
        store = await openAutomationsStore(ctx.directory, ctx.now, ctx.home);
        store.recoverInterruptedRuns();
        if (ctx.has('conversations')) {
          unsubscribeWorking = ctx.use('conversations').onWorking((id, working, activity) => {
            if (activity?.origin === 'pulse') return;
            if (working) activeOwnerConversations.add(id);
            else activeOwnerConversations.delete(id);
          });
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
        const intervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS;
        if (intervalMs > 0) {
          timer = setInterval(() => {
            if (!stopped)
              void requireRunner()
                .drainDue()
                .catch(() => {});
          }, intervalMs);
          timer.unref();
        }
        void requireRunner()
          .drainDue()
          .catch(() => {});
      },
      stop() {
        stopped = true;
        if (timer) {
          clearInterval(timer);
          timer = undefined;
        }
        unsubscribeWorking();
        activeOwnerConversations.clear();
        store?.close();
        store = undefined;
        runner = undefined;
      },
    };
  });
}

export default automationsModule();
