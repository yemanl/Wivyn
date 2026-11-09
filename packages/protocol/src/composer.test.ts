import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { ComposerValueSchema, models } from './index.js';

test('the composer model choice is strict and bounded, and its value carries no secrets', () => {
  const conversationId = randomUUID();
  const input = { conversationId, provider: 'gateway', modelId: 'second' };
  assert.ok(models.methods.choose.input.safeParse(input).success);
  assert.equal(models.methods.choose.input.safeParse({ ...input, apiKey: 'synthetic' }).success, false);
  assert.equal(models.methods.choose.input.safeParse({ ...input, modelId: '' }).success, false);
  const value = ComposerValueSchema.parse({ conversationId, models: [{ id: 'second', label: 'second', provider: 'gateway', providerName: 'Gateway', contextWindow: 128_000 }], current: 'second', currentProvider: 'gateway', context: null, images: false });
  assert.equal(models.methods.composer.output.safeParse({ ...value, apiKey: 'synthetic' }).success, false);
});
