import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { SettingsRequestSchema, SettingsReplySchema, validateSettingsReply } from './settings.js';

test('settings IPC binds correlation, operation and skill name and rejects secrets in replies', () => {
  const request = SettingsRequestSchema.parse({ schemaVersion: 17, id: randomUUID(), operation: 'settings_model', input: { provider: 'example', baseUrl: 'https://example.com/v1', modelId: 'example', apiKey: 'synthetic-key' } });
  assert.equal(request.operation, 'settings_model');
  if (request.operation !== 'settings_model') throw new Error('wrong request');
  const value = { modelSource: 'file', model: { provider: 'example', baseUrl: 'https://example.com/v1', modelId: 'example', configured: true }, skills: [], vines: [] };
  const reply = { schemaVersion: 17, id: request.id, kind: 'settings', value };
  assert.equal(validateSettingsReply(reply, request).kind, 'settings');
  assert.throws(() => validateSettingsReply({ ...reply, id: randomUUID() }, request));
  assert.equal(SettingsReplySchema.safeParse({ ...reply, value: { ...value, model: { ...value.model, apiKey: 'synthetic-key' } } }).success, false);
  assert.equal(SettingsRequestSchema.safeParse({ ...request, input: { ...request.input, baseUrl: 'https://user:password@example.com/v1' } }).success, false);
  assert.equal(SettingsRequestSchema.safeParse({ ...request, input: { ...request.input, baseUrl: 'http://remote.example/v1' } }).success, false);
  assert.equal(SettingsRequestSchema.safeParse({ ...request, input: { ...request.input, arbitrary: true } }).success, false);
  const skill = SettingsRequestSchema.parse({ schemaVersion: 17, id: randomUUID(), operation: 'settings_skill', input: { name: 'example' } });
  assert.throws(() => validateSettingsReply(reply, skill));
  assert.throws(() => validateSettingsReply({ schemaVersion: 17, id: skill.id, kind: 'skill', value: { name: 'other', description: '', path: '/home/skills/other/SKILL.md' } }, skill));
  assert.equal(SettingsRequestSchema.safeParse({ ...skill, input: { name: '../config' } }).success, false);
});
