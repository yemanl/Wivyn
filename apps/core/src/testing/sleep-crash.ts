import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { openCore } from './core.js';
import { defineModule, type ModuleContext } from '../runtime/module.js';
import { typedFactOps } from './memory-node.js';
const root = process.argv[2]!,
  mode = process.argv[3]!;
let now = 1000,
  ctx!: ModuleContext;
const core = await openCore(root, {
  env: {},
  now: () => now,
  extra: [
    defineModule(c => ({
      name: 'fixture-crash',
      start() {
        ctx = c;
      },
      contributes: {
        'pulse.sleep': [
          {
            phase: 1,
            async plan() {
              return { ops: [] };
            },
          },
          {
            phase: 2,
            async plan() {
              if (mode === 'phase') process.kill(process.pid, 'SIGKILL');
              return { ops: [] };
            },
          },
        ],
      },
    })),
  ],
});
await ctx
  .use('pulse')
  .commit({
    origin: 'owner',
    kind: 'owner_revise',
    summary: 'Synthetic pressure',
    ops: Array.from({ length: 3 }, (_, i) =>
      typedFactOps(`pressure-${i}`, { created_at: now }),
    ).flat(),
  });
now += 1200000;
await ctx.use('pulse').drainDue();
if (mode === 'rollback') {
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  const night = ctx.use('pulse').sleeps()[0]!;
  const kill = () => {
    if (Number(db.prepare('SELECT count(*) AS n FROM changesets WHERE reverts IS NOT NULL').get()!.n) >= 1)
      process.kill(process.pid, 'SIGKILL');
    else setImmediate(kill);
  };
  setImmediate(kill);
  await ctx.use('pulse').revertSleep(String(night.id));
}
await core.close();
throw new Error('did_not_crash');
