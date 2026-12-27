import { EXPLORATION_OBSERVATION_SCHEMA } from './exploration-observation.js';
import { mindExploration, EXPLORATION_SCHEMA } from './exploration.js';
import { readMindSeed, PULSE_RUNTIME_TABLES } from '../../runtime/mind-seed.js';
import { pulse as contract, serve } from '@wivyn/protocol';
import { pulseViews, PULSE_VIEW_SCHEMA, pulseViewTables } from './views.js';
import { ownerMindActions } from './owner.js';
import { mindDigests } from './digests.js';
import { wakingPresence, PRESENCE_SCHEMA, presenceTables } from './presence.js';
import { workspaceActivity, WORKSPACE_ACTIVITY_SCHEMA } from './workspace.js';
import { rewindMind, REWIND_SCHEMA, rewindTables } from './rewind.js';
import { sleepReview, REVIEW_QUEUE_SCHEMA, reviewTables } from './review.js';
import { sleepEmotion } from './emotion.js';
import { sleepConsolidation, CONSOLIDATION_SCHEMA } from './consolidation.js';
import { mindSleep, SLEEP_SCHEMA, SLEEP_COOLDOWN_SCHEMA } from './sleep.js';
import { cueJobs, CUE_JOB_INDEX_SCHEMA } from './embeddings.js';
import { memoryTools, TOOL_INDEX_SCHEMA, TOOL_RECEIPTS_SCHEMA } from './tools.js';
import { CompactionTask, GenerationTask } from '@earendil-works/pi-durable';
import { mindCompaction, SUMMARIES_SCHEMA } from './compaction.js';
import { join, resolve } from 'node:path';
import { mindForgetting, FORGET_SCHEMA, forgetTables } from './forget.js';
import { lazyMindParticipant, rowParticipant } from '../../runtime/mind-rows.js';
import { introspection, batchInjections, WORKSPACE_SCHEMA, workspaceTables } from './introspection.js';
import { defineModule, hook } from '../../runtime/module.js';
import { openMindStore } from '../../runtime/mind-store.js';
import { mindLog, readyMindLog, LOG_SCHEMA, KIND_SCHEMA } from './log.js';
import { mindQueue, QUEUE_SCHEMA, RETRY_SCHEMA } from './queue.js';
import {
  mindInput,
  INJECTIONS_SCHEMA,
  WINDOW_VERSIONS_SCHEMA,
  WINDOW_VERSIONS_NULLABLE_SCHEMA,
} from './input.js';
import { mindReminders, reminderTools, REMINDERS_SCHEMA } from './reminders.js';
import type { InputContribution } from '../conversations/input.js';
import type { PulseApi } from './types.js';
import type { StandingOrder } from '../automations/schema.js';

