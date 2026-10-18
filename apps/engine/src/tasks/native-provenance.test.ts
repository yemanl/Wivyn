import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Harness, ConversationId } from '@earendil-works/pi-durable';
import type { Context } from '@earendil-works/chord';
import { ordinaryNativeConversation } from './native-provenance.js';

// This unit isolates native-view interpretation and disposal. Real Harness
// ownership/fork corruption and private roundtrips remain separate integration tests.
const id = 7 as ConversationId;
const context = {} as Context;
function fixture(metadata: unknown, exists = true) {
  let reads = 0, disposed = 0, handles = 0;
  const harness = { async conversation(requested: ConversationId, ctx: Context) {
    handles++; assert.equal(requested, id); assert.equal(ctx, context);
    return exists ? { async viewState(ctx: Context) {
      reads++; assert.equal(ctx, context);
      return { value: { conversation: metadata }, dispose() { disposed++; } };
    } } : undefined;
  } } as unknown as Pick<Harness, 'conversation'>;
  return { harness, counts: () => ({ reads, disposed, handles }) };
}
test('ordinary native metadata accepts omitted optional owner/parent as well as explicit null, and always disposes the view', async () => {
  for (const metadata of [{ id }, { id, owner: undefined, parent: undefined }, { id, owner: null, parent: null }, { id, owner: null }, { id, parent: null }]) {
    const f = fixture(metadata);
    assert.equal(await ordinaryNativeConversation(f.harness, id, context), true);
    assert.deepEqual(f.counts(), { reads: 1, disposed: 1, handles: 1 });
  }
});
test('owned, forked, mismatched, malformed and missing native evidence cannot prove ordinary provenance', async () => {
  for (const metadata of [undefined, null, {}, { id: id + 1 }, { id, owner: { taskId: 1 } }, { id, parent: { conversationId: 2 } }, { id, owner: 0 }, { id, parent: false }]) {
    const f = fixture(metadata);
    assert.equal(await ordinaryNativeConversation(f.harness, id, context), false);
    assert.deepEqual(f.counts(), { reads: 1, disposed: 1, handles: 1 });
  }
  const f = fixture(undefined, false);
  assert.equal(await ordinaryNativeConversation(f.harness, id, context), false);
  assert.deepEqual(f.counts(), { reads: 0, disposed: 0, handles: 1 });
});
