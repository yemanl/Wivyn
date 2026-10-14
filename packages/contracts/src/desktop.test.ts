import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { DesktopRequestSchema, DesktopResponseSchema } from './desktop.js';

test('desktop wire strictly validates both directions and preserves submission UUID', () => {
  const request = { schemaVersion: 1, requestId: randomUUID(), type: 'submit', payload: { conversationId: randomUUID(), message: '  中文🙂\nSynthetic input.  ' } };
  assert.equal(DesktopRequestSchema.parse(request).payload.message, '中文🙂\nSynthetic input.');
  assert.equal(DesktopRequestSchema.safeParse({ ...request, extra: true }).success, false);
  assert.equal(DesktopRequestSchema.safeParse({ ...request, payload: { ...request.payload, secret: 'forbidden' } }).success, false);
  assert.equal(DesktopRequestSchema.safeParse({ ...request, requestId: 'invalid' }).success, false);
  assert.equal(DesktopRequestSchema.safeParse({ ...request, schemaVersion: 2 }).success, false);
  assert.equal(DesktopResponseSchema.safeParse({ schemaVersion: 1, requestId: request.requestId, type: 'error', payload: { code: 'internal_error', stack: 'private' } }).success, false);
  assert.equal(DesktopResponseSchema.parse({ schemaVersion: 1, requestId: request.requestId, type: 'shutdown', payload: { closed: true } }).type, 'shutdown');
});
