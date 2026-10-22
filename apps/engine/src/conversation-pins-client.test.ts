import { orderConversations } from '../../renderer/src/conversation-pin-order.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import { ConversationPinsReplySchema, MAX_PIN_BYTES } from '@wivyn/contracts';
import type { ConversationPins, ConversationPinsPort } from '@wivyn/contracts';
import { ConversationPinsController } from '../../renderer/src/conversation-pins.js';
import { conversationPinsRequest } from './conversation-pins-service.js';
import { openAgent } from './agent.js';
import { providerFromEnvironment } from './provider.js';

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
test('connected native commits over a message port: delayed reads/replies fence revisions and selection cannot retarget a pin', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-pin-port-'));
  const agent = await openAgent({ dataDirectory: directory, provider: providerFromEnvironment({}) });
  const { port1, port2 } = new MessageChannel();
  const pending = new Map<string, ReturnType<typeof deferred<ConversationPins>>>();
  let holdRead = false, holdSet = false, loseSet = false;
  let releaseRead = deferred<void>(), releaseSet = deferred<void>();
  let readTaken = deferred<void>(), setCommitted = deferred<void>();
  port2.on('message', async input => {
    const reply = await conversationPinsRequest(agent.pins, input);
    if (input.operation === 'pins_read' && holdRead) { holdRead = false; readTaken.resolve(); await releaseRead.promise; }
    if (input.operation === 'pins_set' && holdSet) { holdSet = false; setCommitted.resolve(); await releaseSet.promise; }
    if (input.operation === 'pins_set' && loseSet) {
      loseSet = false;
      // Consumer loses a real committed ACK, retaining the original desired state.
      pending.get(reply.id)!.reject(new Error('runtime_unavailable')); pending.delete(reply.id); return;
    }
    port2.postMessage(reply);
  });
  port1.on('message', input => {
    assert.ok(Buffer.byteLength(JSON.stringify(input)) <= MAX_PIN_BYTES);
    const reply = ConversationPinsReplySchema.parse(input), waiter = pending.get(reply.id);
    if (!waiter) return;
    pending.delete(reply.id);
    if (reply.kind === 'error') waiter.reject(new Error(reply.code)); else waiter.resolve(reply.value);
  });
  const call = (operation: 'pins_read' | 'pins_set' | 'pins_reorder', input: object) => {
    const id = randomUUID(), wait = deferred<ConversationPins>(); pending.set(id, wait);
    port1.postMessage({ schemaVersion: 8, id, operation, input }); return wait.promise;
  };
  const client: ConversationPinsPort = { read: () => call('pins_read', {}), set: input => call('pins_set', input), reorder: input => call('pins_reorder', input) };
  const controller = new ConversationPinsController(client, () => {});
  try {
    const a = (await agent.snapshot()).conversationId, b = (await agent.createConversation()).conversationId;
    const list = (await agent.listConversations()).conversations;
    await controller.read();
    holdRead = true;
    const oldRead = controller.read(); await readTaken.promise;
    let selected = a;
    holdSet = true;
    const input = { conversationId: selected, pinned: true };
    const write = controller.set(input);
    await setCommitted.promise;
    selected = b; input.conversationId = b; input.pinned = false;
    assert.equal(controller.state.saving, true);
    assert.deepEqual(controller.state.uncertain, { conversationId: a, pinned: true });
    assert.deepEqual((await agent.pins.read()).conversationIds, [a]);
    releaseSet.resolve(); await write;
    releaseRead.resolve(); await oldRead;
    assert.equal(selected, b);
    assert.deepEqual(controller.state.confirmed, { revision: 1, conversationIds: [a] });
    assert.equal(controller.state.uncertain, undefined);
    assert.equal(controller.state.message, '');
    assert.deepEqual(orderConversations(list, controller.state.confirmed).map(x => x.conversationId), [a, b]);
    loseSet = true;
    await controller.set({ conversationId: b, pinned: true });
    assert.deepEqual(controller.state.confirmed, { revision: 2, conversationIds: [a, b] });
    assert.equal(controller.state.uncertain, undefined); // Read after processing reconciles the lost ACK.
    controller.disconnected();
    await controller.set({ conversationId: a, pinned: false });
    assert.equal(controller.state.available, false);
    assert.match(controller.state.message, /last confirmed/);
    assert.deepEqual(await agent.pins.read(), { revision: 2, conversationIds: [a, b] });
  } finally { port1.close(); port2.close(); await agent.close(); await rm(directory, { recursive: true, force: true }); }
});

