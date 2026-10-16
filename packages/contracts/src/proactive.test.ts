import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { RoutineScheduleSchema, RoutineProposalSchema, DEFAULT_EXECUTION_BUDGET, ExecutionBudgetSchema,
  PageInputSchema, ProactiveRequestSchema, ProactiveReplySchema, TaskResultSchema, TaskLifecycleSchema,
  ExecutionRequestSchema, TaskCreateSchema, TaskViewSchema, TaskListSchema } from './index.js';

const uuid = randomUUID;
const definition = () => ({ conversationId: uuid(), title: 'Synthetic', content: 'Read synthetic sources',
  schedule: { kind: 'weekly', zone: 'America/New_York', time: '09:00', weekdays: [1, 3, 5] },
  capabilities: [], budget: DEFAULT_EXECUTION_BUDGET });
test('strict v7 roundtrip, empty pages, unknown fields/errors/version and size rejection', () => {
  const req = { schemaVersion: 7, id: uuid(), operation: 'routine_propose', input: { ...definition(), proposalId: uuid(), routineId: uuid(), expectedRevision: 0 } };
  assert.deepEqual(ProactiveRequestSchema.parse(JSON.parse(JSON.stringify(req))), req);
  const page = { schemaVersion: 7, id: uuid(), kind: 'tasks', value: { items: [], next: null } };
  assert.deepEqual(ProactiveReplySchema.parse(page), page);
  for (const changed of [{ ...req, schemaVersion: 6 }, { ...req, nativeId: 2 }, { ...req, input: { ...req.input, permissions: ['ambient'] } }]) assert.equal(ProactiveRequestSchema.safeParse(changed).success, false);
  assert.equal(ProactiveReplySchema.safeParse({ schemaVersion: 7, id: uuid(), kind: 'error', code: 'raw_exception' }).success, false);
  assert.equal(PageInputSchema.safeParse({ limit: 33 }).success, false);
  assert.equal(PageInputSchema.safeParse({ cursor: 'x'.repeat(513) }).success, false);
  assert.equal(ProactiveReplySchema.safeParse({ ...page, value: { items: [], next: '' } }).success, false);
  assert.equal(RoutineProposalSchema.safeParse({ ...definition(), content: 'x'.repeat(8001), proposalId: uuid(), routineId: uuid(), expectedRevision: 0, digest: 'a'.repeat(64), expiresAt: '2026-10-16T09:00:00.000Z' }).success, false);
});
test('calendar, revisions, authority and execution bounds reject ambiguity', () => {
  for (const weekdays of [[3, 1], [1, 1], [], [0], [8]]) assert.equal(RoutineScheduleSchema.safeParse({ kind: 'weekly', zone: 'UTC', time: '09:00', weekdays }).success, false);
  for (const zone of ['invalid/zone', '+01:00']) assert.equal(RoutineScheduleSchema.safeParse({ kind: 'daily', zone, time: '09:00' }).success, false);
  assert.equal(RoutineScheduleSchema.safeParse({ kind: 'daily', zone: 'UTC', time: '24:00' }).success, false);
  for (const budget of [{ ...DEFAULT_EXECUTION_BUDGET, modelRequests: 33 }, { ...DEFAULT_EXECUTION_BUDGET, toolCalls: -1 }, { ...DEFAULT_EXECUTION_BUDGET, durationMs: 3_600_001 }]) assert.equal(ExecutionBudgetSchema.safeParse(budget).success, false);
  const d = definition();
  const proposal = { ...d, proposalId: uuid(), routineId: uuid(), expectedRevision: 0, digest: 'a'.repeat(64), expiresAt: '2026-10-16T09:00:00.000Z' };
  assert.ok(RoutineProposalSchema.safeParse(proposal).success);
  assert.equal(RoutineProposalSchema.safeParse({ ...proposal, expectedRevision: -1 }).success, false);
  const cap = { id: uuid(), label: 'Read' };
  assert.equal(RoutineProposalSchema.safeParse({ ...proposal, capabilities: [cap, cap] }).success, false);
});
test('legacy unknown metadata is explicit; old v6 task DTO/list contracts remain strict', () => {
  const input = TaskCreateSchema.parse({ taskId: uuid(), conversationId: uuid(), requestId: uuid(), content: '  synthetic  ' });
  const task = { ...input, schemaVersion: 1, status: 'completed', cancelRequested: false, reason: 'none', answer: 'committed' };
  assert.ok(TaskViewSchema.safeParse(task).success);
  assert.ok(ExecutionRequestSchema.safeParse({ schemaVersion: 6, id: uuid(), operation: 'task_get', input: { taskId: input.taskId, conversationId: input.conversationId } }).success);
  assert.equal(TaskListSchema.safeParse(Array.from({ length: 65 }, () => task)).success, false);
  const result = { resultId: uuid(), taskId: input.taskId, conversationId: input.conversationId, requestId: input.requestId, routineId: null, occurrenceId: null, answer: 'committed', committedAt: null, sources: [], sourcesKnown: false };
  assert.deepEqual(TaskResultSchema.parse(result), result);
  assert.equal(TaskResultSchema.safeParse({ ...result, sources: [{ kind: 'action', proposalId: uuid() }] }).success, false);
  assert.ok(TaskLifecycleSchema.safeParse({ task, resultId: result.resultId, archived: false, attentionClosedAt: null, retryOf: null, createdAt: null, settledAt: null, execution: null }).success);
});

