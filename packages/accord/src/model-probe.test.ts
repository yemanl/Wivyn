import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ModelProbeRequestSchema, validateModelProbeReply } from './model-probe.js';

test('model probes enforce strict input, correlation, operation and bounded replies', () => {
  const request = ModelProbeRequestSchema.parse({ schemaVersion: 19, id: randomUUID(), operation: 'model_discover', input: { provider: 'fixture', baseUrl: 'https://example.com/v1', modelId: '' } });
  const reply = { schemaVersion: 19, id: request.id, kind: 'model_discover', models: ['first'] };
  assert.equal(validateModelProbeReply(reply, request).kind, 'model_discover');
  for (const invalid of [{ ...reply, id: randomUUID() }, { ...reply, apiKey: 'secret' }, { ...reply, models: Array(257).fill('first') }, { schemaVersion: 19, id: request.id, kind: 'model_test' }]) assert.throws(() => validateModelProbeReply(invalid, request));
  for (const invalid of [{ ...request, operation: 'fetch' }, { ...request, extra: true }, { ...request, operation: 'model_test' }, { ...request, input: { ...request.input, baseUrl: 'https://user:password@example.com/v1' } }]) assert.equal(ModelProbeRequestSchema.safeParse(invalid).success, false);
});
