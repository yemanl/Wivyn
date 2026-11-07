import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DesktopSubmitResultSchema, PendingJournalSchema, DesktopRequestSchema, DesktopReplySchema, SnapshotSchema, SubmissionSchema } from './index.js';

const submission = {
  schemaVersion: 1,
  requestId: '0e186b8c-b4e1-46f7-a64d-b47b6f06c311',
  conversationId: '487bda53-a98d-46ad-8207-1cc820ea8063',
  message: 'Hello Wivyn',
};

test('submission survives JSON roundtrip and rejects malformed inputs', () => {
  assert.deepEqual(SubmissionSchema.parse(JSON.parse(JSON.stringify(submission))), submission);
  for (const invalid of [{ ...submission, requestId: 'bad' }, { ...submission, message: ' ' }, { ...submission, message: 'x'.repeat(4001) }, { ...submission, secret: 'unexpected' }, { ...submission, schemaVersion: 2 }]) {
    assert.equal(SubmissionSchema.safeParse(invalid).success, false);
  }
});

test('snapshot distinguishes committed outcomes and ephemeral observations', () => {
  const snapshot = { schemaVersion: 2, conversationId: submission.conversationId,
    turns: [{ requestId: submission.requestId, message: submission.message, status: 'answered' }],
    items: [
      { seq: 0, type: 'message', role: 'owner', requestId: submission.requestId, live: false, text: submission.message },
      { seq: 1, type: 'tool', requestId: submission.requestId, live: false, callId: 'call_1', name: 'edit', arguments: { path: 'a.txt' }, status: 'done', output: 'ok', truncated: false, details: { diff: '+a' }, contentType: 'diff' },
      { seq: 2, type: 'message', role: 'wivyn', requestId: submission.requestId, live: true, text: 'Hel' },
    ],
    page: { before: null },
    progress: { durable: false, observedAt: '2026-10-14T00:00:00.000Z', agent: 'ready', state: 'idle' } };
  assert.deepEqual(SnapshotSchema.parse(JSON.parse(JSON.stringify(snapshot))), snapshot);
  assert.equal(SnapshotSchema.safeParse({ ...snapshot, progress: { ...snapshot.progress, durable: true } }).success, false);
  assert.equal(SnapshotSchema.safeParse({ ...snapshot, schemaVersion: 1 }).success, false);
  assert.equal(SnapshotSchema.safeParse({ ...snapshot, items: [{ ...snapshot.items[1], contentType: 'html' }] }).success, false);
  assert.equal(SnapshotSchema.safeParse({ ...snapshot, token: 'unexpected' }).success, false);
});

test('private desktop IPC rejects arbitrary operations, unknown fields and raw runtime errors', () => {
  const request = { schemaVersion: 1, id: submission.requestId, operation: 'submit', input: submission };
  assert.deepEqual(DesktopRequestSchema.parse(request), request);
  for (const invalid of [{ ...request, operation: 'shell' }, { ...request, schemaVersion: 2 }, { ...request, secret: 'unexpected' }, { ...request, input: { ...submission, message: '' } }]) {
    assert.equal(DesktopRequestSchema.safeParse(invalid).success, false);
  }
  const reply = { schemaVersion: 1, id: submission.requestId, kind: 'error', code: 'runtime_unavailable' };
  assert.deepEqual(DesktopReplySchema.parse(reply), reply);
  assert.equal(DesktopReplySchema.safeParse({ ...reply, code: 'private SDK detail' }).success, false);
  assert.equal(DesktopReplySchema.safeParse({ ...reply, stack: 'private stack' }).success, false);
});

test('v2 conversation IPC is scoped and strict; transcript pages are bounded and the v1 root snapshot is gone', () => {
  const base = { schemaVersion: 2, id: submission.requestId };
  for (const request of [{ ...base, operation: 'list' }, { ...base, operation: 'create', conversationId: submission.conversationId }, { ...base, operation: 'snapshot', conversationId: submission.conversationId }, { ...base, operation: 'update', input: { action: 'rename', conversationId: submission.conversationId, title: '  Title  ' } }, { ...base, operation: 'update', input: { action: 'archive', conversationId: submission.conversationId, archived: false } }]) assert.equal(DesktopRequestSchema.safeParse(request).success, true);
  for (const request of [{ ...base, operation: 'snapshot' }, { ...base, operation: 'snapshot', conversationId: 'unknown' }, { ...base, operation: 'list', nativeId: 1 }, { ...base, operation: 'update', input: { action: 'rename', conversationId: submission.conversationId, title: ' ' } }, { ...base, operation: 'update', input: { action: 'archive', conversationId: submission.conversationId, archived: true, delete: true } }]) assert.equal(DesktopRequestSchema.safeParse(request).success, false);
  const snapshot = { ...base, operation: 'snapshot', conversationId: submission.conversationId };
  assert.equal(DesktopRequestSchema.safeParse({ ...snapshot, page: { before: 10, limit: 200 } }).success, true);
  for (const page of [{ limit: 201 }, { before: -1 }, { cursor: 'x' }]) assert.equal(DesktopRequestSchema.safeParse({ ...snapshot, page }).success, false);
  assert.equal(DesktopRequestSchema.safeParse({ schemaVersion: 1, id: submission.requestId, operation: 'snapshot' }).success, false);
});


test('journal capacity and pre-admission rejection are strict and truthful', () => {
  const submissions = Array.from({ length: 64 }, (_, i) => ({ ...submission, conversationId: `487bda53-a98d-46ad-8207-${i.toString().padStart(12, '0')}` }));
  assert.equal(PendingJournalSchema.safeParse({ schemaVersion: 2, submissions }).success, true);
  assert.equal(PendingJournalSchema.safeParse({ schemaVersion: 2, submissions: [...submissions, submission] }).success, false);
  const rejection = { schemaVersion: 1, code: 'pending_journal_full', admission: 'not_attempted', persisted: false };
  assert.deepEqual(DesktopSubmitResultSchema.parse(rejection), rejection);
  for (const invalid of [{ ...rejection, persisted: true }, { ...rejection, admission: 'unknown' }, { ...rejection, code: 'filesystem_error' }, { ...rejection, detail: 'private' }]) assert.equal(DesktopSubmitResultSchema.safeParse(invalid).success, false);
});
