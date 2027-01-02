import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ComposerValueSchema, inferModelCapabilities, mcp, models, skills, web } from '../index.js';
import assert from 'node:assert/strict';

test('model settings accept keys on the way in and never on the way out', () => {
  const gateway = { name: 'Magpie', baseUrl: 'http://127.0.0.1:3425/v1', models: [{ id: 'example', contextWindow: 128_000, maxTokens: 8_192, reasoning: false }] };
  const input = { gateway: { ...gateway, apiKey: 'synthetic-key' }, defaultModel: 'example', compaction: { enabled: true, thresholdPercent: 85 } };
  const save = models.methods.save.input;
  assert.ok(save.safeParse(input).success);
  assert.ok(save.safeParse({ ...input, gateway }).success, 'local gateway allows omitting apiKey');
  for (const invalid of [
    { ...input, gateway: { ...gateway, baseUrl: 'https://user:password@example.com/v1' } },
    { ...input, gateway: { ...gateway, baseUrl: 'http://remote.example/v1' } },
    { ...input, defaultModel: 'missing' },
    { ...input, arbitrary: true },
  ]) assert.equal(save.safeParse(invalid).success, false);
  const value = { modelSource: 'file', model: { gateway: { ...gateway, api: 'openai-completions', configured: true, hasKey: true }, defaultModel: 'example', compaction: { enabled: true, thresholdPercent: 85 }, configured: true } };
  assert.ok(models.methods.settings.output.safeParse(value).success);
  assert.equal(models.methods.settings.output.safeParse({ ...value, model: { ...value.model, gateway: { ...value.model.gateway, apiKey: 'synthetic-key' } } }).success, false);
  assert.equal(skills.methods.read.input.safeParse({ name: '../config' }).success, false);
  assert.equal(inferModelCapabilities('claude-sonnet-4-5').contextWindow, 200_000);
  assert.equal(inferModelCapabilities('deepseek-r1').reasoning, true);
  for (const id of ['gpt-4o', 'openai/gpt-4.1-mini', 'gpt-5', 'claude-sonnet-4-5', 'gemini-2.5-pro', 'qwen2.5-vl-72b', 'o4-mini', 'glm-4.5v']) assert.equal(inferModelCapabilities(id).images, true, id);
  for (const id of ['deepseek-chat', 'deepseek-r1', 'qwen3-coder', 'offline', 'kimi-k2']) assert.equal(inferModelCapabilities(id).images, false, id);
});

test('model probes take strict input and return bounded gateway model lists', () => {
  const input = { baseUrl: 'https://example.com/v1', modelId: '' };
  assert.ok(models.methods.sync.input.safeParse(input).success);
  assert.equal(models.methods.test.input.safeParse(input).success, false, 'a test names a model');
  for (const invalid of [{ ...input, extra: true }, { ...input, baseUrl: 'https://user:password@example.com/v1' }]) assert.equal(models.methods.sync.input.safeParse(invalid).success, false);
  assert.ok(models.methods.sync.output.safeParse([{ id: 'first', contextWindow: 128_000, maxTokens: 8_192, reasoning: false, images: false }]).success);
  assert.equal(models.methods.sync.output.safeParse(Array(257).fill({ id: 'first', contextWindow: 128_000, maxTokens: 8_192, reasoning: false, images: false })).success, false);
});

test('the composer model choice is strict and bounded, and its value carries no secrets', () => {
  const conversationId = randomUUID();
  const input = { conversationId, modelId: 'second' };
  assert.ok(models.methods.choose.input.safeParse(input).success);
  assert.equal(models.methods.choose.input.safeParse({ ...input, apiKey: 'synthetic' }).success, false);
  assert.equal(models.methods.choose.input.safeParse({ ...input, modelId: '' }).success, false);
  const value = ComposerValueSchema.parse({ conversationId, models: [{ id: 'second', label: 'second', provider: 'wivyn-gateway', providerName: 'Magpie', contextWindow: 128_000, reasoning: true }], current: 'second', currentProvider: 'wivyn-gateway', thinking: 'high', context: null, images: false });
  assert.equal(models.methods.composer.output.safeParse({ ...value, apiKey: 'synthetic' }).success, false);
  assert.ok(models.methods.thinking.input.safeParse({ conversationId, thinking: 'max' }).success);
  assert.equal(models.methods.thinking.input.safeParse({ conversationId, thinking: 'extreme' }).success, false);
});

