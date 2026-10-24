import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CapabilityRequestSchema, CapabilityReplySchema } from './capabilities.js';

test('private capabilities reject removed file Action operations and replies', () => {
  const envelope = { schemaVersion: 5, id: randomUUID() };
  for (const operation of ['actions_list', 'action_decide', 'action_resume']) {
    assert.equal(CapabilityRequestSchema.safeParse({ ...envelope, operation, input: { conversationId: randomUUID() } }).success, false);
    assert.equal(CapabilityReplySchema.safeParse({ ...envelope, kind: operation, value: [] }).success, false);
  }
  assert.equal(CapabilityRequestSchema.safeParse({ ...envelope, operation: 'activity_attach', input: { conversationId: randomUUID() } }).success, true);
  assert.equal(CapabilityRequestSchema.safeParse({ ...envelope, operation: 'skills_list', input: {} }).success, true);
});
