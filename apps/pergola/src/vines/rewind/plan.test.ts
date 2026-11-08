import assert from 'node:assert/strict';
import test from 'node:test';
import { ConversationIdSchema } from '@wivyn/accord';
import { outcomeOf, scopeOf, shownPath } from './plan';

const FORK = ConversationIdSchema.parse('0b5c4c7e-5a8f-4b55-9a52-1c1f3f0d2c11');

test('a path inside the project reads relative to it, any other in full', () => {
  assert.equal(shownPath('/work/notes/src/words.ts', '/work/notes'), 'src/words.ts');
  assert.equal(shownPath('/work/notes-old/a.ts', '/work/notes'), '/work/notes-old/a.ts');
  assert.equal(shownPath('/tmp/a.ts', null), '/tmp/a.ts');
});

test('the card says how many turns go and the outcome what was done', () => {
  assert.equal(scopeOf({ turns: 1, files: [], missed: [], incomplete: false }), '撤回这一轮。');
  assert.equal(scopeOf({ turns: 3, files: [], missed: [], incomplete: false }), '撤回这一轮和之后的 2 轮。');
  assert.equal(outcomeOf({ restored: ['/a', '/b'], failed: [], conversationId: FORK }), '恢复了 2 个文件，从这里开了一个新对话。');
  assert.equal(outcomeOf({ restored: [], failed: [], conversationId: FORK }), '从这里开了一个新对话。');
  assert.equal(outcomeOf({ restored: [], failed: [], conversationId: null }), '文件已经是当时的样子。');
});
