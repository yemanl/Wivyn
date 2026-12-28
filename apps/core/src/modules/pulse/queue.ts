import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ModuleContext } from '../../runtime/module.js';
import { transaction } from '../../runtime/mind-store.js';
import type { SettledRun } from '../conversations/index.js';
export const QUEUE_SCHEMA = `CREATE TABLE jobs (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('introspect','sleep','embed','explore')),
 conversation_id TEXT, through_entry INTEGER, phase TEXT, checkpoint TEXT,
 state TEXT NOT NULL CHECK(state IN ('pending','running','done','failed','skipped')),
 attempts INTEGER NOT NULL DEFAULT 0, not_before INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE watermarks(conversation_id TEXT PRIMARY KEY, introspected_entry INTEGER, introspected_at INTEGER);
CREATE INDEX jobs_due ON jobs(state,not_before);`;
export const RETRY_SCHEMA = `CREATE TABLE jobs_retry (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('introspect','sleep','embed','explore')),
 conversation_id TEXT, through_entry INTEGER, phase TEXT, checkpoint TEXT,
 state TEXT NOT NULL CHECK(state IN ('pending','running','done','skipped')),
 attempts INTEGER NOT NULL DEFAULT 0, not_before INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
INSERT INTO jobs_retry SELECT id,kind,conversation_id,through_entry,phase,checkpoint,
 CASE WHEN state='failed' THEN 'pending' ELSE state END,attempts,not_before,created_at,updated_at FROM jobs;
DROP TABLE jobs;
ALTER TABLE jobs_retry RENAME TO jobs;
CREATE INDEX jobs_due ON jobs(state,not_before);
CREATE INDEX jobs_kind ON jobs(kind);`;
export type MindJob = {
  id: string;
  runs: readonly SettledRun[];
  signal: AbortSignal;
  model?: string | null;
  checkpoint(throughEntry: number): void;
} & (
  | { kind: 'sleep'; conversationId?: never }
  | { kind: 'introspect' | 'embed' | 'explore'; conversationId: string }
);
export type MindJobHandler = { kind: MindJob['kind']; run(job: MindJob): Promise<void | { paused: true }> };
declare module '../../runtime/module.js' {
  interface ContributionPoints {
    'pulse.job': MindJobHandler;
  }
}
const DEBOUNCE = 30000,
  MAX_WAIT = 300000,
  MAX_TURNS = 6,
  MAX_TOKENS = 12000,
  MAX_BACKOFF = 3600000;
