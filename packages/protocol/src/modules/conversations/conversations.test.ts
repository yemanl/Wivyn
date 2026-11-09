import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ConversationMetadataSchema, conversations } from '../../index.js';
import assert from 'node:assert/strict';

test('legacy conversation metadata defaults to unbound and project updates remain strict', () => {
  const conversationId = randomUUID();
  const legacy = { conversationId, title: 'Legacy', createdAt: '2026-10-23T00:00:00Z', updatedAt: '2026-10-23T00:00:00Z', archived: false };
  assert.equal(ConversationMetadataSchema.parse(legacy).project, null);
  assert.equal(ConversationMetadataSchema.safeParse({ ...legacy, project: { cwd: '/work/project', branch: null } }).success, true);
  const update = conversations.methods.update.input;
  for (const cwd of ['relative', '', '/work/\u0000broken', '/work/\nline']) assert.equal(update.safeParse({ action: 'project', conversationId, cwd }).success, false);
  for (const cwd of ['/work/project', null]) {
    const input = { action: 'project', conversationId, cwd };
    assert.equal(update.safeParse(input).success, true);
    assert.equal(update.safeParse({ ...input, unexpected: true }).success, false);
  }
});
