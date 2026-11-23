import { defineModule } from '../runtime/module.js';
import { openCore } from './core.js';
import { testParticipant } from './mind-participant.js';
const root = process.argv[2]!;
await openCore(root, {
  off: ['title', 'self'],
  extra: [
    testParticipant('self', true),
    defineModule(ctx => ({
      name: 'fixture-writer',
      async ready() {
        await ctx
          .use('pulse')
          .commit({
            origin: 'owner',
            kind: 'owner_revise',
            summary: 'Synthetic crash fixture',
            ops: [{ module: 'self', op: 'object', id: 'one', before: null, after: 'saved' }],
          });
      },
    })),
  ],
});
