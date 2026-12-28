import { setTimeout as pause } from 'node:timers/promises';
import { ASK_TOOL, type InputProvenance, type Notice, NoticeSchema, PLAN_TOOL } from '@wivyn/protocol';
import { defineModule, type z, type ConversationId, type ModuleTool } from '../../runtime/module.js';


export type NotificationsApi = {
  post(notice: Notice): void;
};

declare module '../../runtime/module.js' {
  interface ModuleApis {
    notifications: NotificationsApi;
  }
}

/** An ask answered this soon was answered already (a replay after a restart), so it never waited on the owner. */
const ASK_SETTLE_MS = 300;
/** Plans handed in, kept so the turn they end is not also announced as completed. Bounded: only recent ones matter. */
const PLANNED_LIMIT = 64;
/** Settled requests already announced or suppressed so chained turns are never double-posted. */
const ANNOUNCED_LIMIT = 512;

/**
 * Notifications: announces, for the app to decide whether to notify, when one of the owner's conversations finishes a
 * turn, fails one, waits on `ask_owner` or hands in a plan. It reads the root conversation's working state rather
 * than one attached activity stream, so conversations the window is not showing are covered too. Stopped turns and
 * subagents' own steps are never announced.
 */
export default defineModule(ctx => {
  const startedAt = new Map<string, number>();
  const requestStartedAt = new Map<string, number>();
  const pendingRequests = new Map<string, Set<string>>();
  const settleChains = new Map<string, Promise<void>>();
  const planned = new Set<string>();
  const announcedRequests = new Set<string>();
  let unsubscribe = () => {};

  const post = (notice: z.input<typeof NoticeSchema>) => ctx.emit('posted', NoticeSchema.parse(notice));

  const markAnnounced = (requestId: string) => {
    announcedRequests.add(requestId);
    if (announcedRequests.size > ANNOUNCED_LIMIT) {
      announcedRequests.delete(announcedRequests.values().next().value!);
    }
  };

  function trackPendingRequest(conversationId: string, requestId: string) {
    let set = pendingRequests.get(conversationId);
    if (!set) {
      set = new Set<string>();
      pendingRequests.set(conversationId, set);
    }
    set.add(requestId);
    if (!requestStartedAt.has(requestId)) {
      requestStartedAt.set(requestId, ctx.now());
    }
  }

  function enqueueSettle(conversationId: string, fallbackDurationMs: number) {
    const prev = settleChains.get(conversationId) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => settled(conversationId, fallbackDurationMs))
      .catch(() => {});
    settleChains.set(conversationId, next);
    void next.finally(() => {
      if (settleChains.get(conversationId) === next) {
        settleChains.delete(conversationId);
      }
    });
  }

  async function announceEligibleTurn(
    conversationId: string,
    turn: {
      requestId: string;
      status: string;
      provenance?: InputProvenance | undefined;
    },
    durationMs: number,
  ) {
    if (announcedRequests.has(turn.requestId) || planned.has(turn.requestId)) return;
    if (turn.provenance?.kind === 'routine') return;
    if (turn.status !== 'answered' && turn.status !== 'failed') return;
    if (
      turn.status === 'answered' &&
      (await ctx.use('conversations').wasReviewAborted(conversationId, turn.requestId))
    ) {
      markAnnounced(turn.requestId);
      return;
    }
    markAnnounced(turn.requestId);
    if (turn.provenance?.kind === 'backgroundTask') {
      const taskId = turn.provenance.taskId;
      const taskSucceeded = turn.provenance.status === 'finished';
      const taskKind = taskSucceeded ? ('completed' as const) : ('failed' as const);
      if (ctx.has('proactivity')) {
        ctx.use('proactivity').submit({
          dedupKey: `task:${taskId}`,
          sourceKind: 'task',
          sourceId: taskId,
          topic: 'tasks',
          urgency: 'normal',
          title: taskSucceeded ? 'Background task completed' : 'Background task failed',
          body: taskSucceeded
            ? 'A background task finished and reported back.'
            : 'A background task failed.',
          conversationId,
          requestId: turn.requestId,
          noticeEventId: `${taskKind}:${turn.requestId}`,
          noticeKind: taskKind,
          durationMs,
        });
        return;
      }
      post({ eventId: `${taskKind}:${turn.requestId}`, conversationId, requestId: turn.requestId, kind: taskKind, durationMs });
      return;
    }
    const kind = turn.status === 'answered' ? 'completed' : 'failed';
    post({ eventId: `${kind}:${turn.requestId}`, conversationId, requestId: turn.requestId, kind, durationMs });
  }

  async function settled(conversationId: string, fallbackDurationMs: number) {
    const conversations = ctx.use('conversations');
    const tracked = pendingRequests.get(conversationId);
    if (tracked && tracked.size > 0) {
      const turns = await conversations.turns(conversationId);
      const byRequestId = new Map(turns.map(turn => [turn.requestId, turn]));
      const newlySettled: Array<{
        turn: (typeof turns)[number];
        entry: number | undefined;
        durationMs: number;
      }> = [];
      for (const requestId of [...tracked]) {
        const turn = byRequestId.get(requestId);
        if (!turn) {
          tracked.delete(requestId);
          requestStartedAt.delete(requestId);
          continue;
        }
        if (turn.status === 'pending') continue;
        tracked.delete(requestId);
        const began = requestStartedAt.get(requestId);
        requestStartedAt.delete(requestId);
        const durationMs = began === undefined ? fallbackDurationMs : Math.max(0, ctx.now() - began);
        if (turn.provenance?.kind === 'routine') continue;
        const entry =
          typeof conversations.requestEntry === 'function'
            ? await conversations.requestEntry(conversationId, turn.requestId)
            : undefined;
        newlySettled.push({ turn, entry, durationMs });
      }
      if (tracked.size === 0) {
        pendingRequests.delete(conversationId);
      }
      if (newlySettled.length === 0) return;
      // Within a single busy burst (e.g. steer + queued followUp), announce only the latest-placed
      // eligible non-routine turn so earlier steers are not announced as the final outcome.
      const placed = newlySettled
        .filter((item): item is typeof item & { entry: number } => item.entry !== undefined)
        .sort((a, b) => a.entry - b.entry);
      const picked = placed.at(-1) ?? newlySettled.at(-1)!;
      for (const item of newlySettled) {
        if (item.turn.requestId !== picked.turn.requestId) {
          markAnnounced(item.turn.requestId);
        }
      }
      await announceEligibleTurn(conversationId, picked.turn, picked.durationMs);
      return;
    }

    const last = await conversations.latestPlacedTurn(conversationId);
    if (!last || last.status === 'pending') return;
    await announceEligibleTurn(conversationId, last, fallbackDurationMs);
  }

  type TurnSignalContext = {
    conversationId: string;
    requestId: string;
    provenance: 'owner' | 'routine' | 'backgroundTask' | 'internalFeedback' | 'unknown';
    routine?: { automationId: string; runId: string; name: string } | undefined;
    report?: { taskId: string; status: 'finished' | 'failed' } | undefined;
  };

  /** The root conversation, pending turn, and M3 provenance for a call in `native` (excluding children & pulse). */
  async function turnOf(native: ConversationId, taskId?: number): Promise<TurnSignalContext | undefined> {
    const convApi = ctx.use('conversations');
    const active = await convApi.activeTurnOf(native, taskId !== undefined ? { taskId } : undefined);
    if (!active?.rootRequestId || active.childConversationId) return undefined;
    if (
      (await convApi.workspaces()).some(
        row => row.conversationId === active.rootConversationId && row.origin === 'pulse',
      )
    ) {
      return undefined;
    }
    const prov =
      typeof convApi.provenanceOf === 'function'
        ? await convApi.provenanceOf(native, taskId)
        : undefined;
    if (prov?.provenance === 'delegation' || prov?.provenance === 'pulse') return undefined;
    const provenance: TurnSignalContext['provenance'] =
      prov?.provenance === 'owner'
        ? 'owner'
        : prov?.provenance === 'routine'
          ? 'routine'
          : prov?.provenance === 'backgroundTask'
            ? 'backgroundTask'
            : prov?.provenance === 'internalFeedback'
              ? 'internalFeedback'
              : 'unknown';
    return {
      conversationId: active.rootConversationId,
      requestId: active.rootRequestId,
      provenance,
      ...(prov?.routine ? { routine: prov.routine } : {}),
      ...(prov?.report ? { report: prov.report } : {}),
    };
  }

  function dispatchTurnSignal(
    turn: TurnSignalContext,
    kind: 'waiting_ask' | 'plan_ready',
    eventId: string,
  ): void {
    if (turn.provenance === 'owner') {
      post({ eventId, conversationId: turn.conversationId, requestId: turn.requestId, kind });
      return;
    }
    if (!ctx.has('proactivity')) return;
    if (turn.provenance === 'routine') {
      const automationId = turn.routine?.automationId ?? null;
      const automation =
        automationId && ctx.has('automations')
          ? ctx.use('automations').get(automationId)
          : undefined;
      ctx.use('proactivity').submit({
        dedupKey: eventId,
        sourceKind: 'routine',
        sourceId: turn.routine?.runId ?? turn.requestId,
        automationId,
        topic: automation ? automation.topic : 'routines',
        urgency: automation?.urgency ?? 'normal',
        delivery: automation?.delivery ?? 'immediate',
        channelOverride: automation?.deliveryChannel ?? 'default',
        deliveryTarget: automation?.deliveryTarget ?? null,
        title: automation?.name ?? turn.routine?.name ?? 'Routine needs input',
        body: kind === 'waiting_ask' ? 'A routine is waiting for your answer.' : 'A routine submitted a plan.',
        conversationId: turn.conversationId,
        requestId: turn.requestId,
        noticeEventId: eventId,
        noticeKind: kind,
      });
      return;
    }
    if (turn.provenance === 'backgroundTask') {
      ctx.use('proactivity').submit({
        dedupKey: eventId,
        sourceKind: 'task',
        sourceId: turn.report?.taskId ?? turn.requestId,
        topic: 'tasks',
        urgency: 'normal',
        title: kind === 'waiting_ask' ? 'Background task needs input' : 'Background task plan ready',
        body: kind === 'waiting_ask' ? 'A background task report is waiting for your answer.' : 'A background task report submitted a plan.',
        conversationId: turn.conversationId,
        requestId: turn.requestId,
        noticeEventId: eventId,
        noticeKind: kind,
      });
      return;
    }
    ctx.use('proactivity').submit({
      dedupKey: eventId,
      sourceKind: 'system',
      sourceId: turn.requestId,
      topic: null,
      urgency: 'normal',
      title: kind === 'waiting_ask' ? 'Waiting for input' : 'Plan ready',
      body: kind === 'waiting_ask' ? 'An automated turn is waiting for your answer.' : 'An automated turn submitted a plan.',
      conversationId: turn.conversationId,
      requestId: turn.requestId,
      noticeEventId: eventId,
      noticeKind: kind,
    });
  }

  const announced = (tool: ModuleTool): ModuleTool => ({
    ...tool,
    async execute(args, call, callCtx) {
      if (tool.name === ASK_TOOL) {
        const running = tool.execute(args, call, callCtx);
        const quick = await Promise.race([running.then(() => true, () => true), pause(ASK_SETTLE_MS, false)]);
        if (!quick) {
          const turn = await turnOf(call.conversationId, call.taskId);
          if (turn) dispatchTurnSignal(turn, 'waiting_ask', `waiting_ask:${call.callId}`);
        }
        return running;
      }
      const turn = await turnOf(call.conversationId, call.taskId);
      const result = await tool.execute(args, call, callCtx);
      if (turn && !result.isError && result.control?.terminate) {
        planned.add(turn.requestId);
        if (planned.size > PLANNED_LIMIT) planned.delete(planned.values().next().value!);
        dispatchTurnSignal(turn, 'plan_ready', `plan_ready:${turn.requestId}`);
      }
      return result;
    },
  });

  const api: NotificationsApi = {
    post: notice => post(notice),
  };

  return {
    name: 'notifications',
    api,
    description: 'Announces finished, failed and waiting turns of the owner\'s conversations for system notifications.',
    wraps: [{ all: true, wrap: (tool: ModuleTool) => tool.name === ASK_TOOL || tool.name === PLAN_TOOL ? announced(tool) : tool }],
    start() {
      unsubscribe = ctx.use('conversations').onWorking((conversationId, working, activity) => {
        if (activity?.origin === 'pulse') return;
        if (working) {
          if (!startedAt.has(conversationId)) {
            startedAt.set(conversationId, ctx.now());
          }
          if (activity?.requestId && !activity.routine) {
            trackPendingRequest(conversationId, activity.requestId);
          } else if (!activity?.requestId) {
            void ctx
              .use('conversations')
              .turns(conversationId)
              .then(turns => {
                for (const turn of turns) {
                  if (turn.status === 'pending' && turn.provenance?.kind !== 'routine') {
                    trackPendingRequest(conversationId, turn.requestId);
                  }
                }
              })
              .catch(() => {});
          }
          return;
        }
        const began = startedAt.get(conversationId);
        startedAt.delete(conversationId);
        enqueueSettle(conversationId, began === undefined ? 0 : Math.max(0, ctx.now() - began));
      });
    },
    stop() {
      unsubscribe();
      startedAt.clear();
      requestStartedAt.clear();
      pendingRequests.clear();
      settleChains.clear();
    },
  };
});
