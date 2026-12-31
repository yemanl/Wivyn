import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { models, ModelInputSchema, SubmissionSchema, type ModelInput } from '@wivyn/protocol';
import { openCore, until } from '../../testing/core.js';

test('model settings persist single-gateway configurations privately, isolate credentials and change the live Harness model', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-model-settings-'));
  const home = join(directory, 'home');
  const calls: { model: string; authorization: string | undefined; reasoningEffort: string | undefined }[] = [];
  const server = createServer(async (request, response) => {
    if (request.method === 'GET') { response.writeHead(404); response.end(); return; }
    let body = ''; for await (const chunk of request) body += chunk;
    const input = JSON.parse(body); calls.push({ model: input.model, authorization: request.headers.authorization, reasoningEffort: input.reasoning_effort });
    const packet = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'settings', object: 'chat.completion.chunk', created: 1, model: input.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(packet({ role: 'assistant', content: `Model ${input.model}` }, null) + packet({}, 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  let core = await openCore(directory);
  try {
    const keyA = 'synthetic-write-only-key-a';
    const baseUrl = `http://127.0.0.1:${address.port}/v1`;
    const input: ModelInput = {
      gateway: {
        name: 'Local Gateway',
        api: 'openai-completions',
        baseUrl,
        apiKey: keyA,
        models: [
          { id: 'first', contextWindow: 64_000, maxTokens: 8_192, reasoning: false, images: false },
          { id: 'second', contextWindow: 200_000, maxTokens: 16_384, reasoning: true, thinking: 'high', images: true },
        ],
      },
      defaultModel: 'first',
      compaction: { enabled: true, thresholdPercent: 85 },
    };
    const result = await core.models.save(input);
    assert.equal(JSON.stringify(result).includes(keyA), false);
    assert.equal((await stat(join(home, 'config.json'))).mode & 0o777, 0o600);
    const id = await core.root();
    async function send(message: string) {
      await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: id, requestId: randomUUID(), message }));
      await until(async () => (await core.conversations.snapshot({ conversationId: id })).turns.every(turn => turn.status === 'answered'));
    }
    await send('first');
    await core.models.save({
      ...input,
      gateway: { ...input.gateway, apiKey: undefined },
      defaultModel: 'second',
    });
    const switchedComposer = await core.models.choose({ conversationId: id, modelId: 'second' });
    assert.equal(switchedComposer.thinking, 'high');
    await send('second');
    assert.deepEqual(calls.map(call => call.model), ['first', 'second']);
    assert.deepEqual(calls.map(call => call.authorization), [`Bearer ${keyA}`, `Bearer ${keyA}`]);
    assert.deepEqual(calls.map(call => call.reasoningEffort), [undefined, 'high']);
    const lowered = await core.models.thinking({ conversationId: id, thinking: 'low' });
    assert.equal(lowered.thinking, 'low');
    await send('second-low');
    assert.equal(calls.at(-1)?.reasoningEffort, 'low');
    await assert.rejects(core.models.save({
      ...input,
      gateway: { ...input.gateway, baseUrl: 'https://api.example.com/v1', apiKey: undefined },
      defaultModel: 'first',
    }), /key_required/);
    await core.close();
    core = await openCore(directory);
    assert.equal(await core.models.readiness({}), 'ready');
    assert.equal((await core.models.settings({})).model?.defaultModel, 'second');
    assert.equal((await core.models.settings({})).model?.gateway.models[1]?.thinking, 'high');
    assert.equal((await core.models.composer({ conversationId: id })).thinking, 'low');
    await send('reopened');
    assert.equal(calls.at(-1)?.model, 'second');
    assert.equal(calls.at(-1)?.authorization, `Bearer ${keyA}`);
    assert.equal(calls.at(-1)?.reasoningEffort, 'low');
    await core.models.thinking({ conversationId: id, thinking: 'off' });
    await send('second-off');
    assert.equal(calls.at(-1)?.reasoningEffort, undefined);
    assert.equal(models.methods.settings.output.safeParse({ ...result, model: { ...result.model!, gateway: { ...result.model!.gateway, apiKey: keyA } } }).success, false);
  } finally { await core.close(); server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); await rm(directory, { recursive: true, force: true }); }
});

