import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openCore } from '../../testing/core.js';
import { probeModel } from './probe.js';
import { inferModelCapabilities, type ModelInput } from '@wivyn/protocol';

test('draft probes use effective environment credentials only at the same endpoint, without persisting or applying', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-probe-'));
  const home = join(root, 'home');
  const requests: { url: string; auth: string | undefined; body: string }[] = [];
  let mode = 'models';
  const server = createServer(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    requests.push({ url: request.url!, auth: request.headers.authorization, body });
    if (mode === 'timeout') return;
    if (mode === 'auth') { response.writeHead(401); response.end('PRIVATE_ERROR'); return; }
    if (mode === 'unsupported') { response.writeHead(404); response.end('PRIVATE_ERROR'); return; }
    if (mode === 'large') { response.end('x'.repeat(262_145)); return; }
    response.setHeader('Content-Type', mode === 'sse' ? 'text/event-stream' : 'application/json');
    response.end(mode === 'invalid' ? '{}' : mode === 'sse' ? 'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n' : request.url === '/v1/models' ? JSON.stringify({ data: mode === 'empty' ? [] : mode === 'unicode' ? Array.from({ length: 300 }, (_, index) => ({ id: `${index}${'界'.repeat(190)}` })) : [{ id: 'first' }, { id: 'second' }, { id: 'first' }] }) : JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'OK' } }] }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error();
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  const input = { baseUrl, modelId: 'second' };
  const saveInput: ModelInput = {
    gateway: { name: 'Fixture', api: 'openai-completions', baseUrl, models: [{ id: 'second', contextWindow: 32_768, maxTokens: 4_096, reasoning: false, images: false }] },
    defaultModel: 'second',
    compaction: { enabled: true, thresholdPercent: 85 },
  };
  const env = { WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: baseUrl, WIVYN_MODEL_ID: 'first', WIVYN_MODEL_API_KEY: 'fixture-key' };
  let core = await openCore(root, { env });
  const settings = () => core.models.settings({});
  try {
    assert.equal((await settings()).modelSource, 'environment');
    assert.equal((await settings()).model?.defaultModel, 'first');
    assert.deepEqual((await core.models.sync({ ...input, modelId: '' })).map(m => m.id), ['first', 'second']);
    await core.models.test(input);
    assert.equal(JSON.parse(requests.at(-1)!.body).model, 'second');
    assert.equal(requests.at(-1)?.auth, 'Bearer fixture-key');
    assert.equal((await settings()).model?.defaultModel, 'first');
    await assert.rejects(readFile(join(home, 'config.json')), { code: 'ENOENT' });
    const count = requests.length;
    await assert.rejects(core.models.test({ ...input, baseUrl: 'https://api.example.com/v1' }), /key_required/);
    await assert.rejects(core.models.save({ ...saveInput, gateway: { ...saveInput.gateway, baseUrl: 'https://api.example.com/v1' } }), /key_required/);
    assert.equal(requests.length, count);
    await core.models.test({ ...input, baseUrl: `${baseUrl}/` });
    await core.models.save(saveInput);
    assert.equal((await settings()).modelSource, 'file');
    assert.equal((await settings()).model?.defaultModel, 'second');
    assert.equal(JSON.stringify(await settings()).includes('fixture-key'), false);
    await core.close();
    core = await openCore(root, { env: { ...env, WIVYN_MODEL_ID: 'other' } });
    assert.equal((await settings()).model?.defaultModel, 'second', 'the file wins over the environment');
    for (const [value, code] of [['auth', 'auth'], ['unsupported', 'unsupported'], ['invalid', 'invalid_response'], ['large', 'invalid_response']] as const) {
      mode = value; await assert.rejects(core.models.sync(input), { message: code });
    }
    mode = 'unsupported'; await assert.rejects(core.models.test(input), { message: 'model' });
    mode = 'invalid'; await assert.rejects(core.models.test(input), { message: 'invalid_response' });
    mode = 'empty'; assert.deepEqual(await core.models.sync(input), []);
    mode = 'unicode'; const bounded = await core.models.sync(input);
    assert.ok(bounded.length > 0 && bounded.length <= 256);
    assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= 240_000);
    mode = 'sse'; await core.models.test(input);
    mode = 'timeout'; await assert.rejects(probeModel({ ...input, apiKey: 'fixture-key' }, 'model_test', 20), { message: 'timeout' });
  } finally { await core.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true }); }
});

