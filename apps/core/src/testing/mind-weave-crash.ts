import { defineModule } from '../runtime/module.js';
import { openCore } from './core.js';
const root = process.argv[2]!;
let pulse!: import('../modules/pulse/types.js').PulseApi;
const restarted = await openCore(root, {
  now: () => 1000,
  extra: [
    defineModule(ctx => ({
      name: 'fixture-weave-crash',
      start() {
        pulse = ctx.use('pulse');
        const memory = ctx.use('memory'),
          weave = memory.weaveBatches;
        memory.weaveBatches = async function* (input) {
          let committed = 0;
          for await (const batch of weave(input)) {
            yield batch;
            if (++committed === 3) process.kill(process.pid, 'SIGKILL');
          }
        };
      },
    })),
  ],
});
await pulse.drainDue();
await restarted.close();
