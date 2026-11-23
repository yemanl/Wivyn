import { randomUUID } from 'node:crypto';
import { setImmediate as yieldLoop } from 'node:timers/promises';
import type { DatabaseSync } from 'node:sqlite';
import type { ModuleContext } from '../../runtime/module.js';
import type { MindJobHandler } from './queue.js';
import type { MindLog } from './log.js';
export const CUE_OP_LIMIT = 16;
export const CUE_JOB_INDEX_SCHEMA = 'CREATE INDEX jobs_kind ON jobs(kind);';
export const LATEST_CUE_JOB_SQL =
  "SELECT state,json_extract(checkpoint,'$.model') AS model,json_extract(checkpoint,'$.complete') AS complete FROM jobs WHERE kind='embed' ORDER BY rowid DESC LIMIT 1";
type Progress = {
  model: string | null;
  stage: 'cleanup' | 'embed' | 'weave';
  full: boolean;
  changed: string[];
  cursor: string | null;
  complete: boolean;
};
export function cueJobs(db: DatabaseSync, ctx: ModuleContext, log: MindLog) {
  function scan() {
    if (!ctx.has('models') || !ctx.has('memory')) return;
    const model = ctx.use('models').embeddingModel()?.fingerprint ?? null;
    const memory = ctx.use('memory');
    // Cue data is shared: a later task for any model invalidates an earlier completion.
    const latest = db.prepare(LATEST_CUE_JOB_SQL).get();
    const completed = latest?.state === 'done' && latest.model === model && latest.complete === 1;
    const pending = model
      ? memory.cues().some(cue => cue.embedded?.model !== model || cue.embedded.textHash !== cue.textHash) ||
        (!completed && memory.cues().length > 0)
      : memory.hasCueData();
    if (!pending) return;
    if (
      db
        .prepare(
          "SELECT 1 FROM jobs WHERE kind='embed' AND json_extract(checkpoint,'$.model') IS ? AND state IN ('pending','running')",
        )
        .get(model)
    )
      return;
    const full =
      model === null ||
      !completed ||
      !memory.cues().some(cue => cue.embedded) ||
      memory.cues().some(cue => cue.embedded && cue.embedded.model !== model);
    const checkpoint = JSON.stringify({
      model,
      stage: full ? 'cleanup' : 'embed',
      full,
      changed: [],
      cursor: null,
      complete: false,
    } satisfies Progress);
    db.prepare("INSERT INTO jobs VALUES (?,'embed',NULL,NULL,NULL,?,'pending',0,?,?,?)").run(
      randomUUID(),
      checkpoint,
      ctx.now(),
      ctx.now(),
      ctx.now(),
    );
  }
  const handler: MindJobHandler = {
    kind: 'embed',
    async run(job) {
      if (!ctx.has('models') || !ctx.has('memory')) return;
      const models = ctx.use('models'),
        memory = ctx.use('memory');
      const progress = JSON.parse(
        String(db.prepare('SELECT checkpoint FROM jobs WHERE id=?').get(job.id)!.checkpoint),
      ) as Progress;
      const model = progress.model;
      const current = () => models.embeddingModel()?.fingerprint ?? null;
      const active = () => {
        job.signal.throwIfAborted();
        return current() === model;
      };
      const writeCheckpoint = db.prepare('UPDATE jobs SET checkpoint=?,phase=?,updated_at=? WHERE id=?');
      const checkpoint = () =>
        writeCheckpoint.run(JSON.stringify(progress), progress.cursor, ctx.now(), job.id);
      if (!active()) return;
      // Full tasks visit every source; only incremental tasks need a durable changed-ID list.
      if (progress.full && progress.changed.length) {
        progress.changed = [];
        checkpoint();
      }
      if (progress.stage === 'cleanup') {
        while (active()) {
          const ops = memory.clearCueEdges(CUE_OP_LIMIT);
          const removed = memory.clearCueVectors(model, CUE_OP_LIMIT);
          if (!ops.length && !removed) break;
          if (ops.length)
            await log.commit({
              origin: 'tool',
              kind: 'prune_cues',
              summary: 'Removed obsolete cue derivations',
              ops,
            });
          await yieldLoop();
        }
        if (!active() || model === null) return;
        progress.stage = 'embed';
        checkpoint();
      }
      if (model === null) return;
      if (progress.stage === 'embed') {
        while (active()) {
          const batch = memory
            .cues()
            .filter(cue => cue.embedded?.model !== model || cue.embedded.textHash !== cue.textHash)
            .slice(0, CUE_OP_LIMIT);
          if (!batch.length) break;
          // Persist the affected IDs before committing vectors, so a crash cannot lose incremental weaving work.
          if (!progress.full) {
            progress.changed = [...new Set([...progress.changed, ...batch.map(cue => cue.nodeId)])];
            checkpoint();
          }
          const vectors = await models.embed(
            batch.map(cue => cue.text),
            job.signal,
          );
          if (!active()) return;
          if (!vectors) throw new Error('embedding_unavailable');
          await memory.writeCueVectors(
            {
              model,
              values: batch.map((cue, index) => ({
                nodeId: cue.nodeId,
                textHash: cue.textHash,
                vector: vectors[index]!,
              })),
              now: ctx.now(),
            },
            job.signal,
          );
          await yieldLoop();
        }
        if (!active()) return;
        progress.stage = 'weave';
        checkpoint();
      }
      for await (const batch of memory.weaveBatches({
        model,
        nodeIds: progress.full ? null : progress.changed,
        after: progress.cursor,
        now: ctx.now(),
        signal: job.signal,
      })) {
        if (!active()) return;
        if (batch.ops.length > CUE_OP_LIMIT) throw new Error('cue_operation_limit');
        if (batch.ops.length)
          await log.commit({
            origin: 'tool',
            kind: 'weave_cues',
            summary: 'Wove a bounded cue neighborhood',
            ops: batch.ops,
          });
        progress.cursor = batch.cursor;
        checkpoint();
        await yieldLoop();
      }
      if (!active()) return;
      progress.complete = true;
      checkpoint();
    },
  };
  return { scan, handler };
}
