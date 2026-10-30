import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { ComposerRequestSchema, ComposerValueSchema, DesktopRequestSchema, validateComposerReply } from './index.js';

test('Composer binds strict bounded model operations and replies to the exact conversation', () => {
  const conversationId = randomUUID();
  const request = ComposerRequestSchema.parse({ schemaVersion: 18, id: randomUUID(), operation: 'composer_model', input: { conversationId, provider: 'gateway', modelId: 'second' } });
  assert.ok(DesktopRequestSchema.safeParse(request).success);
  assert.equal(ComposerRequestSchema.safeParse({ ...request, input: { ...request.input, apiKey: 'synthetic' } }).success, false);
  assert.equal(ComposerRequestSchema.safeParse({ ...request, input: { ...request.input, modelId: '' } }).success, false);
  const value = ComposerValueSchema.parse({ conversationId, models: [{ id: 'second', label: 'second', provider: 'gateway', providerName: 'Gateway', contextWindow: 128_000 }], current: 'second', currentProvider: 'gateway', context: null });
  const reply = { schemaVersion: 18, id: request.id, kind: 'composer', value };
  assert.deepEqual(validateComposerReply(reply, request), reply);
  assert.throws(() => validateComposerReply({ ...reply, id: randomUUID() }, request));
  assert.throws(() => validateComposerReply({ ...reply, value: { ...value, conversationId: randomUUID() } }, request));
  assert.throws(() => validateComposerReply({ ...reply, value: { ...value, current: 'first' } }, request));
  assert.throws(() => validateComposerReply({ ...reply, value: { ...value, currentProvider: 'other' } }, request));
  assert.throws(() => validateComposerReply({ ...reply, value: { ...value, apiKey: 'synthetic' } }, request));
});
