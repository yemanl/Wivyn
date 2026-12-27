import { setTimeout as pause } from 'node:timers/promises';
import { ASK_TOOL, NoticeSchema, PLAN_TOOL } from '@wivyn/protocol';
import { defineModule, type z, type ConversationId, type ModuleTool } from '../../runtime/module.js';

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
  let unsubscribeAutomations = () => {};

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
      provenance?: { kind: string } | undefined;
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

  /** The root conversation and its pending turn for a call in `native`, which may be a subagent's. */
  async function turnOf(native: ConversationId) {
    const turn = await ctx.use('conversations').activeTurnOf(native);
    if (!turn?.rootRequestId || turn.childConversationId) return undefined;
    if((await ctx.use('conversations').workspaces()).some(row=>row.conversationId===turn.rootConversationId&&row.origin==='pulse'))return undefined;
    return { conversationId: turn.rootConversationId, requestId: turn.rootRequestId };
  }

  const announced = (tool: ModuleTool): ModuleTool => ({
    ...tool,
    async execute(args, call, callCtx) {
      if (tool.name === ASK_TOOL) {
        const running = tool.execute(args, call, callCtx);
        const quick = await Promise.race([running.then(() => true, () => true), pause(ASK_SETTLE_MS, false)]);
        if (!quick) {
          const turn = await turnOf(call.conversationId);
          if (turn) post({ eventId: `waiting_ask:${call.callId}`, ...turn, kind: 'waiting_ask' });
        }
        return running;
      }
      const turn = await turnOf(call.conversationId);
      const result = await tool.execute(args, call, callCtx);
      if (turn && !result.isError && result.control?.terminate) {
        planned.add(turn.requestId);
        if (planned.size > PLANNED_LIMIT) planned.delete(planned.values().next().value!);
        post({ eventId: `plan_ready:${turn.requestId}`, ...turn, kind: 'plan_ready' });
      }
      return result;
    },
  });

  return {
    name: 'notifications',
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
    ready() {
      if (ctx.has('automations')) {
        unsubscribeAutomations = ctx.use('automations').onRunCompleted(run => {
          if (run.conversationId && pendingRequests.get(run.conversationId)?.size) {
            enqueueSettle(run.conversationId, 0);
          }
          if (run.status !== 'succeeded' && run.status !== 'failed') return;
          if (!run.conversationId || !run.requestId) return;
          if (announcedRequests.has(run.requestId)) return;
          markAnnounced(run.requestId);
          const kind = run.status === 'succeeded' ? 'completed' : 'failed';
          const startedMs = Date.parse(run.startedAt);
          const finishedMs = run.finishedAt ? Date.parse(run.finishedAt) : ctx.now();
          const durationMs =
            Number.isFinite(startedMs) && Number.isFinite(finishedMs)
              ? Math.max(0, Math.round(finishedMs - startedMs))
              : 0;
          post({
            eventId: `${kind}:${run.requestId}`,
            conversationId: run.conversationId,
            requestId: run.requestId,
            kind,
            durationMs,
          });
        });
      }
    },
    stop() {
      unsubscribe();
      unsubscribeAutomations();
      unsubscribeAutomations = () => {};
      startedAt.clear();
      requestStartedAt.clear();
      pendingRequests.clear();
      settleChains.clear();
    },
  };
});