test('model settings save and reopen every supported loopback HTTP hostname without requiring an apiKey', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-loopback-model-'));
  let core = await openCore(root);
  try {
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
      const baseUrl = `http://${host}:1234/v1`;
      const input: ModelInput = {
        gateway: { name: 'Local', api: 'openai-completions', baseUrl, models: [{ id: 'fixture', contextWindow: 32_768, maxTokens: 4_096, reasoning: false, images: false }] },
        defaultModel: 'fixture',
        compaction: { enabled: true, thresholdPercent: 85 },
      };
      const saved = await core.models.save(input);
      assert.equal(saved.model?.gateway.baseUrl, baseUrl);
      assert.equal(saved.model?.gateway.hasKey, false);
      assert.equal(await core.models.readiness({}), 'ready');
      await core.close();
      core = await openCore(root);
      assert.equal(await core.models.readiness({}), 'ready');
      assert.equal((await core.models.settings({})).model?.gateway.baseUrl, baseUrl);
    }
    await assert.rejects(core.models.save({
      gateway: { name: 'Remote', api: 'openai-completions', baseUrl: 'https://api.example.com/v1', models: [{ id: 'fixture', contextWindow: 32_768, maxTokens: 4_096, reasoning: false, images: false }] },
      defaultModel: 'fixture',
      compaction: { enabled: true, thresholdPercent: 85 },
    }), /key_required/);
  } finally { await core.close(); await rm(root, { recursive: true, force: true }); }
});

