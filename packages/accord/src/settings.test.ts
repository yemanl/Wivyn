import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { SettingsRequestSchema, SettingsReplySchema, inferModelCapabilities, validateSettingsReply } from './settings.js';

test('settings IPC binds correlation, operation and skill name and rejects secrets in replies', () => {
  const provider = { id: 'example', name: 'Example', baseUrl: 'https://example.com/v1', enabled: true, models: [{ id: 'example', contextWindow: 128_000, maxTokens: 8_192, reasoning: false }] };
  const request = SettingsRequestSchema.parse({
    schemaVersion: 17, id: randomUUID(), operation: 'settings_model',
    input: { providers: [{ ...provider, apiKey: 'synthetic-key' }], defaultModel: { provider: 'example', modelId: 'example' }, compaction: { enabled: true, thresholdPercent: 85 } },
  });
  assert.equal(request.operation, 'settings_model');
  if (request.operation !== 'settings_model') throw new Error('wrong request');
  const value = {
    modelSource: 'file' as const,
    model: { providers: [{ ...provider, configured: true }], defaultModel: { provider: 'example', modelId: 'example' }, compaction: { enabled: true, thresholdPercent: 85 as const }, configured: true },
    skills: [], vines: [],
  };
  const reply = { schemaVersion: 17, id: request.id, kind: 'settings', value };
  assert.equal(validateSettingsReply(reply, request).kind, 'settings');
  assert.throws(() => validateSettingsReply({ ...reply, id: randomUUID() }, request));
  assert.equal(SettingsReplySchema.safeParse({ ...reply, value: { ...value, model: { ...value.model, providers: [{ ...provider, configured: true, apiKey: 'synthetic-key' }] } } }).success, false);
  assert.equal(SettingsRequestSchema.safeParse({ ...request, input: { ...request.input, providers: [{ ...provider, baseUrl: 'https://user:password@example.com/v1' }] } }).success, false);
  assert.equal(SettingsRequestSchema.safeParse({ ...request, input: { ...request.input, providers: [{ ...provider, baseUrl: 'http://remote.example/v1' }] } }).success, false);
  assert.equal(SettingsRequestSchema.safeParse({ ...request, input: { ...request.input, defaultModel: { provider: 'example', modelId: 'missing' } } }).success, false);
  assert.equal(SettingsRequestSchema.safeParse({ ...request, input: { ...request.input, arbitrary: true } }).success, false);
  const skill = SettingsRequestSchema.parse({ schemaVersion: 17, id: randomUUID(), operation: 'settings_skill', input: { name: 'example' } });
  assert.throws(() => validateSettingsReply(reply, skill));
  assert.throws(() => validateSettingsReply({ schemaVersion: 17, id: skill.id, kind: 'skill', value: { name: 'other', description: '', path: '/home/skills/other/SKILL.md' } }, skill));
  assert.equal(SettingsRequestSchema.safeParse({ ...skill, input: { name: '../config' } }).success, false);
  assert.equal(inferModelCapabilities('claude-sonnet-4-5').contextWindow, 200_000);
  assert.equal(inferModelCapabilities('deepseek-r1').reasoning, true);
});
