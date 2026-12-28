import { ModuleError } from '@wivyn/protocol';
import { modelInput } from './model-input.js';
import { explorationObservation } from './exploration-observation.js';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  UsageDoc,
  LiveDoc,
  type Conversation,
  type UsageState,
  type GenerationHooks,
} from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context, type ModuleContext } from '../../runtime/module.js';
import { abortConversationWhilePaused } from '../../runtime/paused-abort.js';
import { localDay } from '../../runtime/local-day.js';
import { transaction } from '../../runtime/mind-store.js';
import type { MindValue } from '../../runtime/mind.js';
import type { MindLog } from './log.js';
import type { MindJobHandler } from './queue.js';
import { isExplorationResolved } from './exploration-outcome.js';
import { promptConstants } from './prompts.js';
export const EXPLORATION_SCHEMA = `CREATE TABLE budget(day TEXT PRIMARY KEY,tokens INTEGER NOT NULL CHECK(tokens>=0));
CREATE TABLE exploration_runs(job_id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,request_id TEXT,tokens INTEGER NOT NULL,usage_cursor INTEGER NOT NULL,token_limit INTEGER NOT NULL,started_at INTEGER NOT NULL);
CREATE TABLE exploration_responses(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,tokens INTEGER NOT NULL);
CREATE INDEX exploration_responses_conversation ON exploration_responses(conversation_id);`;
const billableTokens = (usage: {
  input?: number;
  output?: number;
  cacheWrite?: number;
  cacheRead?: number;
  totalTokens?: number;
}) => {
  const nonCached = (usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheWrite ?? 0);
  return nonCached > 0 || (usage.cacheRead ?? 0) > 0 ? nonCached : (usage.totalTokens ?? 0);
};
const sumUsage = (state: UsageState | undefined) =>
  state
    ? Object.values(state.models)
        .concat(Object.values(state.tools))
        .reduce((sum, usage) => sum + billableTokens(usage), 0)
    : 0;
