import type { Harness, ConversationId } from '@earendil-works/pi-durable';
import type { Context } from '@earendil-works/chord';

/** A handle proves existence only. Read native metadata without a commit or scheduling. */
export async function ordinaryNativeConversation(harness: Pick<Harness, 'conversation'>, id: ConversationId, context: Context) {
  const handle = await harness.conversation(id, context);
  if (!handle) return false;
  const state = await handle.viewState(context);
  try {
    const native = state.value.conversation;
    // Pi 1.2.0 omits optional owner/parent fields for ordinary conversations.
    // Only null/undefined mean absent; other falsy or present metadata is denied.
    return !!native && native.id === id && native.owner == null && native.parent == null;
  } finally { state.dispose(); }
}
