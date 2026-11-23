import { defineModule } from '../runtime/module.js';
import { openCore } from './core.js';
import { memoryOp } from '../modules/memory/store.js';
import { nodeRow } from './memory-node.js';
await openCore(process.argv[2]!, {
  env: {},
  now: () => 1000,
  extra: [
    defineModule(ctx => ({
      name: 'fixture-digest-crash',
      async ready() {
        await ctx
          .use('pulse')
          .commit({ origin: 'owner', kind: 'owner_revise', summary: 'Synthetic baseline', ops: [] });
        ctx.contributions('pulse.participant').find(participant => participant.name === 'self')!.apply =
          () => {
            process.kill(process.pid, 'SIGKILL');
          };
        await ctx
          .use('pulse')
          .commit({
            origin: 'owner',
            kind: 'owner_revise',
            summary: 'Synthetic crash tail',
            ops: [memoryOp('nodes', nodeRow('crash-tail'))],
          });
      },
    })),
  ],
});
