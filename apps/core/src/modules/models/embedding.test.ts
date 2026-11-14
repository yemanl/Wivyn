import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ModelInput } from '@wivyn/protocol';
import { gateway, openCore } from '../../testing/core.js';
import { defineModule } from '../../runtime/module.js';
import type { ModelsApi } from './index.js';

test('embed returns one vector per text from the configured model, null without one, and refuses a redirect', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-embed-'));
  const seen: { path: string; auth: string | undefined; body: { model: string; input: string[] } }[] = [];
  // A redirect target that would see the key if the request followed.
  let leaked = false;
  const elsewhere = createServer((_request, response) => { leaked = true; response.end('{}'); });
  await new Promise<void>(resolve => elsewhere.listen(0, '127.0.0.1', resolve));
  const elsewherePort = (elsewhere.address() as { port: number }).port;
  const server = await gateway((body, response, request) => {
    seen.push({ path: request.url!, auth: request.headers.authorization, body: body as never });
    if (request.url === '/moved/embeddings') {
      response.writeHead(307, { Location: `http://127.0.0.1:${elsewherePort}/v1/embeddings` });
      response.end();
      return;
    }
    const { input } = body as unknown as { input: string[] };
    response.writeHead(200, { 'Content-Type': 'application/json' });
    // Out of order on purpose: the vectors are matched to the texts by index.
    response.end(JSON.stringify({ data: input.map((text, index) => ({ index, embedding: [text.length, index, 0.5] })).reverse() }));
  });
  let models!: () => ModelsApi;
  const probe = defineModule(ctx => { models = () => ctx.use('models'); return { name: 'probe' }; });
  const core = await openCore(root, { extra: [probe] });
  const signal = new AbortController().signal;
  const configuration = (extra: Partial<ModelInput> = {}, path = '/v1'): ModelInput => ({
    providers: [{ id: 'local', name: 'Local', baseUrl: `http://127.0.0.1:${server.port}${path}`, enabled: true, apiKey: 'embedding-key', models: [
      { id: 'chat', contextWindow: 32_768, maxTokens: 4_096, reasoning: false, images: false },
    ] }],
    defaultModel: { provider: 'local', modelId: 'chat' },
    compaction: { enabled: true, thresholdPercent: 85 },
    ...extra,
  });
  try {
    await core.models.save(configuration());
    assert.equal(await models().embed(['a'], signal), null, 'no Embedding model configured');

    await core.models.save(configuration({ embedding: { provider: 'local', modelId: 'embed-small', dimensions: 3 } }));
    assert.deepEqual((await core.models.settings({})).model?.embedding, { provider: 'local', modelId: 'embed-small', dimensions: 3 });
    assert.deepEqual(await models().embed(['one', 'three'], signal), [[3, 0, 0.5], [5, 1, 0.5]]);
    assert.deepEqual(seen.at(-1), { path: '/v1/embeddings', auth: 'Bearer embedding-key', body: { model: 'embed-small', input: ['one', 'three'] } });

    await core.models.save(configuration({ embedding: { provider: 'local', modelId: 'embed-small', dimensions: 8 } }));
    await assert.rejects(models().embed(['one'], signal), /does not match/, 'vectors of another length are refused');

    await core.models.save(configuration({ embedding: { provider: 'gone', modelId: 'embed-small', dimensions: 3 } }));
    assert.equal(await models().embed(['a'], signal), null, 'a provider that is not there means no Embedding model');

    await core.models.save(configuration({ embedding: { provider: 'local', modelId: 'embed-small', dimensions: 3 } }, '/moved'));
    await assert.rejects(models().embed(['a'], signal));
    assert.equal(leaked, false, 'the key never follows a redirect');
  } finally {
    await core.close(); await server.close();
    elsewhere.closeAllConnections(); await new Promise<void>(resolve => elsewhere.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
