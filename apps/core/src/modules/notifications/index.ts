import { setTimeout as pause } from 'node:timers/promises';
import { ASK_TOOL, NoticeSchema, PLAN_TOOL } from '@wivyn/protocol';
import { defineModule, type z, type ConversationId, type ModuleTool } from '../../runtime/module.js';

/** An ask answered this soon was answered already (a replay after a restart), so it never waited on the owner. */
const ASK_SETTLE_MS = 300;
/** Plans handed in, kept so the turn they end is not also announced as completed. Bounded: only recent ones matter. */
const PLANNED_LIMIT = 64;

/**
 * Notifications: announces, for the app to decide whether to notify, when one of the owner's conversations finishes a
 * turn, fails one, waits on `ask_owner` or hands in a plan. It reads the root conversation's working state rather
 * than one attached activity stream, so conversations the window is not showing are covered too. Stopped turns and
 * subagents' own steps are never announced.
 */
export default defineModule(ctx => {
  const startedAt = new Map<string, number>();
  const planned = new Set<string>();
  let unsubscribe = () => {};

  const post = (notice: z.input<typeof NoticeSchema>) => ctx.emit('posted', NoticeSchema.parse(notice));

  async function settled(conversationId: string, durationMs: number) {
    const last = await ctx.use('conversations').latestPlacedTurn(conversationId);
    if (!last || planned.has(last.requestId)) return;
    if (last.status !== 'answered' && last.status !== 'failed') return;
    if (
      last.status === 'answered' &&
      (await ctx.use('conversations').wasReviewAborted(conversationId, last.requestId))
    ) {
      return;
    }
    const kind = last.status === 'answered' ? 'completed' : 'failed';
    post({ eventId: `${kind}:${last.requestId}`, conversationId, requestId: last.requestId, kind, durationMs });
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
        if(activity?.origin==='pulse')return;
        if (working) {
          startedAt.set(conversationId, ctx.now());
          return;
        }
        const began = startedAt.get(conversationId);
        startedAt.delete(conversationId);
        void settled(conversationId, began === undefined ? 0 : ctx.now() - began).catch(() => {});
      });
    },
    stop() { unsubscribe(); },
  };
});
