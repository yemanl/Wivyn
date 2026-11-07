import { defineDoc } from '@earendil-works/pi-durable';
import type { Harness, Tx } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { ConversationPinsSchema, ConversationPinSetSchema, ConversationPinsReorderSchema, MAX_CONVERSATION_PINS, VineError } from '@wivyn/accord';
import type { ConversationPins, ConversationPinSet, ConversationPinsReorder } from '@wivyn/accord';

type StoredPins = { revision: number; conversationIds: string[]; manualOrder?: true };

export const ConversationPinsDoc = defineDoc<StoredPins>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.conversation-pins', version: 1, scope: 'session',
  initial: () => ({ revision: 0, conversationIds: [] }),
});
export class ConversationPinsError extends VineError {
  constructor(override readonly code: 'invalid_request' | 'unknown_conversation' | 'capacity' | 'pins_conflict' | 'pins_unavailable' | 'runtime_unavailable') { super(code); }
}
export function createConversationPins(harness: Harness, registered: (tx?: Tx) => Promise<readonly string[]>) {
  let queue = Promise.resolve();
  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation);
    queue = result.then(() => {}, () => {});
    return result;
  }
  function validate(value: unknown, ids: readonly string[]) {
    const parsed = ConversationPinsSchema.safeParse(value);
    if (!parsed.success || parsed.data.conversationIds.some(id => !ids.includes(id))) throw new ConversationPinsError('pins_unavailable');
    return parsed.data;
  }
  return {
    // Reads share the mutation queue: a read after a lost reply observes that commit.
    read: () => serial(async () => {
      const stored = await harness.snapshot(ConversationPinsDoc, context);
      return validate(stored === undefined ? { revision: 0, conversationIds: [] } : stored, await registered());
    }),
    set: (input: ConversationPinSet) => serial(async () => {
      const parsed = ConversationPinSetSchema.safeParse(input);
      if (!parsed.success) throw new ConversationPinsError('invalid_request');
      const desired = parsed.data;
      return harness.commit(async tx => {
        const ids = await registered(tx);
        if (!ids.includes(desired.conversationId)) throw new ConversationPinsError('unknown_conversation');
        const doc = await tx.doc(ConversationPinsDoc);
        const current = validate(doc, ids);
        const present = current.conversationIds.includes(desired.conversationId);
        if (present === desired.pinned) return current;
        if (desired.pinned && current.conversationIds.length === MAX_CONVERSATION_PINS) throw new ConversationPinsError('capacity');
        if (current.revision === Number.MAX_SAFE_INTEGER) throw new ConversationPinsError('pins_unavailable');
        doc.conversationIds = desired.pinned ? [...current.conversationIds, desired.conversationId] : current.conversationIds.filter(id => id !== desired.conversationId);
        doc.revision = current.revision + 1;
        return validate(doc, ids);
      }, context);
    }),
    reorder: (input: ConversationPinsReorder) => serial(async () => {
      const parsed = ConversationPinsReorderSchema.safeParse(input);
      if (!parsed.success) throw new ConversationPinsError('invalid_request');
      const desired = parsed.data;
      return harness.commit(async tx => {
        const doc = await tx.doc(ConversationPinsDoc);
        const ids = await registered(tx);
        const current = validate(doc, ids);
        // An already-confirmed desired order is an idempotent lost-reply retry.
        if (current.manualOrder && current.conversationIds.every((id, i) => id === desired.conversationIds[i]) && current.conversationIds.length === desired.conversationIds.length) return current;
        if (current.revision !== desired.expectedRevision || current.conversationIds.length !== desired.conversationIds.length || desired.conversationIds.some(id => !current.conversationIds.includes(id))) throw new ConversationPinsError('pins_conflict');
        if (current.revision === Number.MAX_SAFE_INTEGER) throw new ConversationPinsError('pins_unavailable');
        doc.conversationIds = desired.conversationIds;
        doc.manualOrder = true;
        doc.revision = current.revision + 1;
        return validate(doc, ids);
      }, context);
    }),
    drain: () => queue,
  };
}