// Hold the actual native read reply after processing the lost request/ACK. No
// production fault controls or fixture changes are needed to expose this interval.
for (const committed of [true, false]) {
  test(`ambiguous pin ${committed ? 'committed ACK loss' : 'unmet desired state'} blocks retry until the native read settles`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'wivyn-pin-reconcile-'));
    const agent = await openAgent({ dataDirectory: directory, provider: providerFromEnvironment({}) });
    const { port1, port2 } = new MessageChannel();
    const pending = new Map<string, ReturnType<typeof deferred<ConversationPins>>>();
    const readTaken = deferred<void>(), releaseRead = deferred<void>();
    let loseSet = true, holdRead = false, writes = 0;
    port2.on('message', async input => {
      if (input.operation === 'pins_set' && loseSet) {
        loseSet = false;
        if (committed) await conversationPinsRequest(agent.pins, input);
        // Either the native commit's ACK or the request itself was lost.
        pending.get(input.id)!.reject(new Error('runtime_unavailable'));
        pending.delete(input.id); return;
      }
      const reply = await conversationPinsRequest(agent.pins, input);
      if (input.operation === 'pins_read' && holdRead) {
        holdRead = false; readTaken.resolve(); await releaseRead.promise;
      }
      port2.postMessage(reply);
    });
    port1.on('message', input => {
      assert.ok(Buffer.byteLength(JSON.stringify(input)) <= MAX_PIN_BYTES);
      const reply = ConversationPinsReplySchema.parse(input), waiter = pending.get(reply.id)!;
      pending.delete(reply.id);
      if (reply.kind === 'error') waiter.reject(new Error(reply.code)); else waiter.resolve(reply.value);
    });
    const call = (operation: 'pins_read' | 'pins_set' | 'pins_reorder', input: object) => {
      if (operation === 'pins_set') writes++;
      const id = randomUUID(), wait = deferred<ConversationPins>(); pending.set(id, wait);
      port1.postMessage({ schemaVersion: 8, id, operation, input }); return wait.promise;
    };
    const controller = new ConversationPinsController({ read: () => call('pins_read', {}), set: input => call('pins_set', input), reorder: input => call('pins_reorder', input) }, () => {});
    try {
      const conversationId = (await agent.snapshot()).conversationId;
      const desired = { conversationId, pinned: true };
      await controller.read();
      holdRead = true;
      const original = controller.set(desired);
      await readTaken.promise;
      assert.equal(controller.state.saving, false);
      assert.equal(controller.state.available, true);
      assert.equal(controller.state.retryEligible, false);
      assert.deepEqual(controller.state.uncertain, desired);
      assert.match(controller.state.message, /Checking the original/);
      await controller.set(desired, true);
      await controller.set(desired, true);
      await controller.set({ conversationId, pinned: false }, true);
      assert.equal(writes, 1); // No extra dispatch while the native reply is held.
      assert.deepEqual(await agent.pins.read(), { revision: committed ? 1 : 0, conversationIds: committed ? [conversationId] : [] });
      releaseRead.resolve(); await original;
      assert.equal(writes, 1); // Reconciliation never replays a mutation.
      assert.equal(controller.state.retryEligible, !committed);
      assert.deepEqual(controller.state.uncertain, committed ? undefined : desired);
      assert.deepEqual(controller.state.confirmed, await agent.pins.read());
      await controller.set(desired, true);
      assert.equal(writes, committed ? 1 : 2); // Only an unmet result authorizes the original retry.
      assert.equal(controller.state.retryEligible, false);
      assert.equal(controller.state.uncertain, undefined);
      assert.deepEqual(await agent.pins.read(), { revision: 1, conversationIds: [conversationId] });
    } finally {
      releaseRead.resolve(); port1.close(); port2.close();
      await agent.close(); await rm(directory, { recursive: true, force: true });
    }
  });
}

test('unknown pin mutation reconciles before an explicit same-desired retry; unavailable reads never invent an empty pin set', async () => {
  const a = randomUUID(), b = randomUUID();
  let stored: ConversationPins = { revision: 3, conversationIds: [b] };
  let failingRead = false, failingWrite = false, attempts = 0;
  const port: ConversationPinsPort = {
    async reorder() { throw new Error('Unexpected reorder in pin-set regression'); },
    async read() { if (failingRead) throw new Error('private diagnostic'); return structuredClone(stored); },
    async set(input) {
      attempts++;
      if (failingWrite) throw new Error('private diagnostic');
      stored = { revision: stored.revision + 1, conversationIds: input.pinned ? [...stored.conversationIds, input.conversationId] : stored.conversationIds.filter(id => id !== input.conversationId) };
      return stored;
    },
  };
  const controller = new ConversationPinsController(port, () => {});
  failingRead = true; await controller.read();
  assert.equal(controller.state.confirmed, undefined);
  assert.equal(controller.state.available, false);
  await controller.set({ conversationId: a, pinned: true }); assert.equal(attempts, 0);
  failingRead = false; await controller.read();
  failingWrite = true; await controller.set({ conversationId: a, pinned: true });
  assert.equal(attempts, 1); assert.deepEqual(controller.state.confirmed, stored);
  assert.deepEqual(controller.state.uncertain, { conversationId: a, pinned: true });
  assert.match(controller.state.message, /Retry the original/);
  await controller.set({ conversationId: b, pinned: false }, true); assert.equal(attempts, 1);
  await controller.set({ conversationId: a, pinned: false }, true); assert.equal(attempts, 1);
  await controller.read(); assert.equal(attempts, 1); // No automatic replay.
  failingRead = true; await controller.read();
  assert.deepEqual(controller.state.confirmed, stored); assert.match(controller.state.message, /last confirmed/);
  assert.equal(controller.state.retryEligible, false);
  await controller.set({ conversationId: a, pinned: true }, true); assert.equal(attempts, 1);
  failingRead = false; failingWrite = false; await controller.read();
  await controller.set({ conversationId: a, pinned: true }, true);
  assert.equal(attempts, 2); assert.equal(controller.state.uncertain, undefined);
  assert.deepEqual(controller.state.confirmed, { revision: 4, conversationIds: [b, a] });
  // A lower revision from a later read still cannot reverse confirmation.
  stored = { revision: 2, conversationIds: [] }; await controller.read();
  assert.deepEqual(controller.state.confirmed, { revision: 4, conversationIds: [b, a] });
  const list = [{ conversationId: a, title: 'Duplicate' }, { conversationId: b, title: 'Duplicate' }, { conversationId: randomUUID(), title: 'Other' }];
  assert.deepEqual(orderConversations(list, { revision: 4, conversationIds: [b, a] }), list);
  assert.deepEqual(orderConversations(list, { revision: 5, conversationIds: [b] }), [list[1], list[0], list[2]]);
  assert.deepEqual(list.map(x => x.title), ['Duplicate', 'Duplicate', 'Other']);
});