export function mindQueue(
  db: DatabaseSync,
  ctx: ModuleContext,
  builtin: readonly MindJobHandler[] = [],
  reconcile?: () => void,
) {
  let stopped = false;
  let running: Promise<number> | undefined;
  let runningTurns: readonly { conversationId: string; requestId: string }[] = [];
  let controller: AbortController | undefined;
  let scans = Promise.resolve();
  const dirty = new Set<string>();
  let initial = true;
  let timer: ReturnType<typeof setInterval> | undefined;
  let unsubscribe = () => {};
  const allowed = (id: string, requestId: string) =>
    !db.prepare('SELECT 1 FROM rewound_turns WHERE conversation_id=? AND request_id=?').get(id, requestId);
  const watermark = (id: string) =>
    Number(
      db.prepare('SELECT introspected_entry FROM watermarks WHERE conversation_id=?').get(id)
        ?.introspected_entry ?? -1,
    );
  async function scan() {
    if (stopped || !ctx.has('conversations')) return;
    const conversations = ctx.use('conversations');
    if (initial) {
      for (const conversation of await conversations.workspaces()) dirty.add(conversation.conversationId);
      initial = false;
    }
    const ids = [...dirty];
    for (const id of ids) {
      dirty.delete(id);
      let runs: readonly SettledRun[];
      try {
        runs = (await conversations.settledRuns(id)).filter(
          run => run.entry > watermark(id) && allowed(id, run.requestId),
        );
      } catch (error) {
        dirty.add(id);
        throw error;
      }
      if (stopped) return;
      transaction(db, () => {
        const pending = db
          .prepare(
            "SELECT * FROM jobs WHERE kind='introspect' AND conversation_id=? AND state IN ('pending','running') ORDER BY through_entry",
          )
          .all(id);
        let last = Math.max(watermark(id), ...pending.map(job => Number(job.through_entry)));
        const fresh = runs.filter(run => run.entry > last);
        for (const run of fresh) {
          const runOriginGroup = run.origin === 'owner' ? 'owner' : 'non_owner';
          const tail = db
            .prepare(
              "SELECT * FROM jobs WHERE kind='introspect' AND conversation_id=? AND state='pending' AND attempts=0 ORDER BY through_entry DESC LIMIT 1",
            )
            .get(id);
          const checkpoint = tail
            ? (JSON.parse(String(tail.checkpoint)) as {
                entries: number[];
                tokens: number;
                originGroup?: 'owner' | 'non_owner';
              })
            : null;
          if (
            tail &&
            checkpoint &&
            checkpoint.originGroup === runOriginGroup &&
            checkpoint.entries.length < MAX_TURNS &&
            checkpoint.tokens + run.tokens <= MAX_TOKENS
          ) {
            checkpoint.entries.push(run.entry);
            checkpoint.tokens += run.tokens;
            db.prepare(
              'UPDATE jobs SET through_entry=?,checkpoint=?,not_before=?,updated_at=? WHERE id=?',
            ).run(
              run.throughEntry,
              JSON.stringify(checkpoint),
              Math.min(Number(tail.created_at) + MAX_WAIT, ctx.now() + DEBOUNCE),
              ctx.now(),
              String(tail.id),
            );
          } else {
            db.prepare("INSERT INTO jobs VALUES (?,'introspect',?,?,NULL,?,'pending',0,?,?,?)").run(
              randomUUID(),
              id,
              run.throughEntry,
              JSON.stringify({ entries: [run.entry], tokens: run.tokens, originGroup: runOriginGroup }),
              ctx.now() + DEBOUNCE,
              ctx.now(),
              ctx.now(),
            );
          }
          last = run.throughEntry;
        }
      });
    }
    reconcile?.();
  }
  function scheduleScan() {
    const task = scans.then(scan);
    scans = task.catch(error => {
      console.error('pulse queue scan failed', error instanceof Error ? error.name : 'Error');
    });
    return task;
  }
  function defer(id: string) {
    db.prepare(
      "UPDATE jobs SET not_before=min(created_at+?,?),updated_at=? WHERE conversation_id=? AND state='pending' AND attempts=0",
    ).run(MAX_WAIT, ctx.now() + DEBOUNCE, ctx.now(), id);
  }
  async function work() {
    await scheduleScan();
    let processed = 0;
    while (!stopped) {
      const handlers = [...ctx.contributions('pulse.job'), ...builtin];
      const due = db
        .prepare(
          "SELECT * FROM jobs WHERE state='pending' AND not_before<=? ORDER BY (kind='introspect') DESC,(kind='sleep') DESC,not_before,created_at,id",
        )
        .all(ctx.now())
        .find(
          job =>
            handlers.some(h => h.kind === job.kind) &&
            !(
              job.kind === 'sleep' &&
              db
                .prepare("SELECT 1 FROM jobs WHERE kind='introspect' AND state IN ('pending','running')")
                .get()
            ) &&
            !db
              .prepare(
                "SELECT 1 FROM jobs WHERE conversation_id=? AND state IN ('pending','running') AND through_entry<? LIMIT 1",
              )
              .get(String(job.conversation_id), Number(job.through_entry)),
        );
      if (!due) break;
      const handler = handlers.find(h => h.kind === due.kind)!;
      const id = String(due.id),
        conversationId = due.conversation_id === null ? '' : String(due.conversation_id);
      const introspect = due.kind === 'introspect';
      const runs = introspect
        ? (await ctx.use('conversations').settledRuns(conversationId)).filter(
            run =>
              run.entry > watermark(conversationId) &&
              run.throughEntry <= Number(due.through_entry) &&
              allowed(conversationId, run.requestId),
          )
        : [];
      if (stopped) break;
      if (introspect && !runs.length) {
        db.prepare("UPDATE jobs SET state='done',updated_at=? WHERE id=?").run(ctx.now(), id);
        processed++;
        continue;
      }
      runningTurns = runs.map(run => ({ conversationId, requestId: run.requestId }));
      controller = new AbortController();
      const signal = controller.signal;
      db.prepare("UPDATE jobs SET state='running',attempts=attempts+1,updated_at=? WHERE id=?").run(
        ctx.now(),
        id,
      );
      const writeMark = (throughEntry: number) => {
        db.prepare(
          'INSERT INTO watermarks VALUES (?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET introspected_entry=excluded.introspected_entry,introspected_at=excluded.introspected_at',
        ).run(conversationId, throughEntry, ctx.now());
        db.prepare('UPDATE jobs SET phase=?,updated_at=? WHERE id=?').run(
          String(throughEntry),
          ctx.now(),
          id,
        );
      };
      const checkpoint = (throughEntry: number) => {
        signal.throwIfAborted();
        if (!runs.some(run => run.throughEntry === throughEntry)) throw new Error('invalid_mind_watermark');
        if (throughEntry < watermark(conversationId)) throw new Error('mind_watermark_regression');
        transaction(db, () => writeMark(throughEntry));
      };
      try {
        const result = await handler.run({
          id,
          kind: due.kind as MindJob['kind'],
          ...(due.kind === 'sleep' ? {} : { conversationId }),
          runs,
          signal,
          checkpoint,
          ...(due.kind === 'embed'
            ? { model: (JSON.parse(String(due.checkpoint)) as { model: string | null }).model }
            : {}),
        } as MindJob);
        signal.throwIfAborted();
        if (result?.paused) {
          db.prepare(
            "UPDATE jobs SET state='pending',attempts=max(0,attempts-1),updated_at=? WHERE id=?",
          ).run(ctx.now(), id);
          break;
        }
        transaction(db, () => {
          recovered(id);
          if (introspect) writeMark(runs.at(-1)!.throughEntry);
          db.prepare("UPDATE jobs SET state='done',updated_at=? WHERE id=?").run(ctx.now(), id);
        });
        processed++;
      } catch (error) {
        if (signal.aborted) {
          db.prepare(
            "UPDATE jobs SET state='pending',attempts=max(0,attempts-1),updated_at=? WHERE id=?",
          ).run(ctx.now(), id);
          break;
        }
        const attempts = Number(due.attempts) + 1;
        const delay = Math.min(MAX_BACKOFF, DEBOUNCE * 2 ** Math.min(attempts - 1, 7));
        transaction(db, () => {
          db.prepare("UPDATE jobs SET state='pending',not_before=?,updated_at=? WHERE id=?").run(
            ctx.now() + delay,
            ctx.now(),
            id,
          );
          if (delay === MAX_BACKOFF)
            db.prepare('INSERT OR IGNORE INTO events VALUES (?,?,?,?)').run(
              `mind-backoff:${id}`,
              'mind_backoff',
              JSON.stringify({ jobId: id, kind: due.kind }),
              ctx.now(),
            );
        });
        console.error('pulse job failed', error instanceof Error ? error.name : 'Error');
        processed++;
      } finally {
        controller = undefined;
        runningTurns = [];
      }
    }
    return processed;
  }
  function recovered(id: string) {
    if (db.prepare('SELECT 1 FROM events WHERE id=?').get(`mind-backoff:${id}`))
      db.prepare('INSERT OR IGNORE INTO events VALUES (?,?,?,?)').run(
        `mind-recovered:${id}`,
        'mind_recovered',
        JSON.stringify({ jobId: id }),
        ctx.now(),
      );
  }
  function drainDue(): Promise<number> {
    if (stopped) return Promise.resolve(0);
    if (!running) {
      running = work().finally(() => {
        running = undefined;
      });
    }
    return running;
  }
  return {
    drainDue,
    invalidate(turns: readonly { conversationId: string; requestId: string }[]) {
      if (
        runningTurns.some(run =>
          turns.some(turn => turn.conversationId === run.conversationId && turn.requestId === run.requestId),
        )
      )
        controller?.abort();
    },
    async start() {
      if (ctx.has('models'))
        ctx.use('models').onChange(async () => {
          if (stopped) return;
          db.prepare("UPDATE jobs SET not_before=?,updated_at=? WHERE state='pending' AND attempts>0").run(
            ctx.now(),
            ctx.now(),
          );
          void drainDue().catch(error =>
            console.error('pulse worker failed', error instanceof Error ? error.name : 'Error'),
          );
        });
      if (!ctx.has('conversations')) return;
      db.prepare("UPDATE jobs SET state='pending',attempts=max(0,attempts-1) WHERE state='running'").run();
      // Recovered runs may settle while the initial scan awaits history.
      unsubscribe = ctx.use('conversations').onWorking((id, working) => {
        if (working) defer(id);
        else {
          dirty.add(id);
          void scheduleScan().catch(() => {});
        }
      });
      await scheduleScan();
      timer = setInterval(() => {
        void drainDue().catch(error =>
          console.error('pulse worker failed', error instanceof Error ? error.name : 'Error'),
        );
      }, 1000);
      timer.unref();
    },
    async stop() {
      stopped = true;
      unsubscribe();
      if (timer) clearInterval(timer);
      controller?.abort();
      await Promise.all([scans, running]);
    },
  };
}
