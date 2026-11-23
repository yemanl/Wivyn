import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { openCore } from './core.js';
import { defineModule, type ModuleContext } from '../runtime/module.js';
import { memoryOp } from '../modules/memory/store.js';
import { nodeRow } from './memory-node.js';
let ctx!: ModuleContext,
  now = 1000,
  sequence = 0;
const root = process.argv[2]!;
const core = await openCore(root, {
  env: {},
  now: () => now,
  extra: [
    defineModule(c => ({
      name: 'fixture-seed-writer',
      start() {
        ctx = c;
      },
    })),
  ],
});
await ctx.use('pulse').whenReady();
const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
async function write() {
  const id = `synthetic-${++sequence}`;
  now++;
  await ctx
    .use('pulse')
    .commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Synthetic export concurrency',
      ops: [
        memoryOp('nodes', nodeRow(id, { created_at: now })),
        {
          module: 'pulse',
          op: 'workspace',
          id: JSON.stringify([id]),
          before: null,
          after: { conversation_id: id, scene: 'Synthetic runtime scene', updated_at: now },
        },
      ],
    });
}
await write();
db.exec(`INSERT INTO jobs VALUES ('source-job','explore','source',0,NULL,NULL,'done',0,1000,1000,1000);
INSERT INTO watermarks VALUES ('source',12,1000);
INSERT INTO injections (conversation_id,request_id,node_ids,tokens,mood,created_at,epoch,mood_written,content) VALUES ('source','request','[]',0,'{}',1000,0,0,'');
INSERT INTO workspace_activity VALUES ('source','Synthetic source',NULL,1000,1000);
INSERT INTO context_edits VALUES ('source','source','request',NULL,'[]','applied',1000);
INSERT INTO summaries VALUES ('source','Synthetic cached summary',0,1000);
INSERT INTO exploration_settings VALUES (1,1,1,1000);
INSERT INTO budget VALUES ('2000-01-01',123);
INSERT INTO exploration_runs VALUES ('source','source',NULL,123,123,80000,1000);
INSERT INTO sleeps VALUES ('source','2000-01-01',1000,1000,4,'completed');`);
db.prepare("INSERT INTO exploration_observations VALUES ('source','source','request',?,'{}',1000)").run(
  join(root, 'sandbox/unused'),
);
let running = false,
  timer: ReturnType<typeof setInterval> | undefined;
process.on('message', async (message: { type: string; id: number }) => {
  try {
    if (message.type === 'start')
      timer = setInterval(() => {
        if (!running) {
          running = true;
          void write().finally(() => {
            running = false;
          });
        }
      }, 2);
    else if (message.type === 'tick') await write();
    else if (message.type === 'crash') {
      ctx.contributions('pulse.participant').find(p => p.name === 'self')!.apply = () => {
        process.kill(process.pid, 'SIGKILL');
      };
      await write();
    } else if (message.type === 'stop') {
      if (timer) clearInterval(timer);
      while (running) await new Promise<void>(resolve => setImmediate(resolve));
      await core.close();
      db.close();
      process.send?.({ id: message.id });
      process.disconnect();
      return;
    }
    process.send?.({ id: message.id, sequence });
  } catch (error) {
    process.send?.({ id: message.id, error: error instanceof Error ? error.message : 'Error' });
  }
});
process.send?.({ ready: true });
