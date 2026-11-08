import assert from 'node:assert/strict';
import test from 'node:test';
import type { ToolItem } from '@/trace/describe';
import { progressOf, todosOf } from './todos';

const call = (args: ToolItem['arguments']) => ({ arguments: args }) as ToolItem;

test('a todo_write call gives its list once its arguments are whole', () => {
  const todos = [{ content: 'Read the code', status: 'completed' }, { content: 'Fix it', status: 'in_progress' }];
  assert.deepEqual(todosOf(call({ todos })), todos);
  assert.equal(todosOf(call({ todos: [{ content: 'Read' }] })), null, 'a step without a status is not a list yet');
  assert.equal(todosOf(call({})), null);
  assert.equal(todosOf(call(null)), null);
});

test('progress counts what is done and names the step under way, else the next one', () => {
  assert.deepEqual(progressOf([
    { content: 'Read', status: 'completed' }, { content: 'Fix', status: 'in_progress' }, { content: 'Test', status: 'pending' },
  ]), { done: 1, total: 3, current: { content: 'Fix', status: 'in_progress' } });
  assert.deepEqual(progressOf([{ content: 'Read', status: 'completed' }, { content: 'Test', status: 'pending' }]).current, { content: 'Test', status: 'pending' });
  assert.deepEqual(progressOf([]), { done: 0, total: 0, current: undefined });
});