export default defineModule(ctx => {
  let store: Awaited<ReturnType<typeof openMindStore>>;
  let log: ReturnType<typeof readyMindLog>;
  let initialize: () => Promise<void>;
  let startup: Promise<void> | undefined;
  let background: Promise<void> | undefined;
  let stopping = false;
  let verifyDigests: ReturnType<typeof mindDigests>;
  let sleep: ReturnType<typeof mindSleep>;
  let exploration: ReturnType<typeof mindExploration>;
  let queue: ReturnType<typeof mindQueue>;
  let presence: ReturnType<typeof wakingPresence>;
  let reminders: ReturnType<typeof mindReminders>;
  let input: InputContribution;
  let workspace: ReturnType<typeof workspaceActivity>;
  let compaction: ReturnType<typeof mindCompaction>;
  let forgetting: ReturnType<typeof mindForgetting>;
  let participant: Awaited<ReturnType<typeof rowParticipant>>['participant'];
  let unsubscribeStandingOrders: (() => void) | undefined;
  let standingOrderSync = Promise.resolve();
  let needsOrderReconcile = false;
  let orderRetryTimer: ReturnType<typeof setTimeout> | undefined;

  const scheduleOrderReconcileRetry = () => {
    needsOrderReconcile = true;
    if (stopping || orderRetryTimer) return;
    orderRetryTimer = setTimeout(() => {
      orderRetryTimer = undefined;
      if (stopping || !needsOrderReconcile) return;
      void reconcilePendingOrders();
    }, 5_000);
    orderRetryTimer.unref?.();
  };

  const reconcilePendingOrders = async () => {
    if (stopping || !needsOrderReconcile || !ctx.has('memory')) return;
    standingOrderSync = standingOrderSync
      .then(async () => {
        if (stopping || !needsOrderReconcile || !ctx.has('memory')) return;
        await log.open();
        if (stopping) return;
        let orders: readonly StandingOrder[] | null = null;
        if (ctx.has('automations')) {
          try {
            orders = ctx.use('automations').standingOrders({ includeDisabled: true, limit: null });
          } catch {
            orders = null;
          }
        }
        if (orders === null) {
          scheduleOrderReconcileRetry();
          return;
        }
        const ops = ctx.use('memory').planLegacyMigration(orders, ctx.now());
        if (!ops.length) {
          needsOrderReconcile = false;
          return;
        }
        const res = await log.commit({
          origin: 'owner',
          kind: 'owner_revise',
          summary: 'Reconciled standing orders to typed memory',
          ops,
        });
        if (res.rejected.length) {
          console.error('standing order reconcile retry rejected', res.rejected.map(r => r.reason).join(','));
          scheduleOrderReconcileRetry();
        } else {
          needsOrderReconcile = false;
        }
      })
      .catch(error => {
        console.error('standing order reconcile retry failed', error instanceof Error ? error.name : 'Error');
        scheduleOrderReconcileRetry();
      });
    await standingOrderSync;
  };
  const api: PulseApi = {
    whenReady: async () => {
      await background;
      await standingOrderSync;
    },
    presence: () => presence.read(),
    markPresenceShown: at => presence.markShown(at),
    sleeps: () => sleep.records(),
    async revertSleep(id) {
      return sleep.revert(id);
    },
    forget: target => forgetting.forget(target),
    async commit(draft) {
      return log.commit(draft);
    },
    async revert(id) {
      return log.revert(id);
    },
    drainDue: async () => {
      await background;
      if (needsOrderReconcile) await reconcilePendingOrders();
      return queue.drainDue();
    },
  };
  return {
    name: 'pulse',
    rootOnly: true,
    api,
    methods: serve(
      contract,
      pulseViews(
        () => store,
        ctx,
        () => log,
        () => sleep,
        () => presence,
        () => exploration,
        () => queue.drainDue(),
        () => reminders,
      ),
    ),
    tools: [
      ...memoryTools(
        () => store,
        ctx,
        () => log,
      ),
      ...reminderTools(() => reminders, ctx),
    ],
    hooks: [
      hook(GenerationTask, {
        beforeRequest: (...args) => exploration.beforeRequest(...args),
        afterResponse: (...args) => exploration.afterResponse(...args),
      }),
      hook(CompactionTask, { beforeCompact: (...args) => compaction.beforeCompact(...args) }),
    ],
    contributes: {
      'conversations.recovery': async () => {
        await background;
      },
      'memory.actions': ownerMindActions(
        ctx,
        () => log,
        () => forgetting,
      ).memory,
      'emotion.actions': ownerMindActions(
        ctx,
        () => log,
        () => forgetting,
      ).emotion,
      'rewind.after': input => {
        queue.invalidate(input.turns);
        return rewindMind(store, ctx, log, forgetting)(input);
      },
      'pulse.sleep': [
        sleepConsolidation(ctx, () => store),
        sleepReview(ctx, () => store),
        { phase: 3, plan: context => sleepEmotion(store, ctx).plan(context) },
        { phase: 4, plan: context => presence.phase.plan(context) },
      ],
      'conversations.input': value => input(value),
      'pulse.participant': lazyMindParticipant('pulse', () => participant),
    },
    async start() {
      const seed = await readMindSeed(resolve(ctx.directory, '../..'));
      store = await openMindStore(join(ctx.directory, 'pulse.sqlite'), [
        LOG_SCHEMA,
        QUEUE_SCHEMA,
        INJECTIONS_SCHEMA,
        WORKSPACE_SCHEMA,
        FORGET_SCHEMA,
        SUMMARIES_SCHEMA,
        TOOL_INDEX_SCHEMA,
        "DELETE FROM jobs WHERE kind='embed';",
        CUE_JOB_INDEX_SCHEMA,
        SLEEP_SCHEMA,
        CONSOLIDATION_SCHEMA,
        REWIND_SCHEMA,
        RETRY_SCHEMA,
        REVIEW_QUEUE_SCHEMA,
        WORKSPACE_ACTIVITY_SCHEMA,
        PRESENCE_SCHEMA,
        PULSE_VIEW_SCHEMA,
        EXPLORATION_SCHEMA,
        EXPLORATION_OBSERVATION_SCHEMA,
        'CREATE INDEX injections_latest ON injections(conversation_id,created_at);',
        WINDOW_VERSIONS_SCHEMA,
        WINDOW_VERSIONS_NULLABLE_SCHEMA,
        KIND_SCHEMA,
        SLEEP_COOLDOWN_SCHEMA,
        REMINDERS_SCHEMA,
        TOOL_RECEIPTS_SCHEMA,
      ]);
      participant = (
        await rowParticipant(
          store,
          'pulse',
          {
            ...workspaceTables,
            ...forgetTables,
            ...rewindTables,
            ...reviewTables,
            ...presenceTables,
            ...pulseViewTables,
          },
          ctx.now,
          ops => {
            const visible = (value: unknown) => {
              const row = value as { text?: string | null; shown_at?: number | null } | null;
              return row && row.shown_at == null ? (row.text ?? null) : null;
            };
            if (ops.some(op => op.op === 'presence' && visible(op.before) !== visible(op.after)))
              presence.notify();
          },
          true,
        )
      ).participant;
      const apply = participant.apply;
      if (seed && !seed.blank)
        participant.apply = record =>
          apply(
            record.seq <= seed.logSeq
              ? {
                  ...record,
                  ops: record.ops.filter(
                    op =>
                      op.module !== 'pulse' || !(PULSE_RUNTIME_TABLES as readonly string[]).includes(op.op),
                  ),
                }
              : record,
          );
      const journal = mindLog(
        store,
        () => ctx.contributions('pulse.participant'),
        ctx.now,
        draft =>
          draft.turn ? batchInjections(store, draft.turn.conversationId, [draft.turn.requestId]) : new Set(),
        () => ctx.emit('changed', {}),
      );
      initialize = () =>
        (startup ??= (async () => {
          await verifyDigests(true);
          journal.replay();
          void journal.startVerification();
        })());
      log = readyMindLog(journal, initialize);
      presence = wakingPresence(
        () => store,
        ctx,
        () => log,
      );
      reminders = mindReminders(() => store, ctx);
      forgetting = mindForgetting(store, ctx, log);
      verifyDigests = mindDigests(store, ctx);
      sleep = mindSleep(store, ctx, log, verifyDigests);
      exploration = mindExploration(
        store,
        ctx,
        log,
        () => sleep.idle(),
        () => sleep.ownerBusy(),
      );
      const cues = cueJobs(store, ctx, log);
      queue = mindQueue(
        store,
        ctx,
        [introspection(store, ctx, log), cues.handler, sleep.handler, exploration.handler],
        () => {
          cues.scan();
          sleep.scan();
          exploration.scan();
          reminders.scan();
          if (needsOrderReconcile) void reconcilePendingOrders();
        },
      );
      workspace = workspaceActivity(store, ctx);
      input = mindInput(store, ctx, workspace);
      compaction = mindCompaction(store, ctx);
    },
    ready() {
      const sleepStart = sleep.start();
      if (ctx.has('memory') && ctx.has('automations')) {
        unsubscribeStandingOrders = ctx.use('automations').onStandingOrderChanged(event => {
          if (stopping) return;
          standingOrderSync = standingOrderSync
            .then(async () => {
              if (stopping) return;
              await log.open();
              if (stopping) return;
              const ops = ctx.use('memory').planStandingOrderSync(event, ctx.now());
              if (ops.length) {
                const res = await log.commit({
                  origin: 'owner',
                  kind: 'owner_revise',
                  summary: 'Synced standing order to typed memory',
                  ops,
                });
                if (res.rejected.length) {
                  console.error(
                    'standing order sync rejected',
                    res.rejected.map(r => r.reason).join(','),
                  );
                  scheduleOrderReconcileRetry();
                } else if (needsOrderReconcile) {
                  void reconcilePendingOrders();
                }
              }
            })
            .catch(error => {
              console.error('standing order sync failed', error instanceof Error ? error.name : 'Error');
              scheduleOrderReconcileRetry();
            });
        });
      }
      background = (async () => {
        await log.open();
        await sleepStart;
        if (stopping) return;
        if (ctx.has('memory')) {
          let orders: readonly StandingOrder[] | null = null;
          if (ctx.has('automations')) {
            try {
              orders = ctx.use('automations').standingOrders({ includeDisabled: true, limit: null });
            } catch {
              orders = null;
              scheduleOrderReconcileRetry();
            }
          }
          const migrationOps = ctx.use('memory').planLegacyMigration(orders, ctx.now());
          if (migrationOps.length) {
            const res = await log.commit({
              origin: 'owner',
              kind: 'owner_revise',
              summary: 'Migrated legacy memory to typed records',
              ops: migrationOps,
            });
            if (res.rejected.length) {
              console.error(
                'legacy memory migration rejected',
                res.rejected.map(r => r.reason).join(','),
              );
              scheduleOrderReconcileRetry();
            }
          }
        }
        if (stopping) return;
        // Wait for non-resuming pre-resume barriers (e.g. stopped background child cleanup) before any
        // conversation-level startup actions that touch Pi Durable scheduling or task state.
        if (ctx.has('conversations') && !(await ctx.use('conversations').waitForPreResume())) return;
        if (stopping) return;
        await exploration.start();
        if (stopping) return;
        await forgetting.recover({ wait: true });
        if (stopping) return;
        await workspace.start();
        await queue.start();
      })();
      void background.catch(error =>
        console.error('pulse startup failed', error instanceof Error ? error.name : 'Error'),
      );
    },
    async stop() {
      stopping = true;
      if (orderRetryTimer) {
        clearTimeout(orderRetryTimer);
        orderRetryTimer = undefined;
      }
      unsubscribeStandingOrders?.();
      unsubscribeStandingOrders = undefined;
      await background;
      await standingOrderSync;
      sleep?.stop();
      await exploration?.stop();
      await workspace?.stop();
      await queue?.stop();
      await log?.close();
      store?.close();
    },
  };
});
