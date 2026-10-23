import assert from 'node:assert/strict';
import test from 'node:test';
import { movePin } from './conversation-groups';

test('moving a shown pin keeps hidden (archived) pins in their slots', () => {
  const pins = { revision: 1, manualOrder: true as const, conversationIds: ['a', 'x', 'b', 'c'] };
  assert.deepEqual(movePin(pins, ['a', 'b', 'c'], 2, 0), ['c', 'x', 'a', 'b']);
});
