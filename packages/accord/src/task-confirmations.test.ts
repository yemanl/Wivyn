import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { TaskConfirmationJournalSchema, ReviewedTaskAdmissionSchema, TaskAdmissionCompareRequestSchema, TaskCustodyRequestSchema, validateTaskAdmissionCompareReply, fitsTaskConfirmation } from './task-confirmations.js';
const input = () => ({ conversationId: randomUUID(), taskId: randomUUID(), requestId: randomUUID(), content: '  Exact 中文 instructions  ', capabilities: [{ id: randomUUID(), label: 'Original label' }], budget: { modelRequests: 2, toolCalls: 3, durationMs: 10000 }, retryOf: null });
test('complete reviewed confirmation: strict fields, normalization, duplicate binding/version checks and escaped UTF-8 budgets', () => {
  const a = ReviewedTaskAdmissionSchema.parse(input()); assert.equal(a.content, 'Exact 中文 instructions');
  assert.equal(ReviewedTaskAdmissionSchema.safeParse({ ...a, nativeId: 1 }).success, false);
  for (const key of ['conversationId', 'taskId', 'requestId'] as const) {
    const b = { ...input(), [key]: a[key] };
    assert.equal(TaskConfirmationJournalSchema.safeParse({ schemaVersion: 1, entries: [a, b] }).success, false);
  }
  assert.equal(TaskConfirmationJournalSchema.safeParse({ schemaVersion: 2, entries: [] }).success, false);
  const big = { ...a, content: '\u0001'.repeat(8000), capabilities: Array.from({ length: 64 }, () => ({ id: randomUUID(), label: '\u0001'.repeat(120) })) };
  assert.equal(fitsTaskConfirmation(big), false);
  assert.equal(TaskConfirmationJournalSchema.safeParse({ schemaVersion: 1, entries: [big] }).success, false);
  assert.equal(TaskAdmissionCompareRequestSchema.safeParse({ schemaVersion: 12, id: randomUUID(), operation: 'task_admission_compare', input: big }).success, false);
});
test('comparison replies bind correlation, expected kind and full ordered review; fixed custody allowlist', () => {
  const request = TaskAdmissionCompareRequestSchema.parse({ schemaVersion: 12, id: randomUUID(), operation: 'task_admission_compare', input: input() });
  const reply = { schemaVersion: 12, id: request.id, kind: 'task_admission_compare', value: { input: request.input, disposition: 'matched' } };
  assert.deepEqual(validateTaskAdmissionCompareReply(reply, request), reply);
  assert.throws(() => validateTaskAdmissionCompareReply({ ...reply, id: randomUUID() }, request));
  assert.throws(() => validateTaskAdmissionCompareReply({ ...reply, value: { ...reply.value, input: { ...request.input, capabilities: [] } } }, request));
  assert.equal(TaskCustodyRequestSchema.safeParse({ schemaVersion: 12, id: randomUUID(), operation: 'execute', input: {} }).success, false);
  assert.equal(TaskCustodyRequestSchema.safeParse({ schemaVersion: 12, id: randomUUID(), operation: 'summaries', input: { extra: 1 } }).success, false);
});
test('Main-only confirmation preflight proof is strict, request-bound and separate from legacy v7 errors', async () => {
  const { TaskCustodyReplySchema, validateTaskConfirmationAdmissionResult } = await import('./task-confirmations.js');
  const a = ReviewedTaskAdmissionSchema.parse(input());
  const value = { input: a, code: 'confirmation_full', admission: 'not_attempted', persisted: false };
  const request = TaskCustodyRequestSchema.parse({ schemaVersion: 12, id: randomUUID(), operation: 'confirm', input: a });
  const reply = TaskCustodyReplySchema.parse({ schemaVersion: 12, id: request.id, kind: 'confirm', value });
  assert.equal(reply.kind, 'confirm'); if (reply.kind === 'confirm') assert.deepEqual(reply.value, value);
  assert.deepEqual(validateTaskConfirmationAdmissionResult(value, a), value);
  const summary = { taskId: a.taskId, conversationId: a.conversationId, requestId: a.requestId, status: 'queued', cancelRequested: false, reason: 'provider_unavailable', preview: a.content, resultId: null, archived: false, attentionClosedAt: null, retryOf: null, createdAt: null, settledAt: null, execution: null };
  assert.deepEqual(validateTaskConfirmationAdmissionResult(summary, a), summary);
  assert.throws(() => validateTaskConfirmationAdmissionResult({ ...summary, requestId: randomUUID() }, a));
  for (const changed of [{ ...value, persisted: true }, { ...value, admission: 'unknown' }, { ...value, extra: true }, { ...value, code: 'confirmation_uncertain' }, { ...value, input: { ...a, taskId: randomUUID() } }]) {
    assert.throws(() => validateTaskConfirmationAdmissionResult(changed, a));
  }
});
