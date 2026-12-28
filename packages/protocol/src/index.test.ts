import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BriefingSchema,
  CallSchema,
  FILE_ATTACHMENT_LIMITS,
  IMAGE_LIMITS,
  McpServerSchema,
  McpServerStatusSchema,
  ReplySchema,
  SnapshotSchema,
  SubmissionSchema,
  conversations,
} from './index.js';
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

test('a message carries images and attached file paths, including attachment-only sends', () => {
  const image = { mediaType: 'image/png', data: 'iVBORw0KGgo=' };
  assert.ok(SubmissionSchema.safeParse({ ...submission, images: [image] }).success);
  assert.ok(SubmissionSchema.safeParse({ ...submission, message: ' ', images: [image] }).success);
  assert.ok(SubmissionSchema.safeParse({ ...submission, message: '', files: ['docs/中文 笔记.md', '/tmp/外部 文件.txt'] }).success);
  for (const images of [[], Array(IMAGE_LIMITS.count + 1).fill(image), [{ ...image, mediaType: 'image/bmp' }], [{ ...image, data: 'not base64!' }],
    [{ ...image, data: 'A'.repeat(IMAGE_LIMITS.bytes + 4) }], [{ ...image, name: 'shot.png' }]]) {
    assert.equal(SubmissionSchema.safeParse({ ...submission, images }).success, false);
  }
  for (const files of [[], [' '], ['bad\x00path.txt'], ['a\nb.txt'], ['x'.repeat(FILE_ATTACHMENT_LIMITS.path + 1)], Array(FILE_ATTACHMENT_LIMITS.count + 1).fill('a.txt')]) {
    assert.equal(SubmissionSchema.safeParse({ ...submission, files }).success, false);
  }
});

test('snapshot distinguishes committed outcomes and ephemeral observations', () => {
  const snapshot = { schemaVersion: 2, conversationId: submission.conversationId,
    turns: [{ requestId: submission.requestId, message: submission.message, status: 'answered' }],
    queued: [],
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

test('the channel envelope bounds names and carries failures only as codes', () => {
  const call = { id: submission.requestId, module: 'conversations', method: 'submit', input: submission };
  assert.deepEqual(CallSchema.parse(call), call);
  for (const invalid of [{ ...call, module: 'Conversations' }, { ...call, module: '../x' }, { ...call, method: 'sub-mit' }, { ...call, method: '__proto__' }, { ...call, id: 'bad' }, { ...call, secret: 'unexpected' }]) {
    assert.equal(CallSchema.safeParse(invalid).success, false);
  }
  const reply = { id: submission.requestId, ok: false, code: 'runtime_unavailable' };
  assert.deepEqual(ReplySchema.parse(reply), reply);
  assert.equal(ReplySchema.safeParse({ ...reply, code: 'private SDK detail' }).success, false);
  assert.equal(ReplySchema.safeParse({ ...reply, stack: 'private stack' }).success, false);
});

test('conversation methods are scoped and strict and transcript pages are bounded', () => {
  const { methods } = conversations;
  const conversationId = submission.conversationId;
  assert.ok(methods.list.input.safeParse({}).success);
  assert.equal(methods.list.input.safeParse({ nativeId: 1 }).success, false);
  assert.ok(methods.update.input.safeParse({ action: 'rename', conversationId, title: '  Title  ' }).success);
  assert.equal(methods.update.input.safeParse({ action: 'rename', conversationId, title: ' ' }).success, false);
  assert.equal(methods.update.input.safeParse({ action: 'archive', conversationId, archived: true, delete: true }).success, false);
  assert.ok(methods.snapshot.input.safeParse({ conversationId, page: { before: 10, limit: 200 } }).success);
  for (const page of [{ limit: 201 }, { before: -1 }, { cursor: 'x' }]) assert.equal(methods.snapshot.input.safeParse({ conversationId, page }).success, false);
  assert.equal(methods.snapshot.input.safeParse({ conversationId: 'unknown' }).success, false);
});

test('McpServerSchema enforces six-state connector health contract and rejects legacy fields', () => {
  for (const status of ['connected', 'connecting', 'needs_auth', 'degraded', 'disconnected', 'error'] as const) {
    assert.equal(McpServerStatusSchema.parse(status), status);
    const parsed = McpServerSchema.parse({
      name: 'linear',
      description: 'Linear workspace',
      status,
      transport: 'http',
      toolCount: status === 'connected' ? 12 : 0,
      schemaVersion: status === 'connected' ? '0123456789abcdef' : null,
      lastCheckedAt: '2026-12-29T00:00:00.000Z',
      lastLatencyMs: 42,
      lastError: status === 'error' ? 'connection refused' : null,
      authHint: status === 'needs_auth' ? 'Missing environment variable(s): LINEAR_API_KEY' : null,
    });
    assert.equal(parsed.status, status);
  }
  assert.equal(McpServerStatusSchema.safeParse('failed').success, false);
  assert.equal(
    McpServerSchema.safeParse({
      name: 'legacy',
      description: '',
      status: 'connected',
      tools: 2,
    }).success,
    false,
  );
});

test('BriefingSchema carries connectorHealth issues and connectorIssueCount', () => {
  const briefing = BriefingSchema.parse({
    id: 'b-1',
    kind: 'on_demand',
    slotKey: null,
    windowStartAt: '2026-12-29T00:00:00.000Z',
    windowEndAt: '2026-12-29T01:00:00.000Z',
    outcome: 'delivered',
    digestItemCount: 0,
    taskChangeCount: 0,
    routineChangeCount: 0,
    memoryChangeCount: 0,
    connectorIssueCount: 1,
    fingerprint: 'abc123',
    sections: {
      digestItems: [],
      taskChanges: [],
      routineRuns: [],
      routineDeactivations: [],
      workstreams: [],
      memoryFacts: [],
      connectorHealth: [
        {
          name: 'billing',
          status: 'needs_auth',
          toolCount: 0,
          lastError: 'Missing required credentials (${BILLING_KEY})',
          authHint: 'Missing environment variable(s): BILLING_KEY',
          lastCheckedAt: '2026-12-29T00:30:00.000Z',
        },
      ],
      noiseCounters: {
        silentRoutineRuns: 0,
        skippedRoutineRuns: 0,
        droppedEventDecisions: 0,
        activeTasksUnchanged: 0,
      },
    },
    renderedText: '# Briefing\n\n## Connectors\n- [needs_auth] billing — Missing environment variable(s): BILLING_KEY',
    deliveryChannels: ['desktop'],
    createdAt: '2026-12-29T01:00:00.000Z',
  });
  assert.equal(briefing.connectorIssueCount, 1);
  assert.equal(briefing.sections?.connectorHealth[0]?.status, 'needs_auth');
});