test('probeModel parses multiline SSE events with LF and CRLF and enforces boundaries, rejection and limits', async () => {
  let mode: 'lf' | 'crlf' | 'chunked' | 'single' | 'json' | 'malformed' | 'truncated' | 'no_finish' | 'empty' | 'done_only' | 'large' = 'lf';
  const server = createServer((_request, response) => {
    if (mode === 'large') {
      response.setHeader('Content-Type', 'text/event-stream');
      response.end('data: ' + 'x'.repeat(262_145));
      return;
    }
    if (mode === 'json') {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'OK' } }] }));
      return;
    }
    response.setHeader('Content-Type', 'text/event-stream');
    switch (mode) {
      case 'lf':
        response.end('data: {"choices":\ndata: [{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
        break;
      case 'crlf':
        response.end('data: {"choices":\r\ndata: [{"delta":{"content":"OK"},"finish_reason":"stop"}]}\r\n\r\ndata: [DONE]\r\n\r\n');
        break;
      case 'chunked':
        response.end(': ping\nevent: message\ndata: {"choices":\ndata: [{"delta":{"content":"O"}}]}\n\ndata: {"choices":\ndata: [{"delta":{"content":"K"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
        break;
      case 'single':
        response.end('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
        break;
      case 'malformed':
        response.end('data: {"choices":\ndata: [{"delta": invalid\n\ndata: [DONE]\n\n');
        break;
      case 'truncated':
        response.end('data: {"choices":\ndata: [{"delta":{"content":"OK"');
        break;
      case 'no_finish':
        response.end('data: {"choices":\ndata: [{"delta":{"content":"OK"}}]}\n\n');
        break;
      case 'empty':
        response.end('');
        break;
      case 'done_only':
        response.end('data: [DONE]\n\n');
        break;
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error();
  const input = { baseUrl: `http://127.0.0.1:${address.port}/v1`, modelId: 'test-model', apiKey: 'fixture-key' };
  try {
    mode = 'lf'; assert.deepEqual(await probeModel(input, 'model_test'), []);
    mode = 'crlf'; assert.deepEqual(await probeModel(input, 'model_test'), []);
    mode = 'chunked'; assert.deepEqual(await probeModel(input, 'model_test'), []);
    mode = 'single'; assert.deepEqual(await probeModel(input, 'model_test'), []);
    mode = 'json'; assert.deepEqual(await probeModel(input, 'model_test'), []);
    mode = 'malformed'; await assert.rejects(probeModel(input, 'model_test'), { message: 'invalid_response' });
    mode = 'truncated'; await assert.rejects(probeModel(input, 'model_test'), { message: 'invalid_response' });
    mode = 'no_finish'; await assert.rejects(probeModel(input, 'model_test'), { message: 'invalid_response' });
    mode = 'empty'; await assert.rejects(probeModel(input, 'model_test'), { message: 'invalid_response' });
    mode = 'done_only'; await assert.rejects(probeModel(input, 'model_test'), { message: 'invalid_response' });
    mode = 'large'; await assert.rejects(probeModel(input, 'model_test'), { message: 'invalid_response' });
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('draft sync preserves capabilities only for the same saved gateway and protocol', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-draft-sync-match-'));
  const modelId = 'o3';
  const makeServer = () => createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/v1/models') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ data: [{ id: modelId }] }));
      return;
    }
    response.writeHead(404).end();
  });
  const serverA = makeServer();
  const serverB = makeServer();
  await new Promise<void>(resolve => serverA.listen(0, '127.0.0.1', resolve));
  await new Promise<void>(resolve => serverB.listen(0, '127.0.0.1', resolve));
  const addrA = serverA.address();
  const addrB = serverB.address();
  assert.ok(addrA && typeof addrA !== 'string' && addrB && typeof addrB !== 'string');
  const baseUrlA = `http://127.0.0.1:${addrA.port}/v1`;
  const baseUrlB = `http://127.0.0.1:${addrB.port}/v1`;

  const core = await openCore(root, {
    env: {
      WIVYN_MODEL_ENABLED: '1',
      WIVYN_MODEL_BASE_URL: baseUrlA,
      WIVYN_MODEL_ID: modelId,
      WIVYN_MODEL_API_KEY: 'env-key',
    },
  });
  try {
    // Environment-only synthetic defaults do not suppress ordinary initial discovery inference.
    assert.equal((await core.models.settings({})).modelSource, 'environment');
    const inferred = inferModelCapabilities(modelId);
    const [envSynced] = await core.models.sync({ api: 'openai-completions', baseUrl: baseUrlA, modelId: '' });
    assert.ok(envSynced);
    assert.equal(envSynced.contextWindow, inferred.contextWindow);
    assert.equal(envSynced.maxTokens, inferred.maxTokens);
    assert.equal(envSynced.reasoning, inferred.reasoning);
    assert.equal(envSynced.images, inferred.images);

    // Save custom file-backed capabilities on gateway A.
    const customModel = {
      id: modelId,
      contextWindow: 1_000_000,
      maxTokens: 384_000,
      reasoning: true,
      thinking: 'high' as const,
      thinkingLevels: ['low', 'high', 'max'] as ('low' | 'high' | 'max')[],
      images: false,
    };
    await core.models.save({
      gateway: {
        name: 'Gateway A',
        api: 'openai-completions',
        baseUrl: baseUrlA,
        models: [customModel],
      },
      defaultModel: modelId,
      compaction: { enabled: true, thresholdPercent: 85 },
    });

    // Matching saved endpoint and API retain configured capabilities.
    const [matched] = await core.models.sync({ api: 'openai-completions', baseUrl: baseUrlA, modelId: '' });
    assert.ok(matched);
    assert.equal(matched.contextWindow, 1_000_000);
    assert.equal(matched.maxTokens, 384_000);
    assert.equal(matched.reasoning, true);
    assert.equal(matched.thinking, 'high');
    assert.deepEqual(matched.thinkingLevels, ['low', 'high', 'max']);
    assert.equal(matched.images, false);

    // A normalized trailing-slash variant also matches.
    const [slashMatched] = await core.models.sync({ api: 'openai-completions', baseUrl: `${baseUrlA}/`, modelId: '' });
    assert.ok(slashMatched);
    assert.equal(slashMatched.contextWindow, 1_000_000);
    assert.equal(slashMatched.maxTokens, 384_000);
    assert.equal(slashMatched.thinking, 'high');

    // A different gateway does not inherit the previous gateway's limits or thinking.
    const [otherGateway] = await core.models.sync({ api: 'openai-completions', baseUrl: baseUrlB, modelId: '' });
    assert.ok(otherGateway);
    assert.equal(otherGateway.contextWindow, inferred.contextWindow);
    assert.equal(otherGateway.maxTokens, inferred.maxTokens);
    assert.equal(otherGateway.thinking, 'medium');
    assert.equal(otherGateway.thinkingLevels, undefined);
    assert.equal(otherGateway.images, inferred.images);

    // A different API on the same endpoint does not inherit previous capabilities.
    const [otherApi] = await core.models.sync({ api: 'openai-responses', baseUrl: baseUrlA, modelId: '' });
    assert.ok(otherApi);
    assert.equal(otherApi.contextWindow, inferred.contextWindow);
    assert.equal(otherApi.maxTokens, inferred.maxTokens);
    assert.equal(otherApi.thinking, 'medium');
    assert.equal(otherApi.thinkingLevels, undefined);
    assert.equal(otherApi.images, inferred.images);

    // Existing saved configuration remains unchanged until explicitly saved.
    const persisted = (await core.models.settings({})).model?.gateway.models[0];
    assert.ok(persisted);
    assert.equal(persisted.contextWindow, 1_000_000);
    assert.equal(persisted.maxTokens, 384_000);
    assert.equal(persisted.thinking, 'high');
    assert.deepEqual(persisted.thinkingLevels, ['low', 'high', 'max']);
    assert.equal(persisted.images, false);
  } finally {
    await core.close();
    serverA.closeAllConnections();
    serverB.closeAllConnections();
    await new Promise<void>(resolve => serverA.close(() => resolve()));
    await new Promise<void>(resolve => serverB.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