test('capacity refusal retains confirmed pins and its safe explanation through subsequent reads; unpin remains available', async () => {
  const a = randomUUID(), b = randomUUID();
  let state = { revision: 32, conversationIds: Array.from({ length: 32 }, () => randomUUID()) };
  state.conversationIds[0] = b;
  const controller = new ConversationPinsController({
    async reorder() { throw new Error('Unexpected reorder in capacity regression'); },
    async read() { return structuredClone(state); },
    async set(input) {
      if (input.pinned) throw new Error('capacity');
      state = { revision: 33, conversationIds: state.conversationIds.filter(id => id !== input.conversationId) }; return state;
    },
  }, () => {});
  await controller.read(); const before = structuredClone(controller.state.confirmed);
  await controller.set({ conversationId: a, pinned: true }); await controller.read();
  assert.deepEqual(controller.state.confirmed, before);
  assert.equal(controller.state.uncertain, undefined);
  assert.equal(controller.state.available, true);
  assert.match(controller.state.message, /limit reached \(32\)/);
  await controller.set({ conversationId: b, pinned: false });
  assert.equal(controller.state.confirmed?.conversationIds.length, 31);
  assert.equal(controller.state.message, '');
});

for (const committed of [true, false]) {
  test(`pin reorder ${committed ? 'lost committed ACK' : 'lost request'} retains exact order, fences held reconciliation and retries only explicitly`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'wivyn-order-port-'));
    const agent = await openAgent({ dataDirectory: directory, provider: providerFromEnvironment({}) });
    const taken = deferred<void>(), release = deferred<void>();
    let lose = true, hold = false, writes = 0;
    const call = async (operation: 'pins_read' | 'pins_set' | 'pins_reorder', input: object) => {
      const reply = await conversationPinsRequest(agent.pins, { schemaVersion: 8, id: randomUUID(), operation, input });
      if (reply.kind === 'error') throw new Error(reply.code); return reply.value;
    };
    const controller = new ConversationPinsController({
      async read() { const value = await call('pins_read', {}); if (hold) { hold = false; taken.resolve(); await release.promise; } return value; },
      set: input => call('pins_set', input),
      async reorder(input) {
        writes++;
        if (lose) { lose = false; if (committed) await call('pins_reorder', input); hold = true; throw new Error('private lost reply'); }
        return call('pins_reorder', input);
      },
    }, () => {});
    try {
      const a = (await agent.snapshot()).conversationId, b = (await agent.createConversation()).conversationId;
      await agent.pins.set({ conversationId: a, pinned: true }); const before = await agent.pins.set({ conversationId: b, pinned: true });
      await controller.read();
      const input = { expectedRevision: before.revision, conversationIds: [b, a] };
      const mutation = controller.reorder(input); input.conversationIds.reverse(); await taken.promise;
      assert.deepEqual(controller.state.orderUncertain?.conversationIds, [b, a]);
      assert.equal(controller.state.retryEligible, false); assert.equal(controller.state.saving, false);
      await controller.reorder({ expectedRevision: before.revision, conversationIds: [b, a] }, true);
      await controller.set({ conversationId: a, pinned: false }); assert.equal(writes, 1);
      release.resolve(); await mutation;
      assert.equal(controller.state.retryEligible, !committed); assert.equal(writes, 1);
      if (!committed) {
        await controller.reorder({ expectedRevision: before.revision, conversationIds: [a, b] }, true); assert.equal(writes, 1);
        await controller.reorder({ expectedRevision: before.revision, conversationIds: [b, a] }, true);
      }
      assert.equal(writes, committed ? 1 : 2); assert.equal(controller.state.orderUncertain, undefined);
      assert.deepEqual(controller.state.confirmed, await agent.pins.read());
      assert.deepEqual(controller.state.confirmed?.conversationIds, [b, a]); assert.equal(controller.state.confirmed?.manualOrder, true);
    } finally { release.resolve(); await agent.close(); await rm(directory, { recursive: true, force: true }); }
  });
}
