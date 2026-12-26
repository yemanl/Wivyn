import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ConversationMetadataSchema, TranscriptItemSchema, conversations } from '../../index.js';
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

test('transcript message items accept optional typed backgroundTask source and reject invalid source shapes', () => {
  const requestId = randomUUID();
  const base = { seq: 0, type: 'message' as const, role: 'owner' as const, requestId, live: false, text: 'Hello' };
  const owner = TranscriptItemSchema.parse(base);
  assert.equal(owner.type, 'message');
  assert.equal(owner.source, undefined);

  const report = TranscriptItemSchema.parse({
    ...base,
    source: { kind: 'backgroundTask', taskId: 'task-1', status: 'finished' },
  });
  assert.equal(report.type, 'message');
  assert.deepEqual(report.source, { kind: 'backgroundTask', taskId: 'task-1', status: 'finished' });

  assert.equal(
    TranscriptItemSchema.safeParse({
      ...base,
      source: { kind: 'backgroundTask', taskId: 'task-1', status: 'stopped' },
    }).success,
    false,
  );
  assert.equal(
    TranscriptItemSchema.safeParse({
      ...base,
      source: { kind: 'other', taskId: 'task-1', status: 'finished' },
    }).success,
    false,
  );
  assert.equal(
    TranscriptItemSchema.safeParse({
      ...base,
      source: { kind: 'backgroundTask', taskId: 'task-1', status: 'finished', extra: true },
    }).success,
    false,
  );
});
