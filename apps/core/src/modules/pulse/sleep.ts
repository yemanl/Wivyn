import { ModuleError } from '@wivyn/protocol';
import { pendingReviewCandidates } from './review.js';
import { loadPreviousTypedSleepState } from './consolidation.js';
import { randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import type { DatabaseSync } from 'node:sqlite';
import { localDay } from '../../runtime/local-day.js';
import { transaction } from '../../runtime/mind-store.js';
import type { ModuleContext } from '../../runtime/module.js';
import type { MindValue, Op, Rejection } from '../../runtime/mind.js';
import type { MindJobHandler } from './queue.js';
import type { MindLog } from './log.js';
export const SLEEP_SCHEMA = `ALTER TABLE changesets ADD COLUMN sleep_id TEXT;
ALTER TABLE changesets ADD COLUMN sleep_phase INTEGER;
CREATE UNIQUE INDEX changesets_sleep_phase ON changesets(sleep_id,sleep_phase);
CREATE TABLE sleeps(id TEXT PRIMARY KEY, day TEXT NOT NULL UNIQUE, started_at INTEGER NOT NULL, ended_at INTEGER, phase INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL CHECK(state IN ('sleeping','completed','rolling_back','reverted')));
CREATE TABLE sleep_activity(id INTEGER PRIMARY KEY CHECK(id=1), at INTEGER NOT NULL, day TEXT NOT NULL);`;
export const SLEEP_COOLDOWN_SCHEMA = `CREATE TABLE sleeps_next(id TEXT PRIMARY KEY, day TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER, phase INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL CHECK(state IN ('sleeping','completed','rolling_back','reverted')));
INSERT INTO sleeps_next SELECT id,day,started_at,ended_at,phase,state FROM sleeps;
DROP TABLE sleeps;
ALTER TABLE sleeps_next RENAME TO sleeps;
CREATE INDEX sleeps_day_idx ON sleeps(day,started_at);
CREATE INDEX sleeps_state_started ON sleeps(state,started_at DESC);
CREATE INDEX sleeps_state_ended ON sleeps(state,ended_at DESC);`;
export type SleepPhaseContext = {
  id: string;
  phase: number;
  changesetId: string;
  since: number;
  now: number;
  signal: AbortSignal;
  modelNeeded?: boolean;
};
export type SleepPhase = {
  phase: 1 | 2 | 3 | 4;
  plan(
    context: SleepPhaseContext,
  ): Promise<{ ops: readonly Op[]; data?: MindValue; rejected?: readonly Rejection[] }>;
};
declare module '../../runtime/module.js' {
  interface ContributionPoints {
    'pulse.sleep': readonly SleepPhase[];
  }
}
export const SLEEP_IDLE_MS = 600_000;
export const SLEEP_COOLDOWN_MS = 2 * 3_600_000;
export const SLEEP_STANDING_PRESSURE_CAP = 1;
export function mindSleep(
  db: DatabaseSync,
  ctx: ModuleContext,
  log: MindLog,
  verifyDigests: () => Promise<void> = async () => {},
) {
  const active = new Set<string>();
  let interrupted = false,
    unsubscribe = () => {};
  const lastEnd = () =>
    Number(
      db
        .prepare("SELECT max(ended_at) AS at FROM sleeps WHERE ended_at IS NOT NULL AND state<>'reverted'")
        .get()?.at ?? -1,
    );
  const activity = () => db.prepare('SELECT * FROM sleep_activity WHERE id=1').get()!;
  const idle = () => !active.size && ctx.now() - Number(activity().at) >= SLEEP_IDLE_MS;
  const canRun = (manual: boolean) => (manual ? !active.size : idle());
  function trigger(): { sleepId: string; status: 'started' | 'already_sleeping' } {
    const pending = db
      .prepare(
        "SELECT id FROM sleeps WHERE state IN ('sleeping','rolling_back') ORDER BY started_at DESC LIMIT 1",
      )
      .get();
    if (pending) return { sleepId: String(pending.id), status: 'already_sleeping' };
    if (active.size > 0) throw new ModuleError('sleep_busy');
    const at = ctx.now(),
      day = localDay(at).date,
      id = randomUUID();
    transaction(db, () => {
      db.prepare(
        "UPDATE jobs SET not_before=min(not_before,?),updated_at=? WHERE kind='introspect' AND state='pending' AND attempts=0",
      ).run(at, at);
      db.prepare("INSERT INTO sleeps(id,day,started_at,state) VALUES (?,?,?,'sleeping')").run(id, day, at);
      db.prepare("INSERT INTO jobs VALUES (?,'sleep',NULL,NULL,'0',?,'pending',0,?,?,?)").run(
        id,
        JSON.stringify({ sleepId: id, manual: true }),
        at,
        at,
        at,
      );
    });
    ctx.emit('changed', {});
    return { sleepId: id, status: 'started' };
  }
  function scan() {
    if (!idle()) return;
    const pending = db.prepare("SELECT 1 FROM sleeps WHERE state IN ('sleeping','rolling_back')").get();
    if (pending) return;
    const at = ctx.now(),
      day = localDay(at).date;
    const end = lastEnd();
    const cooled = end < 0 || at - end >= SLEEP_COOLDOWN_MS;
    const hasToday = Boolean(db.prepare("SELECT 1 FROM sleeps WHERE day=? AND state<>'reverted'").get(day));
    const unconsolidated = ctx.has('memory') ? ctx.use('memory').unconsolidated(at, end) : 0;
    const standingPressure = Math.min(
      SLEEP_STANDING_PRESSURE_CAP,
      (ctx.has('emotion') ? ctx.use('emotion').pressure(at) : 0) +
        0.2 *
          Number(
            db.prepare("SELECT count(*) AS n FROM curiosities WHERE status IN ('open','exploring')").get()!.n,
          ),
    );
    const pressure = unconsolidated + standingPressure;
    const previous = end >= 0 ? localDay(end).date : activity().day;
    const dayCrossed = previous !== day && !hasToday;
    if (!dayCrossed && (!cooled || unconsolidated <= 0 || pressure < 3)) return;
    const id = randomUUID();
    transaction(db, () => {
      db.prepare("INSERT INTO sleeps(id,day,started_at,state) VALUES (?,?,?,'sleeping')").run(id, day, at);
      db.prepare("INSERT INTO jobs VALUES (?,'sleep',NULL,NULL,'0',?,'pending',0,?,?,?)").run(
        id,
        JSON.stringify({ sleepId: id }),
        at,
        at,
        at,
      );
    });
  }
  async function rollback(id: string) {
    for (const row of db
      .prepare('SELECT id FROM changesets WHERE sleep_id=? ORDER BY sleep_phase DESC')
      .all(id)) {
      const original = String(row.id);
      if (!db.prepare('SELECT 1 FROM changesets WHERE reverts=?').get(original)) {
        const reverted = db
          .prepare(
            'SELECT o.id AS original,c.id AS compensation FROM changesets o JOIN changesets c ON c.reverts=o.id WHERE o.sleep_id=?',
          )
          .all(id);
        await log.revert(
          original,
          reverted.flatMap(row => [String(row.original), String(row.compensation)]),
          undefined,
          [],
          'revert_night_phase',
        );
      }
      await setImmediate();
    }
    db.prepare("UPDATE sleeps SET state='reverted' WHERE id=?").run(id);
    db.prepare("UPDATE jobs SET state='done',updated_at=? WHERE id=?").run(ctx.now(), id);
    ctx.emit('changed', {});
  }
  const handler: MindJobHandler = {
    kind: 'sleep',
    async run(job) {
      let row = db.prepare('SELECT * FROM sleeps WHERE id=?').get(job.id);
      if (!row) throw new Error('unknown_sleep');
      if (row.state === 'rolling_back') {
        await rollback(job.id);
        return;
      }
      if (row.state !== 'sleeping') return;
      const jobRow = db.prepare('SELECT checkpoint FROM jobs WHERE id=?').get(job.id);
      let manual = false;
      if (jobRow?.checkpoint) {
        try {
          manual = Boolean((JSON.parse(String(jobRow.checkpoint)) as { manual?: boolean }).manual);
        } catch {
          manual = false;
        }
      }
      if (!canRun(manual)) return { paused: true };
      interrupted = false;
      await verifyDigests();
      for (let phase = Number(row.phase) + 1; phase <= 4; phase++) {
        const at = ctx.now(),
          changesetId = randomUUID();
        const phaseHandler = ctx
          .contributions('pulse.sleep')
          .flat()
          .filter(handler => handler.phase === phase)
          .at(-1);
        const since = lastEnd();
        const prevTypedSleep = phase === 1 ? loadPreviousTypedSleepState(() => db) : undefined;
        const modelNeeded =
          (phase === 2 && pendingReviewCandidates(ctx, db).length > 0) ||
          (phase === 1 &&
            ctx.has('memory') &&
            ((prevTypedSleep &&
              (prevTypedSleep.deferredPaths.length > 0 ||
                Object.keys(prevTypedSleep.factCursors).length > 0)) ||
              (() => {
                const cands = ctx.use('memory').selectTypedConsolidationCandidates(since, at, {
                  priorityPaths: prevTypedSleep?.deferredPaths,
                  recentlyProcessedPaths: prevTypedSleep?.recentlyProcessedPaths,
                  recentlyProcessedLegacyIds: prevTypedSleep?.recentlyProcessedLegacyIds,
                  legacyCursor: prevTypedSleep?.legacyCursor,
                  factCursors: prevTypedSleep?.factCursors,
                });
                return cands.records.length > 0 || cands.legacyNodes.length > 0;
              })())) ||
          (phase !== 1 && phase !== 2) ||
          (ctx.has('memory') && ctx.use('memory').replay(since, at).episodes.length > 0) ||
          (ctx.has('self') && ctx.use('self').reviewState().needsRebuild);
        const planned = (await phaseHandler?.plan({
          id: job.id,
          phase,
          changesetId,
          since,
          now: at,
          signal: job.signal,
          modelNeeded,
        })) ?? { ops: [] };
        job.signal.throwIfAborted();
        row = db.prepare('SELECT * FROM sleeps WHERE id=?').get(job.id)!;
        if (row.state !== 'sleeping') return { paused: true };
        // A running phase finishes; foreground activity stops the next phase at this boundary.
        await log.commit({
          origin: 'sleep',
          id: changesetId,
          sleep: { id: job.id, phase, ...('data' in planned ? { data: planned.data } : {}) },
          kind: (['sleep_consolidate', 'sleep_reflect', 'sleep_mood', 'sleep_presence'] as const)[phase - 1]!,
          summary: `Sleep ${job.id} phase ${phase}`,
          ops: planned.ops,
          ...(planned.rejected ? { rejected: planned.rejected } : {}),
        });
        await setImmediate();
        if (phase < 4 && (interrupted || !canRun(manual))) return { paused: true };
      }
    },
  };
  return {
    handler,
    scan,
    idle,
    ownerBusy: () => active.size > 0,
    trigger,
    async revert(id: string) {
      this.requestRevert(id);
      await rollback(id);
      const row = db
        .prepare(
          'SELECT c.id FROM changesets o JOIN changesets c ON c.reverts=o.id WHERE o.sleep_id=? ORDER BY c.seq DESC LIMIT 1',
        )
        .get(id);
      return { changesetId: row ? String(row.id) : null, skipped: this.skipped(id) };
    },
    records: () =>
      db
        .prepare('SELECT * FROM sleeps ORDER BY started_at,id')
        .all()
        .map(row => ({
          ...row,
          changesets: db
            .prepare('SELECT id,sleep_phase FROM changesets WHERE sleep_id=? ORDER BY sleep_phase')
            .all(String(row.id)),
        })),
    requestRevert(id: string) {
      if (!db.prepare('SELECT 1 FROM sleeps WHERE id=?').get(id)) throw new Error('unknown_sleep');
      transaction(db, () => {
        db.prepare("UPDATE sleeps SET state='rolling_back' WHERE id=? AND state<>'reverted'").run(id);
        db.prepare("UPDATE jobs SET state='pending',attempts=0,not_before=?,updated_at=? WHERE id=?").run(
          ctx.now(),
          ctx.now(),
          id,
        );
      });
    },
    skipped: (id: string) =>
      db
        .prepare(
          'SELECT c.rejected FROM changesets o JOIN changesets c ON c.reverts=o.id WHERE o.sleep_id=? ORDER BY o.sleep_phase DESC',
        )
        .all(id)
        .flatMap(row => JSON.parse(String(row.rejected)) as Rejection[]),
    async start() {
      const at = ctx.now(),
        old = db.prepare('SELECT * FROM sleep_activity WHERE id=1').get();
      // Restart begins a fresh idle interval without reading transcripts; retain the prior calendar day for crossing detection.
      db.prepare(
        'INSERT INTO sleep_activity VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET at=excluded.at',
      ).run(at, old?.day ?? localDay(at).date);
      if (ctx.has('conversations')) {
        unsubscribe = ctx.use('conversations').onWorking((id, working, activity) => {
          if (activity?.origin === 'pulse' && !activity.ownerMessage) return;
          interrupted = true;
          if (working) active.add(id);
          else active.delete(id);
          db.prepare('UPDATE sleep_activity SET at=? WHERE id=1').run(ctx.now());
        });
        for (const conversation of await ctx.use('conversations').list())
          if (ctx.use('conversations').isWorking(conversation.conversationId))
            active.add(conversation.conversationId);
      }
      for (const row of db.prepare("SELECT id FROM sleeps WHERE state='rolling_back'").all())
        await rollback(String(row.id));
    },
    stop() {
      unsubscribe();
    },
  };
}
