import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventSchema, SubmissionSchema } from './index.js';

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

test('ephemeral runtime error envelope roundtrips without promising durability', () => {
  const event = {
    schemaVersion: 1, eventId: 'db697c0f-d1cc-4c1e-9b08-b44b508a4b12',
    requestId: submission.requestId, conversationId: submission.conversationId,
    seq: 0, timestamp: '2026-10-14T00:00:00.000Z', durable: false, type: 'error',
    payload: { code: 'runtime_unavailable', message: 'The agent runtime is not implemented.', retryable: false },
  };
  assert.deepEqual(EventSchema.parse(JSON.parse(JSON.stringify(event))), event);
  for (const invalid of [{ ...event, durable: true }, { ...event, seq: -1 }, { ...event, timestamp: 'today' }, { ...event, payload: { code: 'unknown' } }]) {
    assert.equal(EventSchema.safeParse(invalid).success, false);
  }
});
