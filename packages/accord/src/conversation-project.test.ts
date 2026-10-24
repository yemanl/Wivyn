import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ConversationMetadataSchema, ConversationUpdateSchema, DesktopRequestSchema } from './index.js';

test('legacy conversation metadata defaults to unbound and project updates remain strict', () => {
  const conversationId = randomUUID();
  const legacy = { conversationId, title: 'Legacy', createdAt: '2026-10-23T00:00:00Z', updatedAt: '2026-10-23T00:00:00Z', archived: false };
  assert.equal(ConversationMetadataSchema.parse(legacy).project, null);
  assert.equal(ConversationMetadataSchema.safeParse({ ...legacy, project: { cwd: '/work/project', branch: null } }).success, true);
  for (const cwd of ['relative', '', '/work/\u0000broken', '/work/\nline']) {
    assert.equal(ConversationUpdateSchema.safeParse({ action: 'project', conversationId, cwd }).success, false);
  }
  for (const cwd of ['/work/project', null]) {
    const input = { action: 'project', conversationId, cwd };
    assert.equal(DesktopRequestSchema.safeParse({ schemaVersion: 2, id: randomUUID(), operation: 'update', input }).success, true);
    assert.equal(ConversationUpdateSchema.safeParse({ ...input, unexpected: true }).success, false);
  }
});
