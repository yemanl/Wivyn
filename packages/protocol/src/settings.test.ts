import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skills, inferModelCapabilities, models } from './index.js';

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