test('all allowlisted v7 operations roundtrip; invalid replies cannot be accepted as a different correlation', () => {
  const binding = { taskId: uuid(), conversationId: uuid() };
  const control = { routineId: uuid(), expectedRevision: 1, requestId: uuid() };
  const operations: [string, unknown][] = [
    ['routine_propose', { ...definition(), proposalId: uuid(), routineId: uuid(), expectedRevision: 0 }],
    ['routine_confirm', { proposalId: uuid(), expectedRevision: 0, digest: 'b'.repeat(64) }],
    ...['routine_pause', 'routine_resume', 'routine_end', 'routine_run_now'].map(op => [op, control] as [string, unknown]),
    ['routine_page', { limit: 16 }], ['occurrence_page', { routineId: uuid(), limit: 16 }],
    ['task_admit', { ...binding, requestId: uuid(), content: 'synthetic', budget: DEFAULT_EXECUTION_BUDGET, retryOf: null }],
    ['task_page', { conversationId: binding.conversationId, limit: 16, archived: false }],
    ['task_detail', binding], ['task_archive', { ...binding, archived: true }],
    ['task_close_attention', { ...binding, requestId: uuid() }], ['result_get', { resultId: uuid() }],
    ['result_reference', { resultId: uuid(), conversationId: uuid(), requestId: uuid() }],
    ['inbox_page', { limit: 16, hidden: false }], ['inbox_decide', { itemId: uuid(), read: true, hidden: false }],
    ['resident_get', {}], ['resident_set', { enabled: true, notifications: false }],
  ];
  for (const [operation, input] of operations) {
    const request = { schemaVersion: 7, id: uuid(), operation, input };
    assert.deepEqual(ProactiveRequestSchema.parse(JSON.parse(JSON.stringify(request))), request);
    assert.equal(ProactiveRequestSchema.safeParse({ ...request, input: { ...(input as object), nativeId: 1 } }).success, false);
  }
  const pending = new Map<string, string>([[uuid(), 'routines'], [uuid(), 'tasks']]);
  // IPC correlation is D-owned. A schema-valid reply still has to match ID AND expected kind.
  const accepts = (raw: unknown) => { const parsed = ProactiveReplySchema.safeParse(raw); return parsed.success && pending.get(parsed.data.id) === parsed.data.kind; };
  const [first, second] = [...pending.keys()];
  assert.equal(accepts({ schemaVersion: 7, id: first, kind: 'tasks', value: { items: [], next: null } }), false);
  assert.equal(accepts({ schemaVersion: 7, id: second, kind: 'tasks', value: { items: [], next: null } }), true);
  assert.equal(accepts({ schemaVersion: 7, id: uuid(), kind: 'routines', value: { items: [], next: null } }), false);
});
