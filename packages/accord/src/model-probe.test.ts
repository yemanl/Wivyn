import { test } from 'node:test';
import assert from 'node:assert/strict';
import { models } from './index.js';

test('model probes take strict input and return bounded model lists', () => {
  const input = { provider: 'fixture', baseUrl: 'https://example.com/v1', modelId: '' };
  assert.ok(models.methods.discover.input.safeParse(input).success);
  assert.equal(models.methods.test.input.safeParse(input).success, false, 'a test names a model');
  for (const invalid of [{ ...input, extra: true }, { ...input, baseUrl: 'https://user:password@example.com/v1' }]) assert.equal(models.methods.discover.input.safeParse(invalid).success, false);
  assert.ok(models.methods.discover.output.safeParse(['first']).success);
  assert.equal(models.methods.discover.output.safeParse(Array(257).fill('first')).success, false);
});
