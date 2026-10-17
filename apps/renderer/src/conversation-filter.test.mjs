import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONVERSATION_FILTER_LIMIT, filterConversations } from './conversation-filter.ts';

const titles = ['Echo ECHO', '中文😀 [a.*]', 'Duplicate', 'Duplicate', '<img src=x onerror="window.UNTRUSTED=true">', 'İÉß', 'Archived title'];
const entries = titles.map((title, index) => ({ conversationId: `id-${index}`, title, archived: index === 6 }));

test('literal title substring counts entries, preserves order/identities and never mutates metadata', () => {
  const original = structuredClone(entries);
  for (const [query, ids] of [
    ['eChO', [0]], [' \tECHO\n', [0]], ['中文', [1]], ['😀', [1]], ['[a.*]', [1]], ['.*', [1]],
    ['duplicate', [2, 3]], ['<img src=x', [4]], ['archived title', [6]], ['(archived)', []],
    ['i', [2, 3, 4, 6]], ['é', []], ['É', [5]], ['ss', []], ['no match', []],
  ]) {
    const result = filterConversations(entries, query);
    assert.deepEqual(result.map(entry => entry.conversationId), ids.map(index => `id-${index}`), query);
    for (const entry of result) assert.equal(entry, entries.find(item => item.conversationId === entry.conversationId));
  }
  for (const query of ['', ' \t\n']) assert.equal(filterConversations(entries, query), entries);
  assert.deepEqual(entries, original);
  assert.deepEqual(filterConversations([], 'echo'), []);
});

test('100-unit matching supports a full native input, including surrogate pairs', () => {
  assert.equal(CONVERSATION_FILTER_LIMIT, 100);
  const title = '😀'.repeat(50);
  assert.equal(title.length, CONVERSATION_FILTER_LIMIT);
  assert.equal(filterConversations([{ title }], title).length, 1);
  assert.equal(filterConversations([{ title }], '😀'.repeat(49) + 'x').length, 0);
});
