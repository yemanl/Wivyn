import { z } from 'zod';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { defineDoc, defineDocFamily } from '@earendil-works/pi-durable';
import type { Harness } from '@earendil-works/pi-durable';
import { InboxItemSchema } from '@wivyn/accord';
import type { DeliverySourcePort, PrivateCoordinator } from './proactive-ports.js';

const Event = z.strictObject({ eventId: z.uuid(), sequence: z.number().int().positive().safe(), conversationId: z.uuid(), at: z.iso.datetime({ precision: 3 }), target: InboxItemSchema.shape.target, taskId: z.uuid().nullable(), routineId: z.uuid().nullable() });
const State = z.strictObject({ through: z.number().int().nonnegative().safe(), count: z.number().int().nonnegative().safe() });
const Manifest = defineDoc<z.infer<typeof State>>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.delivery', version: 2, scope: 'session', initial: () => ({ through: 0, count: 0 }),
  migrate(value, version) {
    if (version !== 1) throw new Error('corrupt_store');
    const { actions: obsolete, ...state } = State.extend({ actions: z.array(z.uuid()).max(128).optional() }).parse(value);
    return state;
  } });
const Pages = defineDocFamily<{ items: z.infer<typeof Event>[] }, null>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.delivery.page', version: 1, scope: 'session', family: true, initial: () => ({ items: [] }) });
export function createDeliverySource(harness: Harness, tasks: DeliverySourcePort, routines: Pick<DeliverySourcePort, 'events'>, coordinate: PrivateCoordinator): DeliverySourcePort {
  return {
    task: tasks.task, result: tasks.result,
    async events(input) {
      if (input.source === 'routines') return routines.events(input);
      const before = await harness.snapshot(Manifest, context);
      const state = State.parse(before ?? { through: 0, count: 0 });
      const page = await tasks.events({ ...input, after: state.through, limit: 32 });
      if (page.items.length) await coordinate(() => harness.commit(async tx => {
        const live = await tx.doc(Manifest); State.parse(live);
        if (live.through !== state.through || live.count !== state.count) throw new Error('conflict');
        const events = page.items;
        for (const event of events) {
          if (live.count === Number.MAX_SAFE_INTEGER) throw new Error('capacity');
          const catalog = await tx.doc(Pages, String(Math.floor(live.count / 32)), null);
          z.array(Event).max(32).parse(catalog.items);
          if (catalog.items.length !== live.count % 32) throw new Error('corrupt_store');
          catalog.items.push(Event.parse({ ...event, sequence: ++live.count }));
        }
        live.through = page.through;
        State.parse(live);
      }, context));
      const current = await harness.snapshot(Manifest, context);
      const high = current ? State.parse(current).count : 0;
      if (input.after > high) throw new Error('invalid_input');
      const items: z.infer<typeof Event>[] = [];
      let through = input.after;
      while (through < high && items.length < input.limit) {
        const catalog = await harness.snapshot(Pages, String(Math.floor(through / 32)), context);
        const entries = z.array(Event).max(32).parse(catalog?.items);
        const entry = entries[through % 32];
        if (!entry || entry.sequence !== through + 1) throw new Error('corrupt_store');
        items.push(entry); through++;
      }
      return { items, through, more: through < high || page.more };
    },
  };
}