test('models.sync maps Magpie /v1/models metadata accurately', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-magpie-sync-'));
  const server = createServer((request, response) => {
    assert.equal(request.url, '/v1/models');
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({
      data: [
        {
          id: 'anthropic/claude-sonnet-4-5',
          display_name: 'Claude Sonnet 4.5',
          owned_by: 'anthropic',
          context_window: 200_000,
          max_output_tokens: 16_384,
          reasoning: true,
          reasoning_levels: ['low', 'medium', 'high'],
          modalities: { input: ['text', 'image'] },
        },
        {
          id: 'openai/gpt-5',
          display_name: 'GPT-5',
          owned_by: 'openai',
          context_window: 400_000,
          max_output_tokens: 32_768,
          reasoning: true,
          reasoning_levels: ['high'],
          modalities: { input: ['text'] },
        },
        {
          id: 'auto/fast',
          owned_by: 'magpie',
          context_window: 64_000,
          max_output_tokens: 4_096,
          reasoning: false,
          modalities: { input: ['text'] },
        },
      ],
    }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const core = await openCore(root);
  try {
    const synced = await core.models.sync({
      api: 'openai-completions',
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      modelId: '',
    });
    assert.deepEqual(synced, [
      {
        id: 'anthropic/claude-sonnet-4-5',
        label: 'Claude Sonnet 4.5',
        group: 'anthropic',
        contextWindow: 200_000,
        maxTokens: 16_384,
        reasoning: true,
        thinking: 'medium',
        thinkingLevels: ['low', 'medium', 'high'],
        images: true,
      },
      {
        id: 'openai/gpt-5',
        label: 'GPT-5',
        group: 'openai',
        contextWindow: 400_000,
        maxTokens: 32_768,
        reasoning: true,
        thinking: 'high',
        thinkingLevels: ['high'],
        images: false,
      },
      {
        id: 'auto/fast',
        group: 'auto',
        contextWindow: 64_000,
        maxTokens: 4_096,
        reasoning: false,
        images: false,
      },
    ]);
  } finally {
    await core.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test('legacy multi-provider config.json is auto-migrated on load', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-legacy-migrate-'));
  const home = join(root, 'home');
  let core = await openCore(root);
  await core.close();
  await writeFile(
    join(home, 'config.json'),
    JSON.stringify({
      providers: [
        {
          id: 'first',
          name: 'First Provider',
          baseUrl: 'http://127.0.0.1:4001/v1',
          enabled: true,
          apiKey: 'first-key',
          models: [{ id: 'm1', contextWindow: 32_768, maxTokens: 4_096, reasoning: false, images: false }],
        },
        {
          id: 'second',
          name: 'Second Provider',
          api: 'anthropic-messages',
          baseUrl: 'https://api.example.com/v1',
          enabled: true,
          apiKey: 'second-key',
          models: [
            { id: 'm1', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false },
            { id: 'm2', contextWindow: 200_000, maxTokens: 16_384, reasoning: true, thinking: 'high', images: true },
          ],
        },
      ],
      defaultModel: { provider: 'second', modelId: 'm2' },
      compaction: { enabled: true, thresholdPercent: 75 },
      slots: {
        title: { provider: 'second', modelId: 'm1' },
        mind: { provider: 'second', modelId: 'm2' },
      },
      embedding: { provider: 'second', modelId: 'embed-1', dimensions: 1536 },
    }),
    { mode: 0o600 },
  );
  core = await openCore(root);
  try {
    assert.equal(await core.models.readiness({}), 'ready');
    const settings = await core.models.settings({});
    assert.equal(settings.modelSource, 'file');
    assert.equal(settings.model?.gateway.name, 'Second Provider');
    assert.equal(settings.model?.gateway.api, 'anthropic-messages');
    assert.equal(settings.model?.gateway.baseUrl, 'https://api.example.com/v1');
    assert.equal(settings.model?.gateway.hasKey, true);
    assert.equal(settings.model?.defaultModel, 'm2');
    assert.deepEqual(settings.model?.compaction, { enabled: true, thresholdPercent: 75 });
    assert.deepEqual(settings.model?.slots, { title: 'm1', mind: 'm2' });
    assert.deepEqual(settings.model?.embedding, { modelId: 'embed-1', dimensions: 1536 });

    const rewritten = JSON.parse(await readFile(join(home, 'config.json'), 'utf8')) as Record<string, unknown>;
    assert.equal('providers' in rewritten, false);
    assert.equal(ModelInputSchema.safeParse(rewritten).success, true);
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('excludedModels are persisted and not re-added by background sync on restart', async () => {
  let syncCalls = 0;
  const server = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/v1/models') {
      syncCalls += 1;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        object: 'list',
        data: [
          { id: 'keep-me', context_window: 128_000, max_output_tokens: 8_192 },
          { id: 'skip-me', context_window: 128_000, max_output_tokens: 8_192 },
          { id: 'brand-new', context_window: 200_000, max_output_tokens: 16_384 },
        ],
      }));
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  const root = await mkdtemp(join(tmpdir(), 'wivyn-excluded-models-'));
  let core = await openCore(root);
  try {
    await core.models.save({
      gateway: {
        name: 'Magpie',
        api: 'openai-completions',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        models: [{ id: 'keep-me', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false }],
        excludedModels: ['skip-me'],
      },
      defaultModel: 'keep-me',
      compaction: { enabled: true, thresholdPercent: 85 },
    });
    await core.close();

    core = await openCore(root);
    // Give the background sync a moment to reach the local mock gateway.
    for (let i = 0; i < 40 && syncCalls === 0; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    await new Promise(resolve => setTimeout(resolve, 100));

    const settings = await core.models.settings({});
    assert.deepEqual(settings.model?.gateway.excludedModels, ['skip-me']);
    assert.deepEqual(settings.model?.gateway.models.map(m => m.id), ['keep-me', 'brand-new']);
  } finally {
    await core.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test('per-model thinkingLevels are exposed in composer, clamped, and forwarded on the wire including xhigh, max, ultra and none', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-thinking-levels-'));
  const efforts: (string | undefined)[] = [];
  const server = createServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({
        data: [
          {
            id: 'codex/gpt-6.2-sol',
            display_name: 'GPT-6.2-Sol',
            owned_by: 'codex',
            context_window: 500_000,
            max_output_tokens: 128_000,
            reasoning: true,
            reasoning_levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
            modalities: { input: ['text', 'image'] },
          },
          {
            id: 'auto/deepseek-v4.1-flash',
            display_name: 'Deepseek-V4.1-Flash',
            owned_by: 'workbuddy-ai',
            context_window: 1_000_000,
            max_output_tokens: 64_000,
            reasoning: true,
            supported_reasoning_levels: [{ effort: 'none' }, { effort: 'low' }, { effort: 'high' }, { effort: 'max' }],
            modalities: { input: ['text'] },
          },
        ],
      }));
      return;
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body) as { model?: string; reasoning_effort?: string };
    efforts.push(input.reasoning_effort);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const text = `effort:${input.reasoning_effort ?? 'omitted'}`;
    response.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: input.model, choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: input.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 } })}\n\n`);
    response.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  const core = await openCore(root);
  try {
    const synced = await core.models.sync({ api: 'openai-completions', baseUrl, modelId: '' });
    assert.deepEqual(synced[0]?.thinkingLevels, ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
    assert.deepEqual(synced[1]?.thinkingLevels, ['off', 'low', 'high', 'max']);
    assert.equal(synced[1]?.thinking, 'high');

    await core.models.save({
      gateway: { name: 'Magpie', api: 'openai-completions', baseUrl, models: synced },
      defaultModel: 'codex/gpt-6.2-sol',
      compaction: { enabled: true, thresholdPercent: 85 },
    });

    const id = await core.root();
    async function send(message: string) {
      await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: id, requestId: randomUUID(), message }));
      await until(async () => (await core.conversations.snapshot({ conversationId: id })).turns.every(turn => turn.status === 'answered'));
    }
    const initial = await core.models.composer({ conversationId: id });
    assert.deepEqual(initial.models.find(m => m.id === 'codex/gpt-6.2-sol')?.thinkingLevels, ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
    assert.deepEqual(initial.models.find(m => m.id === 'auto/deepseek-v4.1-flash')?.thinkingLevels, ['off', 'low', 'high', 'max']);

    // Unsupported 'off' on gpt-6.2-sol clamps to lowest supported level ('low').
    const clampedOff = await core.models.thinking({ conversationId: id, thinking: 'off' });
    assert.equal(clampedOff.thinking, 'low');

    for (const level of ['xhigh', 'max', 'ultra'] as const) {
      const updated = await core.models.thinking({ conversationId: id, thinking: level });
      assert.equal(updated.thinking, level);
      await send(`test ${level}`);
    }

    // Switch to deepseek-v4.1-flash (supports 'off' -> sends 'none'; 'medium' clamps up to 'high').
    const switched = await core.models.choose({ conversationId: id, modelId: 'auto/deepseek-v4.1-flash', thinking: 'medium' });
    assert.equal(switched.thinking, 'high');
    const turnedOff = await core.models.thinking({ conversationId: id, thinking: 'off' });
    assert.equal(turnedOff.thinking, 'off');
    await send('test off');

    assert.deepEqual(efforts, ['xhigh', 'max', 'ultra', 'none']);
  } finally {
    await core.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test('model settings persist large contextWindow and maxTokens across restarts and load manually written configs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-model-large-caps-'));
  const manualRoot = await mkdtemp(join(tmpdir(), 'wivyn-model-manual-large-caps-'));
  let core = await openCore(root);
  let manualCore: Awaited<ReturnType<typeof openCore>> | undefined;
  try {
    const saved = await core.models.save({
      gateway: {
        name: 'Magpie',
        api: 'openai-completions',
        baseUrl: 'http://127.0.0.1:3425/v1',
        models: [
          { id: 'large-model', contextWindow: 1_000_000, maxTokens: 384_000, reasoning: true, images: false },
        ],
      },
      defaultModel: 'large-model',
      compaction: { enabled: true, thresholdPercent: 85 },
    });
    assert.equal(saved.model?.gateway.models[0]?.contextWindow, 1_000_000);
    assert.equal(saved.model?.gateway.models[0]?.maxTokens, 384_000);
    const savedComposer = await core.models.composer({});
    assert.equal(savedComposer.models[0]?.contextWindow, 1_000_000);

    await core.close();
    core = await openCore(root);
    assert.equal(await core.models.readiness({}), 'ready');
    const reopened = await core.models.settings({});
    assert.equal(reopened.modelSource, 'file');
    assert.equal(reopened.model?.gateway.models[0]?.contextWindow, 1_000_000);
    assert.equal(reopened.model?.gateway.models[0]?.maxTokens, 384_000);

    const manualHome = join(manualRoot, 'home');
    await mkdir(manualHome, { recursive: true });
    await writeFile(
      join(manualHome, 'config.json'),
      JSON.stringify({
        gateway: {
          name: 'Magpie',
          api: 'openai-completions',
          baseUrl: 'http://127.0.0.1:3425/v1',
          models: [
            { id: 'manual-large', contextWindow: 1_000_000, maxTokens: 384_000, reasoning: true, images: false },
            { id: 'manual-ultra', contextWindow: 4_500_000, maxTokens: 512_000, reasoning: false, images: false },
          ],
        },
        defaultModel: 'manual-large',
        compaction: { enabled: true, thresholdPercent: 85 },
      }),
      { mode: 0o600 },
    );
    manualCore = await openCore(manualRoot);
    assert.equal(await manualCore.models.readiness({}), 'ready');
    const manualSettings = await manualCore.models.settings({});
    assert.equal(manualSettings.modelSource, 'file');
    assert.deepEqual(
      manualSettings.model?.gateway.models.map(m => ({ id: m.id, contextWindow: m.contextWindow, maxTokens: m.maxTokens })),
      [
        { id: 'manual-large', contextWindow: 1_000_000, maxTokens: 384_000 },
        { id: 'manual-ultra', contextWindow: 4_500_000, maxTokens: 512_000 },
      ],
    );
    const manualComposer = await manualCore.models.composer({});
    assert.equal(manualComposer.models.find(m => m.id === 'manual-ultra')?.contextWindow, 4_500_000);
  } finally {
    await manualCore?.close();
    await core.close();
    await rm(root, { recursive: true, force: true });
    await rm(manualRoot, { recursive: true, force: true });
  }
});

test('model sync preserves provider-advertised context windows and output limits above legacy ceilings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-model-sync-large-'));
  const server = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/v1/models') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({
        data: [
          { id: 'large-output', context_window: 1_000_000, max_output_tokens: 384_000, reasoning: true },
          { id: 'ultra-context', context_window: 4_500_000, max_output_tokens: 512_000, reasoning: false },
          { id: 'equal-limits', context_window: 1_000_000, max_output_tokens: 1_000_000, reasoning: false },
        ],
      }));
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  const core = await openCore(root);
  try {
    const synced = await core.models.sync({ api: 'openai-completions', baseUrl, modelId: '' });
    assert.deepEqual(
      synced.map(m => ({ id: m.id, contextWindow: m.contextWindow, maxTokens: m.maxTokens })),
      [
        { id: 'large-output', contextWindow: 1_000_000, maxTokens: 384_000 },
        { id: 'ultra-context', contextWindow: 4_500_000, maxTokens: 512_000 },
        { id: 'equal-limits', contextWindow: 1_000_000, maxTokens: 999_999 },
      ],
    );
    await core.models.save({
      gateway: { name: 'Magpie', api: 'openai-completions', baseUrl, models: synced },
      defaultModel: 'large-output',
      compaction: { enabled: true, thresholdPercent: 85 },
    });
    const composer = await core.models.composer({});
    assert.equal(composer.models.find(m => m.id === 'large-output')?.contextWindow, 1_000_000);
    assert.equal(composer.models.find(m => m.id === 'ultra-context')?.contextWindow, 4_500_000);
  } finally {
    await core.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
