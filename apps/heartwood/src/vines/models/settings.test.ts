import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { models, SubmissionSchema, type ModelInput } from '@wivyn/accord';
import { openHeartwood, until } from '../../fixtures/heartwood.js';

test('model settings persist multi-provider configurations privately, isolate credentials and change the live Harness model', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-model-settings-'));
  const home = join(directory, 'home');
  const calls: { model: string; authorization: string | undefined }[] = [];
  const server = createServer(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    const input = JSON.parse(body); calls.push({ model: input.model, authorization: request.headers.authorization });
    const packet = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'settings', object: 'chat.completion.chunk', created: 1, model: input.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(packet({ role: 'assistant', content: `Model ${input.model}` }, null) + packet({}, 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  let heartwood = await openHeartwood(directory);
  try {
    const keyA = 'synthetic-write-only-key-a';
    const keyB = 'synthetic-write-only-key-b';
    const baseUrl = `http://127.0.0.1:${address.port}/v1`;
    const input: ModelInput = {
      providers: [
        { id: 'local-a', name: 'Local A', baseUrl, enabled: true, apiKey: keyA, models: [{ id: 'first', contextWindow: 64_000, maxTokens: 8_192, reasoning: false, images: false }] },
        { id: 'local-b', name: 'Local B', baseUrl, enabled: true, apiKey: keyB, models: [{ id: 'second', contextWindow: 200_000, maxTokens: 16_384, reasoning: true, images: true }] },
      ],
      defaultModel: { provider: 'local-a', modelId: 'first' },
      compaction: { enabled: true, thresholdPercent: 85 },
    };
    const result = await heartwood.models.save(input);
    assert.equal(JSON.stringify(result).includes(keyA), false);
    assert.equal(JSON.stringify(result).includes(keyB), false);
    assert.equal((await stat(join(home, 'config.json'))).mode & 0o777, 0o600);
    const id = await heartwood.root();
    async function send(message: string) {
      await heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: id, requestId: randomUUID(), message }));
      await until(async () => (await heartwood.conversations.snapshot({ conversationId: id })).turns.every(turn => turn.status === 'answered'));
    }
    await send('first');
    await heartwood.models.save({
      ...input,
      providers: input.providers.map(p => ({ ...p, apiKey: undefined })),
      defaultModel: { provider: 'local-b', modelId: 'second' },
    });
    await heartwood.models.choose({ conversationId: id, modelId: 'second', provider: 'local-b' });
    await send('second');
    assert.deepEqual(calls.map(call => call.model), ['first', 'second']);
    assert.deepEqual(calls.map(call => call.authorization), [`Bearer ${keyA}`, `Bearer ${keyB}`]);
    await assert.rejects(heartwood.models.save({
      ...input,
      providers: [{ ...input.providers[0]!, baseUrl: `http://127.0.0.1:${address.port}/v2`, apiKey: undefined }],
      defaultModel: { provider: 'local-a', modelId: 'first' },
    }));
    await heartwood.close();
    heartwood = await openHeartwood(directory);
    assert.equal(await heartwood.models.readiness({}), 'ready');
    assert.equal((await heartwood.models.settings({})).model?.defaultModel.modelId, 'second');
    await send('reopened');
    assert.equal(calls.at(-1)?.model, 'second');
    assert.equal(calls.at(-1)?.authorization, `Bearer ${keyB}`);
    assert.equal(models.methods.settings.output.safeParse({ ...result, model: { ...result.model!, providers: input.providers } }).success, false);
  } finally { await heartwood.close(); server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); await rm(directory, { recursive: true, force: true }); }
});

test('model settings save and reopen every supported loopback HTTP hostname', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-loopback-model-'));
  let heartwood = await openHeartwood(root);
  try {
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
      const baseUrl = `http://${host}:1234/v1`;
      const input: ModelInput = {
        providers: [{ id: 'local', name: 'Local', baseUrl, enabled: true, apiKey: 'synthetic-key', models: [{ id: 'fixture', contextWindow: 32_768, maxTokens: 4_096, reasoning: false, images: false }] }],
        defaultModel: { provider: 'local', modelId: 'fixture' },
        compaction: { enabled: true, thresholdPercent: 85 },
      };
      assert.equal((await heartwood.models.save(input)).model?.providers[0]?.baseUrl, baseUrl);
      assert.equal(await heartwood.models.readiness({}), 'ready');
      await heartwood.close();
      heartwood = await openHeartwood(root);
      assert.equal(await heartwood.models.readiness({}), 'ready');
      assert.equal((await heartwood.models.settings({})).model?.providers[0]?.baseUrl, baseUrl);
    }
  } finally { await heartwood.close(); await rm(root, { recursive: true, force: true }); }
});
