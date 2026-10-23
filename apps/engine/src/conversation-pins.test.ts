import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Harness, createRegistry } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { ConversationPinSetSchema } from '@wivyn/contracts';
import { openAgent } from './agent.js';
import { providerFromEnvironment } from './provider.js';
import { ConversationPinsDoc } from './conversation-pins.js';

const desired = (conversationId: string, pinned: boolean) => ConversationPinSetSchema.parse({ conversationId, pinned });
const keyless = providerFromEnvironment({});
async function raw(directory: string) {
  return Harness.open(await openNodeSqliteStorage(join(directory, 'session.sqlite')), { models: keyless.models, registry: createRegistry() }, context);
}
test('native pins: marker-free defaults, atomic serialization, capacity, idempotent reopen and untouched registry/history', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-pins-'));
  let agent = await openAgent({ dataDirectory: directory, provider: keyless });
  try {
    const root = (await agent.snapshot()).conversationId;
    assert.deepEqual(await agent.pins.read(), { revision: 0, conversationIds: [] });
    await agent.close();
    const harness = await raw(directory);
    assert.equal(await harness.snapshot(ConversationPinsDoc, context), undefined);
    await harness.close(context);
    agent = await openAgent({ dataDirectory: directory, provider: keyless });
    const ids = [root];
    for (let n = 0; n < 32; n++) ids.push((await agent.createConversation()).conversationId);
    await agent.updateConversation({ action: 'archive', conversationId: root, archived: true });
    const before = await agent.listConversations(), history = await agent.snapshot(root);
    const replies = await Promise.all(ids.slice(0, 32).map(id => agent.pins.set(desired(id, true))));
    assert.deepEqual(replies.map(r => r.revision), Array.from({ length: 32 }, (_, i) => i + 1));
    const full = await agent.pins.read();
    assert.deepEqual(full, { revision: 32, conversationIds: ids.slice(0, 32) });
    await assert.rejects(agent.pins.set(desired(ids[32]!, true)), /capacity/);
    assert.deepEqual(await agent.pins.read(), full);
    assert.deepEqual(await agent.pins.set(desired(root, true)), full);
    const serialized = await Promise.all([agent.pins.set(desired(root, false)), agent.pins.set(desired(root, true)), agent.pins.set(desired(root, false)), agent.pins.read()]);
    assert.deepEqual(serialized.map(r => r.revision), [33, 34, 35, 35]);
    const replaced = await agent.pins.set(desired(ids[32]!, true));
    assert.equal(replaced.revision, 36); assert.equal(replaced.conversationIds.length, 32);
    await assert.rejects(agent.pins.set(desired(randomUUID(), true)), /unknown_conversation/);
    await assert.rejects(agent.pins.set({ ...desired(root, true), extra: true } as ReturnType<typeof desired>), /invalid_request/);
    await assert.rejects(agent.pins.set({ conversationId: root, pinned: 'yes' } as unknown as ReturnType<typeof desired>), /invalid_request/);
    assert.deepEqual(await agent.listConversations(), before);
    assert.deepEqual((await agent.snapshot(root)).requests, history.requests);
    for (let n = 0; n < 2; n++) {
      await agent.close(); agent = await openAgent({ dataDirectory: directory, provider: keyless });
      assert.deepEqual(await agent.pins.read(), replaced);
      assert.deepEqual(await agent.pins.set(desired(ids[32]!, true)), replaced);
      assert.deepEqual(await agent.pins.set(desired(root, false)), replaced);
      assert.deepEqual(await agent.listConversations(), before);
    }
  } finally { await agent.close(); await rm(directory, { recursive: true, force: true }); }
});

test('corrupt native pin documents remain unavailable and unchanged without denying valid chat', async () => {
  for (const corrupt of [
    { revision: -1, conversationIds: [] }, { revision: 1, conversationIds: ['bad'] },
    { revision: 1, conversationIds: [randomUUID()] }, { revision: 0, conversationIds: [], extra: true },
    { revision: 1, conversationIds: Array.from({ length: 33 }, () => randomUUID()) },
    { revision: 1, conversationIds: [randomUUID(), 'DUPLICATE'] },
  ]) {
    const directory = await mkdtemp(join(tmpdir(), 'wivyn-pins-corrupt-'));
    let agent = await openAgent({ dataDirectory: directory, provider: keyless });
    const root = (await agent.snapshot()).conversationId;
    const list = await agent.listConversations();
    await agent.close();
    if (corrupt.conversationIds.at(-1) === 'DUPLICATE') corrupt.conversationIds = [root, root];
    const harness = await raw(directory);
    await harness.commit(async tx => { Object.assign(await tx.doc(ConversationPinsDoc), corrupt); }, context);
    await harness.close(context);
    try {
      agent = await openAgent({ dataDirectory: directory, provider: keyless });
      await assert.rejects(agent.pins.read(), /pins_unavailable/);
      await assert.rejects(agent.pins.set(desired(root, true)), /pins_unavailable/);
      assert.deepEqual(await agent.listConversations(), list);
      assert.equal((await agent.snapshot(root)).conversationId, root);
      await agent.close();
      const reopened = await raw(directory);
      assert.deepEqual(await reopened.snapshot(ConversationPinsDoc, context), corrupt);
      await reopened.close(context);
    } finally { await agent.close(); await rm(directory, { recursive: true, force: true }); }
  }
});

