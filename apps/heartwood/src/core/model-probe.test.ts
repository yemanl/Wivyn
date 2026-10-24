import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openModelSettings } from './model-settings.js';
import { probeModel } from './model-probe.js';

test('draft probes use effective environment credentials only at the same endpoint, without persisting or applying', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wivyn-probe-'));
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
  const input = { provider: 'fixture', baseUrl, modelId: 'second' };
  const env = { WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: baseUrl, WIVYN_MODEL_ID: 'first', WIVYN_MODEL_API_KEY: 'fixture-key' };
  try {
    const settings = await openModelSettings(home, env);
    assert.equal(settings.source(), 'environment');
    assert.equal(settings.status()?.modelId, 'first');
    assert.deepEqual(await settings.probe({ ...input, modelId: '' }, 'model_discover'), ['first', 'second']);
    await settings.probe(input, 'model_test');
    assert.equal(JSON.parse(requests.at(-1)!.body).model, 'second');
    assert.equal(requests.at(-1)?.auth, 'Bearer fixture-key');
    assert.equal(settings.status()?.modelId, 'first');
    await assert.rejects(readFile(join(home, 'config.json')), { code: 'ENOENT' });
    const count = requests.length;
    await assert.rejects(settings.probe({ ...input, baseUrl: `${baseUrl}/other` }, 'model_test'), /key_required/);
    await assert.rejects(settings.save({ ...input, baseUrl: `${baseUrl}/other` }), /key_required/);
    assert.equal(requests.length, count);
    await settings.probe({ ...input, baseUrl: `${baseUrl}/` }, 'model_test');
    await settings.save(input);
    assert.equal(settings.source(), 'file');
    assert.equal(settings.status()?.modelId, 'second');
    assert.equal(JSON.stringify(settings.status()).includes('fixture-key'), false);
    assert.equal((await openModelSettings(home, { ...env, WIVYN_MODEL_ID: 'other' })).status()?.modelId, 'second');
    for (const [value, code] of [['auth', 'auth'], ['unsupported', 'unsupported'], ['invalid', 'invalid_response'], ['large', 'invalid_response']] as const) {
      mode = value; await assert.rejects(settings.probe(input, 'model_discover'), { message: code });
    }
    mode = 'unsupported'; await assert.rejects(settings.probe(input, 'model_test'), { message: 'model' });
    mode = 'invalid'; await assert.rejects(settings.probe(input, 'model_test'), { message: 'invalid_response' });
    mode = 'empty'; assert.deepEqual(await settings.probe(input, 'model_discover'), []);
    mode = 'unicode'; const bounded = await settings.probe(input, 'model_discover');
    assert.ok(bounded.length > 0 && bounded.length < 256);
    assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= 60_000);
    mode = 'sse'; await settings.probe(input, 'model_test');
    mode = 'timeout'; await assert.rejects(probeModel({ ...input, apiKey: 'fixture-key' }, 'model_test', 20), { message: 'timeout' });
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(home, { recursive: true, force: true }); }
});
