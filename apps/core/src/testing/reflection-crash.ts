import { openCore } from './core.js';
import { defineModule, type ModuleContext } from '../runtime/module.js';
import { memoryOp } from '../modules/memory/store.js';
import { nodeRow } from './memory-node.js';
let ctx!: ModuleContext;
await openCore(process.argv[2]!, {
  env: {},
  now: () => 1000,
  extra: [
    defineModule(c => ({
      name: 'fixture-reflection-crash',
      start() {
        ctx = c;
      },
    })),
  ],
});
const pulse = ctx.use('pulse'),
  memory = ctx.use('memory');
await pulse.commit({
  origin: 'owner',
  kind: 'owner_revise',
  summary: 'Synthetic evidence',
  ops: ['one', 'two'].flatMap((id, i) => [
    memoryOp('nodes', nodeRow(id)),
    memoryOp('evidence', {
      node_id: id,
      conversation_id: `c-${i}`,
      request_id: `r-${i}`,
      role: 'owner',
      quote: 'Synthetic quote',
      start: 0,
      end: 15,
    }),
  ]),
});
const planned = memory.reflect(
  {
    op: 'add',
    kind: 'belief',
    title: 'Synthetic pattern',
    content: 'Derived pattern',
    whenToRecall: 'Synthetic cue',
    confidence: 1,
    episodes: ['one', 'two'],
  },
  ['one', 'two'],
  1000,
);
const result = await pulse.commit({
  origin: 'sleep',
  kind: 'sleep_consolidate',
  summary: 'Synthetic reflection',
  ops: planned.ops,
});
const participant = ctx.contributions('pulse.participant').find(p => p.name === 'memory')!,
  apply = participant.apply;
participant.apply = record => {
  if (record.reverts) process.kill(process.pid, 'SIGKILL');
  apply(record);
};
await pulse.revert(result.changesetId);
throw new Error('did_not_crash');
