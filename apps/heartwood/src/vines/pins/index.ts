import { defineDoc, type Tx } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { ConversationPinsSchema, MAX_CONVERSATION_PINS, pins, serve, VineError } from '@wivyn/accord';
import { defineVine } from '@wivyn/vine';
import type { ConversationsApi } from '../conversations/index.js';

type StoredPins = { revision: number; conversationIds: string[]; manualOrder?: true };

const ConversationPinsDoc = defineDoc<StoredPins>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.conversation-pins', version: 1, scope: 'session',
  initial: () => ({ revision: 0, conversationIds: [] }),
});

/**
 * Pins: the owner's pinned conversations, in order. Each change bumps the revision; a reorder names the revision it
 * saw, so a stale reorder conflicts instead of losing a pin. Repeating a confirmed change is safe.
 */
export default defineVine(ctx => {
  let queue = Promise.resolve();
  // Reads share the mutation queue: a read after a lost reply observes that commit.
  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation);
    queue = result.then(() => {}, () => {});
    return result;
  }
  const registered = (tx?: Tx) => ctx.use<ConversationsApi>('conversations').ids(tx);
  function validate(value: unknown, ids: readonly string[]) {
    const parsed = ConversationPinsSchema.safeParse(value);
    if (!parsed.success || parsed.data.conversationIds.some(id => !ids.includes(id))) throw new VineError('pins_unavailable');
    return parsed.data;
  }

  return {
    name: 'pins',
    essential: true,
    description: 'Pinned conversations and their order.',
    methods: serve(pins, {
      read: () => serial(async () => {
        const stored = await ctx.harness().snapshot(ConversationPinsDoc, context);
        return validate(stored ?? { revision: 0, conversationIds: [] }, await registered());
      }),
      set: desired => serial(() => ctx.harness().commit(async tx => {
        const ids = await registered(tx);
        if (!ids.includes(desired.conversationId)) throw new VineError('unknown_conversation');
        const doc = await tx.doc(ConversationPinsDoc);
        const current = validate(doc, ids);
        const present = current.conversationIds.includes(desired.conversationId);
        if (present === desired.pinned) return current;
        if (desired.pinned && current.conversationIds.length === MAX_CONVERSATION_PINS) throw new VineError('capacity');
        if (current.revision === Number.MAX_SAFE_INTEGER) throw new VineError('pins_unavailable');
        doc.conversationIds = desired.pinned ? [...current.conversationIds, desired.conversationId] : current.conversationIds.filter(id => id !== desired.conversationId);
        doc.revision = current.revision + 1;
        return validate(doc, ids);
      }, context)),
      reorder: desired => serial(() => ctx.harness().commit(async tx => {
        const doc = await tx.doc(ConversationPinsDoc);
        const ids = await registered(tx);
        const current = validate(doc, ids);
        // An already-confirmed desired order is an idempotent lost-reply retry.
        if (current.manualOrder && current.conversationIds.length === desired.conversationIds.length && current.conversationIds.every((id, i) => id === desired.conversationIds[i])) return current;
        if (current.revision !== desired.expectedRevision || current.conversationIds.length !== desired.conversationIds.length || desired.conversationIds.some(id => !current.conversationIds.includes(id))) throw new VineError('pins_conflict');
        if (current.revision === Number.MAX_SAFE_INTEGER) throw new VineError('pins_unavailable');
        doc.conversationIds = desired.conversationIds;
        doc.manualOrder = true;
        doc.revision = current.revision + 1;
        return validate(doc, ids);
      }, context)),
    }),
    stop: () => queue,
  };
});
