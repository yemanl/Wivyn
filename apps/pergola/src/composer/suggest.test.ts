import assert from 'node:assert/strict';
import test from 'node:test';
import { applySuggestion, moveActive, triggerAt } from './suggest';

test('@ opens the menu where a word starts, with the text up to the caret as the query', () => {
  assert.deepEqual(triggerAt('看看 @src/in', 11, false), { char: '@', query: 'src/in', start: 3, end: 11 });
  assert.deepEqual(triggerAt('@', 1, false), { char: '@', query: '', start: 0, end: 1 });
  assert.deepEqual(triggerAt('看看@notes', 8, false), { char: '@', query: 'notes', start: 2, end: 8 }, 'right after Chinese');
  assert.deepEqual(triggerAt('看看 ＠no', 6, false), { char: '@', query: 'no', start: 3, end: 6 }, 'the full-width ＠ of an input method');
  assert.equal(triggerAt('mail me@example', 15, false), null, 'an email address is no mention');
  assert.equal(triggerAt('@src/a.ts 好', 12, false), null, 'a finished mention followed by a space is closed');
  assert.deepEqual(triggerAt('@src/a.ts', 3, false), { char: '@', query: 'sr', start: 0, end: 9 }, 'the caret inside a word replaces all of it');
});

test('/ opens the menu only at the start of the message', () => {
  assert.deepEqual(triggerAt('/pl', 3, false), { char: '/', query: 'pl', start: 0, end: 3 });
  assert.deepEqual(triggerAt('／', 1, false), { char: '/', query: '', start: 0, end: 1 });
  assert.equal(triggerAt('看看 /usr', 7, false), null);
  assert.equal(triggerAt('/plan now', 9, false), null, 'a command followed by a space is closed');
});

test('while an input method composes, nothing opens the menu', () => {
  assert.equal(triggerAt('@wo', 3, true), null);
  assert.equal(triggerAt('/xian', 5, true), null);
  assert.deepEqual(triggerAt('@我', 2, false), { char: '@', query: '我', start: 0, end: 2 }, 'what it commits does');
});

test('a suggestion replaces the word it was chosen for and puts the caret after it', () => {
  const trigger = triggerAt('看看 @comp 吧', 8, false)!;
  assert.deepEqual(applySuggestion('看看 @comp 吧', trigger, '@src/composer.ts '), { text: '看看 @src/composer.ts  吧', caret: 20 });
  assert.deepEqual(applySuggestion('/pl', triggerAt('/pl', 3, false)!), { text: '', caret: 0 }, 'a command without text removes what was typed');
  assert.equal(moveActive(0, -1, 3), 2);
  assert.equal(moveActive(2, 1, 3), 0);
  assert.equal(moveActive(0, 1, 0), 0);
});
