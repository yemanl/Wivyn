import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  ActivityProjectionSchema,
  AnswerStageSchema,
  ConversationMetadataSchema,
  InputProvenanceSchema,
  MessageSourceSchema,
  QueuedInputSchema,
  SubmissionSchema,
  TranscriptItemSchema,
  TurnSchema,
  conversations,
} from '../../index.js';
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

test('queued inputs, turns, and activity projections accept additive source and activeRequestId fields', () => {
  const requestId = randomUUID();
  const source = { kind: 'backgroundTask' as const, taskId: 'task-2', status: 'failed' as const };

  assert.equal(QueuedInputSchema.parse({ requestId, message: 'hi', mode: 'followUp' }).source, undefined);
  assert.deepEqual(
    QueuedInputSchema.parse({ requestId, message: 'report', mode: 'followUp', source }).source,
    source,
  );

  assert.equal(TurnSchema.parse({ requestId, message: 'hi', status: 'failed' }).source, undefined);
  assert.equal(TurnSchema.parse({ requestId, message: 'hi', status: 'failed' }).placed, undefined);
  assert.equal(TurnSchema.parse({ requestId, message: 'hi', status: 'pending', placed: false }).placed, false);
  assert.equal(TurnSchema.parse({ requestId, message: 'hi', status: 'answered', placed: true }).placed, true);
  assert.deepEqual(
    TurnSchema.parse({ requestId, message: 'report', status: 'failed', placed: true, source }).source,
    source,
  );

  const baseActivity = {
    status: 'running' as const,
    provisional: { text: 'working', truncated: false },
    tools: [],
    requests: [{ requestId, status: 'pending' as const }],
    windowed: false,
  };
  assert.equal(ActivityProjectionSchema.parse(baseActivity).activeRequestId, undefined);
  assert.equal(
    ActivityProjectionSchema.parse({ ...baseActivity, activeRequestId: requestId }).activeRequestId,
    requestId,
  );
  assert.equal(
    ActivityProjectionSchema.safeParse({ ...baseActivity, activeRequestId: 'not-a-uuid' }).success,
    false,
  );
});

test('InputProvenanceSchema, AnswerStageSchema, and additive provenance/answer fields validate strictly while keeping MessageSource and SubmissionSchema unchanged', () => {
  const requestId = randomUUID();
  const conversationId = randomUUID();

  // MessageSource remains strictly backgroundTask-only.
  assert.equal(
    MessageSourceSchema.safeParse({ kind: 'backgroundTask', taskId: 'bg-1', status: 'finished' }).success,
    true,
  );
  assert.equal(
    MessageSourceSchema.safeParse({ kind: 'routine', automationId: 'a1', runId: 'r1', name: 'Daily' }).success,
    false,
  );

  // SubmissionSchema does not allow clients to set provenance or origin.
  assert.equal(
    SubmissionSchema.safeParse({
      schemaVersion: 1,
      requestId,
      conversationId,
      message: 'Hello',
      provenance: { kind: 'routine', automationId: 'a1', runId: 'r1', name: 'Daily' },
    }).success,
    false,
  );

  // InputProvenance supports backgroundTask, routine, and pulse; rejects internalFeedback or unknown kinds.
  const bg = InputProvenanceSchema.parse({ kind: 'backgroundTask', taskId: 'bg-1', status: 'failed' });
  const routine = InputProvenanceSchema.parse({
    kind: 'routine',
    automationId: 'auto-1',
    runId: 'run-1',
    name: 'Morning Check',
  });
  const pulse = InputProvenanceSchema.parse({ kind: 'pulse' });
  assert.equal(bg.kind, 'backgroundTask');
  assert.equal(routine.kind, 'routine');
  assert.equal(pulse.kind, 'pulse');
  assert.equal(InputProvenanceSchema.safeParse({ kind: 'internalFeedback' }).success, false);
  assert.equal(InputProvenanceSchema.safeParse({ kind: 'owner' }).success, false);
  assert.equal(
    InputProvenanceSchema.safeParse({ kind: 'routine', automationId: 'a1', runId: 'r1', name: '' }).success,
    false,
  );
  assert.equal(
    InputProvenanceSchema.safeParse({ kind: 'pulse', extra: true }).success,
    false,
  );

  // AnswerStage accepts candidate and final only.
  assert.equal(AnswerStageSchema.parse('candidate'), 'candidate');
  assert.equal(AnswerStageSchema.parse('final'), 'final');
  assert.equal(AnswerStageSchema.safeParse('progress').success, false);

  // TranscriptItem message carries optional provenance and answer; omitted by default.
  const msg = TranscriptItemSchema.parse({
    seq: 1,
    type: 'message',
    role: 'wivyn',
    requestId,
    live: false,
    text: 'Final answer.',
    answer: 'final',
  });
  assert.equal(msg.type, 'message');
  assert.equal(msg.answer, 'final');
  assert.equal(msg.provenance, undefined);

  const routineMsg = TranscriptItemSchema.parse({
    seq: 0,
    type: 'message',
    role: 'owner',
    requestId,
    live: false,
    text: 'Run daily check',
    provenance: routine,
  });
  assert.equal(routineMsg.type, 'message');
  assert.equal(routineMsg.source, undefined);
  assert.deepEqual(routineMsg.provenance, routine);

  // Turn and QueuedInput accept optional provenance.
  const turn = TurnSchema.parse({
    requestId,
    message: 'Run daily check',
    status: 'answered',
    placed: true,
    provenance: routine,
  });
  assert.deepEqual(turn.provenance, routine);
  assert.equal(turn.source, undefined);

  const queued = QueuedInputSchema.parse({
    requestId,
    message: 'Run daily check',
    mode: 'followUp',
    provenance: routine,
  });
  assert.deepEqual(queued.provenance, routine);
  assert.equal(queued.source, undefined);
});
