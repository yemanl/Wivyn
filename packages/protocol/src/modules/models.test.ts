import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ComposerValueSchema, inferModelCapabilities, models, skills } from '../index.js';
import assert from 'node:assert/strict';

test('model settings accept keys on the way in and never on the way out', () => {
  const provider = { id: 'example', name: 'Example', baseUrl: 'https://example.com/v1', enabled: true, models: [{ id: 'example', contextWindow: 128_000, maxTokens: 8_192, reasoning: false }] };
  const input = { providers: [{ ...provider, apiKey: 'synthetic-key' }], defaultModel: { provider: 'example', modelId: 'example' }, compaction: { enabled: true, thresholdPercent: 85 } };
  const save = models.methods.save.input;
  assert.ok(save.safeParse(input).success);
  for (const invalid of [
    { ...input, providers: [{ ...provider, baseUrl: 'https://user:password@example.com/v1' }] },
    { ...input, providers: [{ ...provider, baseUrl: 'http://remote.example/v1' }] },
    { ...input, defaultModel: { provider: 'example', modelId: 'missing' } },
    { ...input, arbitrary: true },
  ]) assert.equal(save.safeParse(invalid).success, false);
  const value = { modelSource: 'file', model: { providers: [{ ...provider, configured: true }], defaultModel: { provider: 'example', modelId: 'example' }, compaction: { enabled: true, thresholdPercent: 85 }, configured: true } };
  assert.ok(models.methods.settings.output.safeParse(value).success);
  assert.equal(models.methods.settings.output.safeParse({ ...value, model: { ...value.model, providers: [{ ...provider, configured: true, apiKey: 'synthetic-key' }] } }).success, false);
  assert.equal(skills.methods.read.input.safeParse({ name: '../config' }).success, false);
  assert.equal(inferModelCapabilities('claude-sonnet-4-5').contextWindow, 200_000);
  assert.equal(inferModelCapabilities('deepseek-r1').reasoning, true);
  for (const id of ['gpt-4o', 'openai/gpt-4.1-mini', 'gpt-5', 'claude-sonnet-4-5', 'gemini-2.5-pro', 'qwen2.5-vl-72b', 'o4-mini', 'glm-4.5v']) assert.equal(inferModelCapabilities(id).images, true, id);
  for (const id of ['deepseek-chat', 'deepseek-r1', 'qwen3-coder', 'offline', 'kimi-k2']) assert.equal(inferModelCapabilities(id).images, false, id);
});

test('model probes take strict input and return bounded model lists', () => {
  const input = { provider: 'fixture', baseUrl: 'https://example.com/v1', modelId: '' };
  assert.ok(models.methods.discover.input.safeParse(input).success);
  assert.equal(models.methods.test.input.safeParse(input).success, false, 'a test names a model');
  for (const invalid of [{ ...input, extra: true }, { ...input, baseUrl: 'https://user:password@example.com/v1' }]) assert.equal(models.methods.discover.input.safeParse(invalid).success, false);
  assert.ok(models.methods.discover.output.safeParse(['first']).success);
  assert.equal(models.methods.discover.output.safeParse(Array(257).fill('first')).success, false);
});

test('the composer model choice is strict and bounded, and its value carries no secrets', () => {
  const conversationId = randomUUID();
  const input = { conversationId, provider: 'gateway', modelId: 'second' };
  assert.ok(models.methods.choose.input.safeParse(input).success);
  assert.equal(models.methods.choose.input.safeParse({ ...input, apiKey: 'synthetic' }).success, false);
  assert.equal(models.methods.choose.input.safeParse({ ...input, modelId: '' }).success, false);
  const value = ComposerValueSchema.parse({ conversationId, models: [{ id: 'second', label: 'second', provider: 'gateway', providerName: 'Gateway', contextWindow: 128_000 }], current: 'second', currentProvider: 'gateway', context: null, images: false });
  assert.equal(models.methods.composer.output.safeParse({ ...value, apiKey: 'synthetic' }).success, false);
});
