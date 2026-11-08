import assert from 'node:assert/strict';
import test from 'node:test';
import type { TranscriptItem } from '@wivyn/accord';
import type { ToolItem } from '@/trace/describe';
import { childOf, currentOf, stepsOf, taskOf } from './task';

const CHILD = '0b5c4c7e-5a8f-4b55-9a52-1c1f3f0d2c11';
const call = (fields: Partial<ToolItem>) => ({ arguments: {}, details: null, ...fields }) as ToolItem;
const tool = (seq: number, status: ToolItem['status']) => ({ type: 'tool', seq, name: 'read', status }) as TranscriptItem;

test('a task call gives what it asked for once its arguments are whole, and its subagent once started', () => {
  const args = { kind: 'explore', description: 'Find the word counter', prompt: 'Where are words counted?' };
  assert.deepEqual(taskOf(call({ arguments: args })), args);
  assert.equal(taskOf(call({ arguments: { kind: 'explore', description: 'Find' } })), null, 'the prompt is still arriving');
  assert.equal(childOf(call({ arguments: args })), null, 'not started yet');
  assert.deepEqual(childOf(call({ details: { conversationId: CHILD, kind: 'explore' } })), { conversationId: CHILD, kind: 'explore' });
});

test('the steps are the subagent\'s thinking and tools, and the current one is its last call while it works', () => {
  const items = [
    { type: 'message', seq: 0, role: 'owner', text: 'Where?' },
    { type: 'reasoning', seq: 1, text: 'Look in src', live: false },
    tool(2, 'done'),
    tool(3, 'running'),
  ] as TranscriptItem[];
  const steps = stepsOf(items);
  assert.deepEqual(steps.map(step => step.seq), [1, 2, 3]);
  assert.equal(currentOf(steps)?.seq, 3);
  assert.equal(currentOf(steps.slice(0, 2)), undefined, 'nothing is under way once its last call is done');
});
