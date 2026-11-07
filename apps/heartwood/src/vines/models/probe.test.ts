import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openHeartwood } from '../../fixtures/heartwood.js';
import { probeModel } from './probe.js';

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
  const input = { provider: 'wivyn-gateway', baseUrl, modelId: 'second' };
  const saveInput = {
    providers: [{ id: 'wivyn-gateway', name: 'Fixture', baseUrl, enabled: true, models: [{ id: 'second', contextWindow: 32_768, maxTokens: 4_096, reasoning: false }] }],
    defaultModel: { provider: 'wivyn-gateway', modelId: 'second' },
    compaction: { enabled: true, thresholdPercent: 85 as const },
  };
  const env = { WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: baseUrl, WIVYN_MODEL_ID: 'first', WIVYN_MODEL_API_KEY: 'fixture-key' };
  let heartwood = await openHeartwood(root, { env });
  const settings = () => heartwood.models.settings({});
  try {
    assert.equal((await settings()).modelSource, 'environment');
    assert.equal((await settings()).model?.defaultModel.modelId, 'first');
    assert.deepEqual(await heartwood.models.discover({ ...input, modelId: '' }), ['first', 'second']);
    await heartwood.models.test(input);
    assert.equal(JSON.parse(requests.at(-1)!.body).model, 'second');
    assert.equal(requests.at(-1)?.auth, 'Bearer fixture-key');
    assert.equal((await settings()).model?.defaultModel.modelId, 'first');
    await assert.rejects(readFile(join(home, 'config.json')), { code: 'ENOENT' });
    const count = requests.length;
    await assert.rejects(heartwood.models.test({ ...input, baseUrl: `${baseUrl}/other` }), /key_required/);
    await assert.rejects(heartwood.models.save({ ...saveInput, providers: [{ ...saveInput.providers[0]!, baseUrl: `${baseUrl}/other` }] }), /key_required/);
    assert.equal(requests.length, count);
    await heartwood.models.test({ ...input, baseUrl: `${baseUrl}/` });
    await heartwood.models.save(saveInput);
    assert.equal((await settings()).modelSource, 'file');
    assert.equal((await settings()).model?.defaultModel.modelId, 'second');
    assert.equal(JSON.stringify(await settings()).includes('fixture-key'), false);
    await heartwood.close();
    heartwood = await openHeartwood(root, { env: { ...env, WIVYN_MODEL_ID: 'other' } });
    assert.equal((await settings()).model?.defaultModel.modelId, 'second', 'the file wins over the environment');
    for (const [value, code] of [['auth', 'auth'], ['unsupported', 'unsupported'], ['invalid', 'invalid_response'], ['large', 'invalid_response']] as const) {
      mode = value; await assert.rejects(heartwood.models.discover(input), { message: code });
    }
    mode = 'unsupported'; await assert.rejects(heartwood.models.test(input), { message: 'model' });
    mode = 'invalid'; await assert.rejects(heartwood.models.test(input), { message: 'invalid_response' });
    mode = 'empty'; assert.deepEqual(await heartwood.models.discover(input), []);
    mode = 'unicode'; const bounded = await heartwood.models.discover(input);
    assert.ok(bounded.length > 0 && bounded.length < 256);
    assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= 60_000);
    mode = 'sse'; await heartwood.models.test(input);
    mode = 'timeout'; await assert.rejects(probeModel({ ...input, apiKey: 'fixture-key' }, 'model_test', 20), { message: 'timeout' });
  } finally { await heartwood.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true }); }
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
  const input = { provider: 'fixture', baseUrl: `http://127.0.0.1:${address.port}/v1`, modelId: 'test-model', apiKey: 'fixture-key' };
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