test('pin writes reject real hidden task public identities; HTTP has no pin operations', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-pins-private-'));
  let agent = await openAgent({ dataDirectory: directory, provider: keyless });
  try {
    const root = (await agent.snapshot()).conversationId;
    const task = await agent.proactive.admit({ taskId: randomUUID(), requestId: randomUUID(), conversationId: root, content: 'Synthetic hidden task', retryOf: null, capabilities: [], budget: { modelRequests: 2, toolCalls: 0, durationMs: 60_000 } });
    await assert.rejects(agent.pins.set(desired(task.taskId, true)), /unknown_conversation/);
    assert.deepEqual(await agent.pins.read(), { revision: 0, conversationIds: [] });
    await agent.close();
    const harness = await raw(directory);
    await harness.commit(async tx => { Object.assign(await tx.doc(ConversationPinsDoc), { revision: 1, conversationIds: [task.taskId] }); }, context);
    await harness.close(context);
    agent = await openAgent({ dataDirectory: directory, provider: keyless });
    await assert.rejects(agent.pins.read(), /pins_unavailable/);
    await assert.rejects(agent.pins.set(desired(root, true)), /pins_unavailable/);
    assert.equal((await agent.snapshot(root)).conversationId, root);
    await agent.close();
    // Separate never-private diagnostic profile: strict HTTP v1 stays unchanged.
    const { startEngine } = await import('./server.js');
    const httpDirectory = join(directory, 'http');
    agent = await openAgent({ dataDirectory: httpDirectory, provider: keyless, transport: 'http' });
    await assert.rejects(agent.pins.read(), /private Engine IPC/);
    await assert.rejects(agent.pins.set(desired((await agent.snapshot()).conversationId, true)), /private Engine IPC/);
    await assert.rejects(agent.pins.reorder({ expectedRevision: 0, conversationIds: [] }), /private Engine IPC/);
    const server = await startEngine({ port: 0, agent });
    try {
      const address = server.address(); assert.ok(address && typeof address !== 'string');
      for (const path of ['/pins', '/pins_read', '/pins_set', '/pins_reorder']) {
        const response: Response = await fetch(`http://127.0.0.1:${address.port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(desired(root, true)) });
        assert.equal(response.status, 404);
      }
      assert.equal((await fetch(`http://127.0.0.1:${address.port}/conversation`)).status, 200);
    } finally { await server.shutdown(); }
  } finally { await agent.close(); await rm(directory, { recursive: true, force: true }); }
});

test('native pin reorder is atomic, revision-checked, membership-only, idempotent and durable without changing chat', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-pin-order-'));
  let agent = await openAgent({ dataDirectory: directory, provider: keyless });
  try {
    const a = (await agent.snapshot()).conversationId, b = (await agent.createConversation()).conversationId, c = (await agent.createConversation()).conversationId;
    await agent.pins.set(desired(a, true)); const before = await agent.pins.set(desired(b, true));
    const registry = await agent.listConversations(), history = await agent.snapshot(a);
    for (const conversationIds of [[a], [a, c], [a, a], [a, randomUUID()]]) await assert.rejects(agent.pins.reorder({ expectedRevision: before.revision, conversationIds }));
    assert.deepEqual(await agent.pins.read(), before);
    const input = { expectedRevision: before.revision, conversationIds: [b, a] };
    const ordered = await agent.pins.reorder(input);
    assert.deepEqual(ordered, { revision: before.revision + 1, conversationIds: [b, a], manualOrder: true });
    assert.deepEqual(await agent.pins.reorder(input), ordered);
    await assert.rejects(agent.pins.reorder({ expectedRevision: before.revision, conversationIds: [a, b] }), /pins_conflict/);
    assert.deepEqual(await agent.pins.read(), ordered);
    assert.deepEqual(await agent.listConversations(), registry); assert.deepEqual((await agent.snapshot(a)).requests, history.requests);
    assert.equal((await agent.snapshot(a)).conversationId, history.conversationId);
    await agent.close(); agent = await openAgent({ dataDirectory: directory, provider: keyless });
    assert.deepEqual(await agent.pins.read(), ordered);
    const newer = await agent.pins.set(desired(c, true));
    assert.deepEqual(newer.conversationIds, [b, a, c]); assert.equal(newer.manualOrder, true);
    await assert.rejects(agent.pins.reorder({ expectedRevision: newer.revision, conversationIds: [b, a] }), /pins_conflict/);
    const results = await Promise.allSettled([agent.pins.reorder({ expectedRevision: newer.revision, conversationIds: [c, b, a] }), agent.pins.reorder({ expectedRevision: newer.revision, conversationIds: [a, b, c] })]);
    assert.equal(results.filter(x => x.status === 'fulfilled').length, 1); assert.equal(results.filter(x => x.status === 'rejected').length, 1);
  } finally { await agent.close(); await rm(directory, { recursive: true, force: true }); }
});