export function mindExploration(
  db: DatabaseSync,
  ctx: ModuleContext,
  log: MindLog,
  idle: () => boolean,
  ownerBusy: () => boolean = () => false,
) {
  const observations = explorationObservation(db, ctx, log);
  let activeJob: string | undefined, activeId: string | undefined;
  let active: Conversation | undefined,
    stopReason: 'owner' | 'stop' | undefined,
    abort: Promise<void> | undefined,
    unsubscribe = () => {},
    stopped = false;
  const sleeping = () =>
    Boolean(db.prepare("SELECT 1 FROM sleeps WHERE state IN ('sleeping','rolling_back')").get());
  const canRun = (manual = false) => (manual ? !ownerBusy() : idle()) && !sleeping();
  function stop(reason: typeof stopReason) {
    if (!active || stopReason) return;
    stopReason = reason;
    abort = active.abort(context).then(() => undefined);
    void abort.catch(() => {});
  }
  async function usage(conversationId: string) {
    const conversations = ctx.use('conversations'),
      ids = [conversationId, ...(await conversations.childrenOf(conversationId))];
    let tokens = 0;
    for (const id of ids) {
      const handle = await conversations.resolve(id);
      tokens += sumUsage(await ctx.harness().snapshot(UsageDoc, handle.id, context));
    }
    const terminal = Number(
      db
        .prepare(
          'SELECT coalesce(sum(tokens),0) AS tokens FROM exploration_responses WHERE conversation_id=?',
        )
        .get(conversationId)!.tokens,
    );
    return Math.max(tokens, terminal);
  }
  function charge(jobId: string, total: number) {
    const row = db.prepare('SELECT * FROM exploration_runs WHERE job_id=?').get(jobId)!;
    const delta = Math.max(0, total - Number(row.usage_cursor));
    if (delta)
      transaction(db, () => {
        db.prepare(
          'INSERT INTO budget VALUES (?,?) ON CONFLICT(day) DO UPDATE SET tokens=tokens+excluded.tokens',
        ).run(localDay(ctx.now()).date, delta);
        db.prepare('UPDATE exploration_runs SET tokens=tokens+?,usage_cursor=? WHERE job_id=?').run(
          delta,
          total,
          jobId,
        );
      });
    return Number(row.tokens) + delta;
  }
  async function state(id: string, status: 'open' | 'exploring' | 'answered', conversationId?: string) {
    const before = db.prepare('SELECT * FROM curiosities WHERE id=?').get(id);
    if (!before || before.status === 'dropped' || before.status === 'answered') return;
    const exploration = conversationId ?? (before.exploration as string | null);
    if (before.status === status && before.exploration === exploration) return;
    const result = await log.commit({
      origin: 'explore',
      kind: `curiosity_${status}`,
      summary: `Curiosity ${status}`,
      ops: [
        {
          module: 'pulse',
          op: 'curiosities',
          id: JSON.stringify([id]),
          before: before as MindValue,
          after: { ...before, status, exploration, updated_at: ctx.now() } as MindValue,
        },
      ],
    });
    if (result.rejected.length) throw new Error('curiosity_change_rejected');
  }
  function scan() {
    if (stopped || !canRun()) return;
    for (const row of db
      .prepare(
        `SELECT c.id AS changeset_id,json_extract(c.sleep_data,'$.curiosity') AS curiosity FROM changesets c JOIN sleeps s ON s.id=c.sleep_id JOIN curiosities q ON q.id=json_extract(c.sleep_data,'$.curiosity') WHERE c.sleep_phase=4 AND s.state='completed' AND q.status IN ('open','exploring') AND NOT EXISTS(SELECT 1 FROM changesets r WHERE r.reverts=c.id) ORDER BY c.seq`,
      )
      .all()) {
      const id = `explore:${row.changeset_id}`;
      db.prepare("INSERT OR IGNORE INTO jobs VALUES (?,'explore',NULL,NULL,NULL,?,'pending',0,?,?,?)").run(
        id,
        JSON.stringify({ curiosity: String(row.curiosity) }),
        ctx.now(),
        ctx.now(),
        ctx.now(),
      );
    }
  }
  const handler: MindJobHandler = {
    kind: 'explore',
    async run(job) {
      const checkpoint = db.prepare('SELECT checkpoint FROM jobs WHERE id=?').get(job.id);
      const meta = JSON.parse(String(checkpoint?.checkpoint)) as { curiosity: string; manual?: boolean };
      const curiosityId = String(meta.curiosity),
        manual = Boolean(meta.manual);
      const curiosity = db.prepare('SELECT * FROM curiosities WHERE id=?').get(curiosityId);
      if (!curiosity || !['open', 'exploring'].includes(String(curiosity.status))) return;
      if (!canRun(manual)) return { paused: true };
      let run = db.prepare('SELECT * FROM exploration_runs WHERE job_id=?').get(job.id);
      if (ctx.use('models').readiness() !== 'ready') throw new Error('exploration_model_unavailable');
      job.signal.throwIfAborted();
      const cwd = resolve(ctx.directory, '../../sandbox', curiosityId);
      // Curiosity IDs are code-generated, but a direct database edit must not turn the fixed cwd into a different root.
      if (
        join(resolve(ctx.directory, '../../sandbox'), curiosityId) !== cwd ||
        curiosityId.includes('/') ||
        curiosityId.includes('\\') ||
        curiosityId === '.' ||
        curiosityId === '..'
      )
        throw new Error('invalid_curiosity_id');
      await mkdir(cwd, { recursive: true, mode: 0o700 });
      const registered = await ctx.use('conversations').workspaces();
      const existing = registered.find(
        row => row.conversationId === curiosity!.exploration && row.origin === 'pulse',
      );
      const conversationId = existing?.conversationId ?? (run ? String(run.conversation_id) : randomUUID());
      const handle = await ctx
        .use('conversations')
        .exploration({ conversationId, cwd, title: String(curiosity.question) });
      if (!run) {
        const cursor = await usage(conversationId);
        db.prepare('INSERT INTO exploration_runs VALUES (?,?,NULL,0,?,0,?)').run(
          job.id,
          conversationId,
          cursor,
          ctx.now(),
        );
        run = db.prepare('SELECT * FROM exploration_runs WHERE job_id=?').get(job.id)!;
      }
      charge(job.id, await usage(conversationId));
      if (!canRun(manual)) return { paused: true };
      await state(curiosityId, 'exploring', conversationId);
      stopReason = undefined;
      abort = undefined;
      active = handle;
      activeJob = job.id;
      activeId = conversationId;
      ctx.emit('changed', {});
      const onAbort = () => stop('stop');
      job.signal.addEventListener('abort', onAbort, { once: true });
      let answered = false;
      try {
        // Persist the next admission identity before the native submission, then reuse a still-pending admission after a crash.
        const prior = run.request_id
          ? (await ctx.use('conversations').turns(conversationId)).find(
              turn => turn.requestId === run!.request_id,
            )
          : undefined;
        const requestId = prior?.status === 'pending' ? String(run.request_id) : randomUUID();
        db.prepare('UPDATE exploration_runs SET request_id=? WHERE job_id=?').run(requestId, job.id);
        const message = `${promptConstants.exploration}\n${modelInput({ question: curiosity.question, sandbox: cwd }, ctx.now())}`;
        job.signal.throwIfAborted();
        if (!canRun(manual)) stop('owner');
        if (stopReason) return { paused: true };
        await observations.begin(job.id, conversationId, requestId, cwd);
        job.signal.throwIfAborted();
        if (stopReason) return { paused: true };
        const submission = await ctx
          .use('conversations')
          .appendExploration({ conversationId, requestId, message });
        const outcome = await submission.wait(context);
        await abort;
        if (stopReason === 'owner' || stopReason === 'stop') return { paused: true };
        if (outcome.status !== 'done') throw new Error('exploration_run_failed');
        const result = await ctx.use('conversations').requestResult(conversationId, requestId);
        if (result.status !== 'answered') {
          throw new Error(
            result.truncation ? `exploration_run_truncated_${result.truncation}` : 'exploration_run_failed',
          );
        }
        const evidence = await ctx.use('conversations').completionEvidence(conversationId, requestId);
        if (isExplorationResolved(result, evidence)) {
          answered = true;
        }
      } finally {
        await abort;
        charge(job.id, await usage(conversationId));
        active = undefined;
        activeJob = undefined;
        activeId = undefined;
        job.signal.removeEventListener('abort', onAbort);
        await observations.finish(job.id);
        await state(curiosityId, answered ? 'answered' : 'open', conversationId);
        ctx.emit('changed', {});
      }
    },
  };
  const beforeRequest: GenerationHooks['beforeRequest'] = async (_request, api) => {
    const conversations = ctx.use('conversations'),
      root = await conversations.rootOf(api.conversationId);
    if (
      !root ||
      (await conversations.workspaces()).find(row => row.conversationId === root)?.origin !== 'pulse' ||
      (await conversations.activeTurnOf(api.conversationId))?.origin !== 'pulse'
    )
      return undefined;
    // Recovered durable tasks must rejoin the idle scheduler before making another provider request.
    if (!active || activeId !== root || !activeJob || stopReason)
      throw new Error('exploration_not_scheduled');
    return undefined;
  };
  const afterResponse: GenerationHooks['afterResponse'] = async (message, api) => {
    if (
      !active ||
      !activeJob ||
      !activeId ||
      (await ctx.use('conversations').rootOf(api.conversationId)) !== activeId ||
      (await ctx.use('conversations').activeTurnOf(api.conversationId))?.origin !== 'pulse'
    )
      return;
    const live = await ctx.harness().snapshot(LiveDoc, api.conversationId, context);
    // Persist terminal spend before abort can prevent Pi Durable from placing the response entry.
    db.prepare('INSERT OR IGNORE INTO exploration_responses VALUES (?,?,?)').run(
      JSON.stringify([api.taskId, live?.generation?.attempt ?? 1]),
      activeId,
      billableTokens(message.usage),
    );
    charge(activeJob, await usage(activeId));
  };
  function resume(conversationId: string): { jobId: string; status: 'started' | 'already_exploring' } {
    const curiosity = db
      .prepare('SELECT * FROM curiosities WHERE exploration=? ORDER BY updated_at DESC LIMIT 1')
      .get(conversationId);
    if (!curiosity || !['open', 'exploring'].includes(String(curiosity.status)))
      throw new ModuleError('exploration_not_resumable');
    if (activeId === conversationId && activeJob) return { jobId: activeJob, status: 'already_exploring' };
    if (active || sleeping() || ownerBusy()) throw new ModuleError('exploration_busy');
    const existing = db
      .prepare(
        "SELECT id,state FROM jobs WHERE kind='explore' AND state IN ('pending','running') AND json_extract(checkpoint,'$.curiosity')=? ORDER BY created_at DESC LIMIT 1",
      )
      .get(String(curiosity.id));
    if (existing) {
      if (existing.state === 'running') return { jobId: String(existing.id), status: 'already_exploring' };
      const at = ctx.now();
      db.prepare('UPDATE jobs SET checkpoint=?,not_before=?,updated_at=? WHERE id=?').run(
        JSON.stringify({ curiosity: String(curiosity.id), manual: true }),
        at,
        at,
        String(existing.id),
      );
      ctx.emit('changed', {});
      return { jobId: String(existing.id), status: 'started' };
    }
    if (ctx.use('models').readiness() !== 'ready') throw new ModuleError('exploration_model_unavailable');
    const at = ctx.now(),
      jobId = `explore:manual:${randomUUID()}`;
    db.prepare("INSERT INTO jobs VALUES (?,'explore',NULL,NULL,NULL,?,'pending',0,?,?,?)").run(
      jobId,
      JSON.stringify({ curiosity: String(curiosity.id), manual: true }),
      at,
      at,
      at,
    );
    ctx.emit('changed', {});
    return { jobId, status: 'started' };
  }
  return {
    handler,
    scan,
    beforeRequest,
    afterResponse,
    resume,
    isRunning: () => Boolean(active),
    activeConversationId: () => activeId ?? null,
    async start() {
      unsubscribe = ctx.use('conversations').onWorking((_id, working, activity) => {
        if (working && (activity?.ownerMessage || activity?.origin !== 'pulse')) stop('owner');
      });
      // Pending pulse work belongs to this scheduler, never to generic conversation recovery.
      for (const row of await ctx.use('conversations').workspaces())
        if (row.origin === 'pulse') {
          const handle = await ctx.use('conversations').resolve(row.conversationId);
          if ((await ctx.harness().inspect(context)).scheduling === 'paused') {
            await abortConversationWhilePaused(ctx.harness(), handle.id);
          } else {
            await handle.abort(context);
          }
          for (const run of db
            .prepare('SELECT job_id FROM exploration_runs WHERE conversation_id=?')
            .all(row.conversationId))
            charge(String(run.job_id), await usage(row.conversationId));
        }
      await observations.recover();
      for (const row of db.prepare("SELECT id FROM curiosities WHERE status='exploring'").all())
        await state(String(row.id), 'open');
    },
    async stop() {
      stopped = true;
      unsubscribe();
      stop('stop');
      await abort;
    },
  };
}
