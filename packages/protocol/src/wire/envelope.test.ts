import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { byteLength, IMAGE_LIMITS, SubmissionSchema, WIRE_LIMITS } from '../index.js';
import assert from 'node:assert/strict';

// The channel refused every message with a real screenshot: its call limit was smaller than one image.
test('the largest valid message with images fits through the channel', () => {
  const image = { mediaType: 'image/png' as const, data: 'A'.repeat(IMAGE_LIMITS.bytes) };
  const submission = SubmissionSchema.parse({ schemaVersion: 1, requestId: randomUUID(), conversationId: randomUUID(), message: '字'.repeat(4_000), images: Array(IMAGE_LIMITS.count).fill(image) });
  assert.ok(byteLength(submission) <= WIRE_LIMITS.callBytes);
});
