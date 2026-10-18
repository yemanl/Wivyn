import type { Harness, ConversationId } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';

/** A handle proves existence only. Read native metadata without a commit or scheduling. */
export async function ordinaryNativeConversation(harness: Harness, id: ConversationId) {
  const handle = await harness.conversation(id, context);
  if (!handle) return false;
  const state = await handle.viewState(context);
  try {
    const native = state.value.conversation;
    return !!native && native.id === id && native.owner === null && native.parent === null;
  } finally { state.dispose(); }
}
