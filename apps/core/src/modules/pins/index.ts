import type { Tx } from '@earendil-works/pi-durable';
import { ConversationPinsSchema, MAX_CONVERSATION_PINS, pins, serve, ModuleError } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT as context, defineDoc, defineModule } from '../../runtime/module.js';

type StoredPins = { revision: number; conversationIds: string[]; manualOrder?: true };

const ConversationPinsDoc = defineDoc<StoredPins>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.conversation-pins', version: 1, scope: 'session',
  initial: () => ({ revision: 0, conversationIds: [] }),
});

export default defineModule(ctx => {
  let queue = Promise.resolve();
  // Reads share the mutation queue: a read after a lost reply observes that commit.
  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation);
    queue = result.then(() => {}, () => {});
    return result;
  }
  const registered = (tx?: Tx) => ctx.use('conversations').ids(tx);
  function validate(value: unknown, ids: readonly string[]) {
    const parsed = ConversationPinsSchema.safeParse(value);
    if (!parsed.success || parsed.data.conversationIds.some(id => !ids.includes(id))) throw new ModuleError('pins_unavailable');
    return parsed.data;
  }

  return {
    name: 'pins',
    description: 'Pinned conversations and their order.',
    methods: serve(pins, {
      read: () => serial(async () => {
        const stored = await ctx.harness().snapshot(ConversationPinsDoc, context);
        return validate(stored ?? { revision: 0, conversationIds: [] }, await registered());
      }),
      set: desired => serial(() => ctx.harness().commit(async tx => {
        const ids = await registered(tx);
        if (!ids.includes(desired.conversationId)) throw new ModuleError('unknown_conversation');
        const doc = await tx.doc(ConversationPinsDoc);
        const current = validate(doc, ids);
        const present = current.conversationIds.includes(desired.conversationId);
        if (present === desired.pinned) return current;
        if (desired.pinned && current.conversationIds.length === MAX_CONVERSATION_PINS) throw new ModuleError('capacity');
        if (current.revision === Number.MAX_SAFE_INTEGER) throw new ModuleError('pins_unavailable');
        doc.conversationIds = desired.pinned ? [...current.conversationIds, desired.conversationId] : current.conversationIds.filter(id => id !== desired.conversationId);
        doc.revision = current.revision + 1;
        return validate(doc, ids);
      }, context)),
    }),
    stop: () => queue,
  };
});
