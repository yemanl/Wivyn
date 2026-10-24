import assert from 'node:assert/strict';
import test from 'node:test';
import type { ConversationMetadata, DesktopBridge } from '@wivyn/accord';
import { ConversationIdSchema } from '@wivyn/accord';
import { initialConversationReader } from './initial-conversation';

const older = ConversationIdSchema.parse('00000000-0000-4000-8000-000000000001');
const newer = ConversationIdSchema.parse('00000000-0000-4000-8000-000000000002');
function conversation(conversationId: ConversationMetadata['conversationId'], updatedAt: string, archived = false): ConversationMetadata {
  return { conversationId, title: 'Conversation', createdAt: updatedAt, updatedAt, archived, project: null };
}
function fixture() {
  let list: Awaited<ReturnType<DesktopBridge['listConversations']>> = {
    schemaVersion: 2, selectedConversationId: null, selectionWarning: null,
    conversations: [conversation(older, '2026-01-01T00:00:00Z'), conversation(newer, '2026-02-01T00:00:00Z')],
  };
  const selected: string[] = [];
  const port = {
    async listConversations() { return list; },
    async selectConversation(id: ConversationMetadata['conversationId']) { selected.push(id); list = { ...list, selectedConversationId: id }; },
  };
  const reader = initialConversationReader();
  return { port, selected, reader, read: () => reader.read(port, new AbortController().signal), set: (next: typeof list) => { list = next; }, get: () => list };
}

test('the first successful list selects the newest active conversation through the persistence port', async () => {
  const f = fixture();
  f.get().conversations.push(conversation(ConversationIdSchema.parse('00000000-0000-4000-8000-000000000003'), '2026-03-01T00:00:00Z', true));
  assert.equal((await f.read()).selectedConversationId, newer);
  assert.equal(f.get().selectedConversationId, newer);
  assert.deepEqual(f.selected, [newer]);
  await f.read();
  assert.deepEqual(f.selected, [newer]);
  assert.equal(f.get().conversations[0]?.conversationId, older);
});

test('saved selections remain untouched, including an archived selection', async () => {
  const f = fixture();
  f.set({ ...f.get(), selectedConversationId: older, conversations: [conversation(older, '2026-01-01T00:00:00Z', true), ...f.get().conversations.slice(1)] });
  assert.equal((await f.read()).selectedConversationId, older);
  assert.deepEqual(f.selected, []);
});

for (const archivedOnly of [false, true]) {
  test(`${archivedOnly ? 'archived-only' : 'empty'} startup stays empty and later lists do not auto-select`, async () => {
    const f = fixture();
    const original = f.get();
    f.set({ ...original, conversations: archivedOnly ? original.conversations.map(item => ({ ...item, archived: true })) : [] });
    assert.equal((await f.read()).selectedConversationId, null);
    f.set(original);
    assert.equal((await f.read()).selectedConversationId, null);
    assert.deepEqual(f.selected, []);
  });
}

test('later deselection and archive fallback do not trigger another startup selection', async () => {
  const f = fixture();
  await f.read();
  f.set({ ...f.get(), selectedConversationId: null, conversations: f.get().conversations.map(item => ({ ...item, archived: item.conversationId === newer })) });
  assert.equal((await f.read()).selectedConversationId, null);
  assert.deepEqual(f.selected, [newer]);
});

test('a failed or aborted read leaves startup selection available for a successful retry', async () => {
  const f = fixture();
  await assert.rejects(f.reader.read({ ...f.port, async listConversations() { throw new Error('offline'); } }, new AbortController().signal));
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(f.reader.read(f.port, aborted.signal));
  assert.equal((await f.read()).selectedConversationId, newer);
  assert.deepEqual(f.selected, [newer]);
});

test('an explicit user action during the first list prevents automatic selection', async () => {
  const f = fixture();
  const read = f.read();
  f.reader.skip();
  assert.equal((await read).selectedConversationId, null);
  assert.deepEqual(f.selected, []);
});

test('a failed selection is not invented locally or repeated on subsequent polls', async () => {
  const f = fixture();
  let attempts = 0;
  await assert.rejects(f.reader.read({ ...f.port, async selectConversation() { attempts++; throw new Error('disk unavailable'); } }, new AbortController().signal));
  assert.equal((await f.read()).selectedConversationId, null);
  assert.equal(attempts, 1);
  assert.deepEqual(f.selected, []);
});

const missing = ConversationIdSchema.parse('00000000-0000-4000-8000-000000000099');

test('a saved ID absent from the registry selects and persists the newest active conversation', async () => {
  const f = fixture();
  f.set({ ...f.get(), selectedConversationId: missing });
  assert.equal((await f.read()).selectedConversationId, newer);
  assert.deepEqual(f.selected, [newer]);
  assert.equal(f.get().selectedConversationId, newer);
});

for (const archivedOnly of [false, true]) {
  test(`a stale saved ID with an ${archivedOnly ? 'archived-only' : 'empty'} registry stays empty`, async () => {
    const f = fixture();
    f.set({ ...f.get(), selectedConversationId: missing, conversations: archivedOnly ? f.get().conversations.map(item => ({ ...item, archived: true })) : [] });
    assert.equal((await f.read()).selectedConversationId, null);
    assert.deepEqual(f.selected, []);
  });
}
