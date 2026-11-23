import { randomUUID } from 'node:crypto';
import { defineModule } from '../runtime/module.js';
import { openCore, settled } from './core.js';
import type { PulseApi } from '../modules/pulse/types.js';
let now = 1000;
let pulse!: PulseApi;
const core = await openCore(process.argv[2]!, {
  env: process.env,
  now: () => now,
  extra: [
    defineModule(ctx => ({
      name: 'fixture-job-crash',
      start() {
        pulse = ctx.use('pulse');
      },
      contributes: {
        'pulse.job': {
          kind: 'introspect',
          async run(job) {
            job.checkpoint(job.runs[0]!.throughEntry);
            process.kill(process.pid, 'SIGKILL');
          },
        },
      },
    })),
  ],
});
const id = await core.root();
for (const message of ['Synthetic first range', 'Synthetic second range']) {
  await core.conversations.submit({ schemaVersion: 1, conversationId: id, requestId: randomUUID(), message });
  await settled(core, id);
}
now += 30000;
await pulse.drainDue();