test('mcp and web contracts enforce strict bounds and never return web API keys', () => {
  assert.ok(mcp.methods.save.input.safeParse({ json: '{"fixture":{"command":"node"}}' }).success);
  assert.equal(mcp.methods.remove.input.safeParse({ name: '../bad' }).success, false);
  assert.ok(mcp.methods.remove.input.safeParse({ name: '测试服务' }).success);
  assert.ok(web.methods.save.input.safeParse({ provider: 'brave', apiKey: 'synthetic-key' }).success);
  assert.equal(web.methods.save.input.safeParse({ provider: 'searxng' }).success, false, 'searxng requires baseUrl');
  assert.equal(web.methods.save.input.safeParse({ provider: 'searxng', baseUrl: 'http://remote.example/search' }).success, false);
  assert.ok(web.methods.save.input.safeParse({ provider: 'searxng', baseUrl: 'https://search.example' }).success);
  assert.equal(web.methods.settings.output.safeParse({ provider: 'brave', configured: true, source: 'file', apiKey: 'leak' }).success, false);
});

test('model contextWindow and maxTokens accept large provider limits while preserving lower bounds, strict relation, and safe-integer checks', () => {
  const makeModel = (contextWindow: number, maxTokens: number) => ({
    id: 'large-model',
    contextWindow,
    maxTokens,
    reasoning: false,
    images: false,
  });
  const makeSaveInput = (contextWindow: number, maxTokens: number) => ({
    gateway: {
      name: 'Magpie',
      baseUrl: 'http://127.0.0.1:3425/v1',
      models: [makeModel(contextWindow, maxTokens)],
    },
    defaultModel: 'large-model',
    compaction: { enabled: true, thresholdPercent: 85 as const },
  });
  const makeSettingsOutput = (contextWindow: number, maxTokens: number) => ({
    modelSource: 'file' as const,
    model: {
      gateway: {
        name: 'Magpie',
        api: 'openai-completions' as const,
        baseUrl: 'http://127.0.0.1:3425/v1',
        models: [makeModel(contextWindow, maxTokens)],
        configured: true,
        hasKey: false,
      },
      defaultModel: 'large-model',
      compaction: { enabled: true, thresholdPercent: 85 as const },
      configured: true,
    },
  });
  const makeComposerOutput = (contextWindow: number) => ({
    conversationId: randomUUID(),
    models: [{ id: 'large-model', label: 'large-model', provider: 'wivyn-gateway', providerName: 'Magpie', contextWindow, reasoning: false }],
    current: 'large-model',
    currentProvider: 'wivyn-gateway',
    context: null,
    images: false,
  });

  const accepted: [number, number][] = [
    [4_096, 256],
    [4_096, 4_095],
    [1_000_000, 384_000],
    [1_000_000, 256_001],
    [4_000_001, 384_000],
    [8_000_000, 2_000_000],
  ];
  for (const [contextWindow, maxTokens] of accepted) {
    assert.equal(models.methods.save.input.safeParse(makeSaveInput(contextWindow, maxTokens)).success, true, `save accept ${contextWindow}/${maxTokens}`);
    assert.equal(models.methods.settings.output.safeParse(makeSettingsOutput(contextWindow, maxTokens)).success, true, `settings accept ${contextWindow}/${maxTokens}`);
    assert.equal(models.methods.sync.output.safeParse([makeModel(contextWindow, maxTokens)]).success, true, `sync accept ${contextWindow}/${maxTokens}`);
    assert.equal(models.methods.composer.output.safeParse(makeComposerOutput(contextWindow)).success, true, `composer accept ${contextWindow}`);
  }

  const aboveSafeInt = Number.MAX_SAFE_INTEGER + 1;
  const rejected: [number, number][] = [
    [4_095, 256],
    [4_096, 255],
    [1_000_000, 1_000_000],
    [1_000_000, 1_000_001],
    [0, 256],
    [-4_096, 256],
    [1_000_000, 0],
    [1_000_000, -256],
    [1_000_000.5, 384_000],
    [1_000_000, 384_000.5],
    [Number.NaN, 384_000],
    [1_000_000, Number.NaN],
    [Number.POSITIVE_INFINITY, 384_000],
    [1_000_000, Number.POSITIVE_INFINITY],
    [Number.NEGATIVE_INFINITY, 384_000],
    [1_000_000, Number.NEGATIVE_INFINITY],
    [aboveSafeInt, 384_000],
    [aboveSafeInt + 2, aboveSafeInt],
    [Number.MAX_SAFE_INTEGER, aboveSafeInt],
  ];
  for (const [contextWindow, maxTokens] of rejected) {
    assert.equal(models.methods.save.input.safeParse(makeSaveInput(contextWindow, maxTokens)).success, false, `save reject ${contextWindow}/${maxTokens}`);
    assert.equal(models.methods.settings.output.safeParse(makeSettingsOutput(contextWindow, maxTokens)).success, false, `settings reject ${contextWindow}/${maxTokens}`);
    assert.equal(models.methods.sync.output.safeParse([makeModel(contextWindow, maxTokens)]).success, false, `sync reject ${contextWindow}/${maxTokens}`);
  }

  for (const invalidContext of [4_095, 0, -4_096, 4_096.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, aboveSafeInt]) {
    assert.equal(models.methods.composer.output.safeParse(makeComposerOutput(invalidContext)).success, false, `composer reject ${invalidContext}`);
  }
});
