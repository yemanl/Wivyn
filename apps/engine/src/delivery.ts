import { z } from 'zod';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { defineDoc, defineDocFamily } from '@earendil-works/pi-durable';
import type { Harness } from '@earendil-works/pi-durable';
import { InboxItemSchema } from '@wivyn/contracts';
import type { DeliverySourcePort, PrivateCoordinator } from './proactive-contracts/ports.js';
import { ActionsDoc } from './actions/store.js';
import { validateState } from './actions/domain.js';
import { identity } from './routines/storage.js';

const Event = z.strictObject({ eventId: z.uuid(), sequence: z.number().int().positive().safe(), conversationId: z.uuid(), at: z.iso.datetime({ precision: 3 }), target: InboxItemSchema.shape.target, taskId: z.uuid().nullable(), routineId: z.uuid().nullable() });
const State = z.strictObject({ through: z.number().int().nonnegative().safe(), count: z.number().int().nonnegative().safe(), actions: z.array(z.uuid()).max(128) });
const Manifest = defineDoc<z.infer<typeof State>>({ kind: 'wivyn.delivery', version: 1, scope: 'session', initial: () => ({ through: 0, count: 0, actions: [] }) });
const Pages = defineDocFamily<{ items: z.infer<typeof Event>[] }, null>({ kind: 'wivyn.delivery.page', version: 1, scope: 'session', family: true, initial: () => ({ items: [] }) });
export async function hasDeliveryHistory(harness: Harness) {
  const state = await harness.snapshot(Manifest, context);
  if (state === undefined) return false;
  State.parse(state); return true;
}
/** B journal and existing bounded Action records become one recoverable source for C. */
export function createDeliverySource(harness: Harness, tasks: DeliverySourcePort, routines: Pick<DeliverySourcePort, 'events'>, coordinate: PrivateCoordinator): DeliverySourcePort {
  return {
    task: tasks.task, result: tasks.result,
    async events(input) {
      if (input.source === 'routines') return routines.events(input);
      const before = await harness.snapshot(Manifest, context);
      const state = State.parse(before ?? { through: 0, count: 0, actions: [] });
      const page = await tasks.events({ ...input, after: state.through, limit: 32 });
      const actions = await harness.snapshot(ActionsDoc, context);
      const fresh = (actions ? validateState(actions).records : []).filter(r => !state.actions.includes(r.result.proposal.proposalId)).slice(0, 32);
      if (page.items.length || fresh.length) await coordinate(() => harness.commit(async tx => {
        const live = await tx.doc(Manifest); State.parse(live);
        if (live.through !== state.through || live.count !== state.count) throw new Error('conflict');
        const events = [...page.items, ...fresh.map(({ result: { proposal } }) => ({ eventId: identity('action-inbox', proposal.proposalId), conversationId: proposal.conversationId,
          at: new Date(proposal.createdAt).toISOString(), target: { kind: 'action_approval' as const, proposalId: proposal.proposalId }, taskId: null, routineId: null }))];
        for (const event of events) {
          if (live.count === Number.MAX_SAFE_INTEGER) throw new Error('capacity');
          const catalog = await tx.doc(Pages, String(Math.floor(live.count / 32)), null);
          z.array(Event).max(32).parse(catalog.items);
          if (catalog.items.length !== live.count % 32) throw new Error('corrupt_store');
          catalog.items.push(Event.parse({ ...event, sequence: ++live.count }));
        }
        live.through = page.through;
        live.actions.push(...fresh.map(r => r.result.proposal.proposalId));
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
      return { items, through, more: through < high || page.more || fresh.length === 32 };
    },
  };
}
