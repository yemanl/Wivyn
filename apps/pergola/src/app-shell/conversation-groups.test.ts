import assert from 'node:assert/strict';
import test from 'node:test';
import { groupByProject, groupConversations, movePin } from './conversation-groups';
import { ConversationMetadataSchema } from '@wivyn/accord';

test('project groups separate equal basenames, preserve recency and keep pins and archives independent', () => {
  const chat = (n: number, cwd: string | null, archived = false) => ConversationMetadataSchema.parse({
    conversationId: `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`, title: String(n),
    createdAt: '2026-10-23T00:00:00Z', updatedAt: `2026-10-23T00:00:0${n}Z`, archived,
    project: cwd ? { cwd, branch: null } : null,
  });
  const chats = [chat(1, '/a/project'), chat(2, '/b/project'), chat(3, null), chat(4, '/a/project'), chat(5, '/a/project', true)];
  const groups = groupConversations(chats, { revision: 1, conversationIds: [chats[0]!.conversationId] });
  assert.deepEqual(groups.pinned.map(c => c.title), ['1']);
  assert.deepEqual(groups.archived.map(c => c.title), ['5']);
  assert.deepEqual(groupByProject(groups.recent).map(g => [g.key, g.label, g.items.map(c => c.title)]), [
    ['/a/project', 'project', ['4']], ['/b/project', 'project', ['2']], ['daily', '日常', ['3']],
  ]);
  assert.equal(groupByProject(chats)[0]?.items.length, 2);
});

test('moving a shown pin keeps hidden (archived) pins in their slots', () => {
  const pins = { revision: 1, manualOrder: true as const, conversationIds: ['a', 'x', 'b', 'c'] };
  assert.deepEqual(movePin(pins, ['a', 'b', 'c'], 2, 0), ['c', 'x', 'a', 'b']);
});
