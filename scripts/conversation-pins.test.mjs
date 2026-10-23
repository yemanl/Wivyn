import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderConversations } from '../apps/renderer/src/conversation-pin-order.ts';
import { filterConversations } from '../apps/renderer/src/conversation-filter.ts';

const list = [
  { conversationId: 'a', title: 'Duplicate', archived: false },
  { conversationId: 'b', title: '中文😀', archived: true },
  { conversationId: 'c', title: 'Duplicate', archived: false },
  { conversationId: 'd', title: 'Last', archived: false },
];
test('pin presentation keeps registry order within both sets regardless of pin time and restores original unpinned placement', () => {
  const before = structuredClone(list);
  for (const [conversationIds, expected] of [
    [[], ['a', 'b', 'c', 'd']], [['d'], ['d', 'a', 'b', 'c']],
    [['d', 'b'], ['b', 'd', 'a', 'c']], [['d', 'b', 'c'], ['b', 'c', 'd', 'a']],
    [['d', 'c'], ['c', 'd', 'a', 'b']], [['c'], ['c', 'a', 'b', 'd']], [[], ['a', 'b', 'c', 'd']],
  ]) {
    const ordered = orderConversations(list, { revision: 1, conversationIds });
    assert.deepEqual(ordered.map(item => item.conversationId), expected);
    for (const item of ordered) assert.equal(item, list.find(original => original.conversationId === item.conversationId));
  }
  assert.deepEqual(orderConversations(list, undefined), list);
  assert.deepEqual(list, before);
});
test('pin indicators never enter title matching; archived and duplicate UUIDs retain title-only counts and ranking', () => {
  const ordered = orderConversations(list, { revision: 2, conversationIds: ['c', 'b'] });
  assert.deepEqual(filterConversations(ordered, ' duplicate ').map(item => item.conversationId), ['c', 'a']);
  assert.deepEqual(filterConversations(ordered, '中文😀'), [list[1]]);
  for (const query of ['Pinned', '(archived)', '.*']) assert.equal(filterConversations(ordered, query).length, 0);
  assert.equal(filterConversations(ordered, '  ').length, list.length);
  assert.equal(list[1].archived, true);
});

test('explicit manual order ranks only pins, preserves registry fallback and reorders filtered slots without touching hidden pins', async () => {
  const { reorderVisiblePins } = await import('../apps/renderer/src/conversation-pin-order.ts');
  assert.deepEqual(orderConversations(list, { revision: 3, conversationIds: ['d', 'b'], manualOrder: true }).map(x => x.conversationId), ['d', 'b', 'a', 'c']);
  const full = ['a', 'b', 'c', 'd'];
  assert.deepEqual(reorderVisiblePins(full, ['a', 'c', 'd'], 'd', 'a'), ['d', 'b', 'a', 'c']);
  assert.deepEqual(full, ['a', 'b', 'c', 'd']);
  for (const [visible, source, target] of [[['a', 'a'], 'a', 'a'], [['a', 'x'], 'a', 'x'], [['a', 'c'], 'a', 'b'], [['a', 'c'], 'a', 'a']]) assert.equal(reorderVisiblePins(full, visible, source, target), null);
});
