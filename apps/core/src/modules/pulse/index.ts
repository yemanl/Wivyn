import { EXPLORATION_OBSERVATION_SCHEMA } from './exploration-observation.js';
import { explorationTools } from './exploration-outcome.js';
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
import { memoryTools, TOOL_INDEX_SCHEMA, TOOL_RECEIPTS_SCHEMA } from './tools.js';
import { CompactionTask, GenerationTask } from '@earendil-works/pi-durable';
import { mindCompaction, SUMMARIES_SCHEMA } from './compaction.js';
import { join, resolve } from 'node:path';
import { mindForgetting, forgetTables } from './forget.js';
import { lazyMindParticipant, rowParticipant } from '../../runtime/mind-rows.js';
import { introspection, WORKSPACE_SCHEMA, workspaceTables } from './introspection.js';
import { defineModule, hook } from '../../runtime/module.js';
import { openMindStore } from '../../runtime/mind-store.js';
import { mindLog, readyMindLog, LOG_SCHEMA } from './log.js';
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
  const api: PulseApi = {
    whenReady: async () => {
      await background;
    },
    replayDesktop(kind, id, allowed) {
      if (kind === 'reminder') return reminders.replay(id, allowed);
      const value = presence.read();
      if (value.composedAt === null || String(value.composedAt) !== id || !value.text) return 'obsolete';
      if (!allowed()) return 'retry';
      ctx.emit('presence', {
        text: ctx.use('proactivity').sanitizeText(value.text),
        composedAt: new Date(value.composedAt).toISOString(),
      });
      return 'delivered';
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
      ...explorationTools(ctx),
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
      'memory.actions': ownerMindActions(ctx, () => log).memory,
      'emotion.actions': ownerMindActions(ctx, () => log).emotion,
      'rewind.after': input => {
        queue.invalidate(input.turns);
        return rewindMind(store, ctx, log, forgetting)(input);
      },
      'pulse.sleep': [
        sleepConsolidation(ctx),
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
        'SELECT 1;',
        SUMMARIES_SCHEMA,
        TOOL_INDEX_SCHEMA,
        "DELETE FROM jobs WHERE kind='embed';",
        'SELECT 1;',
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
        SLEEP_COOLDOWN_SCHEMA,
        REMINDERS_SCHEMA,
        TOOL_RECEIPTS_SCHEMA,
        'DROP TABLE IF EXISTS quiet_hours;',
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
      forgetting = mindForgetting(ctx, log);
      verifyDigests = mindDigests(store, ctx);
      sleep = mindSleep(store, ctx, log, verifyDigests);
      exploration = mindExploration(
        store,
        ctx,
        log,
        () => sleep.idle(),
        () => sleep.ownerBusy(),
      );
      queue = mindQueue(
        store,
        ctx,
        [introspection(store, ctx, log), sleep.handler, exploration.handler],
        () => {
          sleep.scan();
          exploration.scan();
          reminders.scan();
        },
      );
      workspace = workspaceActivity(store, ctx);
      input = mindInput(store, ctx, workspace);
      compaction = mindCompaction(store, ctx);
    },
    ready() {
      const sleepStart = sleep.start();
      background = (async () => {
        await log.open();
        await sleepStart;
        if (stopping) return;
        // Wait for non-resuming pre-resume barriers (e.g. stopped background child cleanup) before any
        // conversation-level startup actions that touch Pi Durable scheduling or task state.
        if (ctx.has('conversations') && !(await ctx.use('conversations').waitForPreResume())) return;
        if (stopping) return;
        await exploration.start();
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
      await background;
      sleep?.stop();
      await exploration?.stop();
      await workspace?.stop();
      await queue?.stop();
      await log?.close();
      store?.close();
    },
  };
});
