import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { WebSettingsValue } from '@wivyn/protocol';
import { openRuntime } from '../../runtime/runtime.js';
import web from './index.js';

const open = (root: string) => openRuntime({ home: join(root, 'home'), dataDirectory: join(root, 'data'), modules: [web] });

test('web_fetch cleans HTML out of the box and web_search reads web.json on demand', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-web-module-'));
  const home = join(root, 'home');
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/page') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html><head><title>Wivyn &amp; Module</title><style>body{color:red}</style><script>alert(1)</script></head><body><h1>Hello</h1><p>Readable&nbsp;paragraph.</p></body></html>');
      return;
    }
    if (url.pathname === '/search' && request.headers['x-subscription-token'] === 'synthetic-brave-key') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({
        web: {
          results: [
            { title: 'Result One', url: 'https://example.com/one', description: 'First snippet' },
            { title: 'Result Two', url: 'https://example.com/two', description: 'Second snippet' },
          ],
        },
      }));
      return;
    }
    if (url.pathname === '/searx/search' && url.searchParams.get('format') === 'json') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({
        results: [{ title: 'SearX Result', url: 'https://example.org/searx', content: 'Local instance snippet' }],
      }));
      return;
    }
    response.writeHead(404);
    response.end('not found');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    const host = await open(root);
    try {
      const extension = host.extension('web');
      assert.ok(extension);
      const fetchTool = extension.tools?.find(item => item.name === 'web_fetch');
      const searchTool = extension.tools?.find(item => item.name === 'web_search');
      assert.ok(fetchTool);
      assert.ok(searchTool);
      assert.deepEqual([fetchTool.effect, searchTool.effect], ['none', 'none']);
      const api = {} as Parameters<typeof fetchTool.execute>[1];

      const fetched = await fetchTool.execute({ url: `http://127.0.0.1:${address.port}/page` }, api, BACKGROUND_CONTEXT);
      assert.equal(fetched.isError, undefined);
      const parsedFetch = JSON.parse((fetched.output?.[0] as { text: string }).text);
      assert.equal(parsedFetch.title, 'Wivyn & Module');
      assert.equal(parsedFetch.contentType, 'text/html');
      assert.equal(parsedFetch.content, 'Hello\n\nReadable paragraph.');
      assert.equal(parsedFetch.content.includes('alert(1)'), false);

      const initialSettings = await host.call({ module: 'web', method: 'settings', input: {} }) as WebSettingsValue;
      assert.deepEqual(initialSettings, { provider: 'brave', configured: false, source: 'none' });

      const unconfigured = await searchTool.execute({ query: 'wivyn' }, api, BACKGROUND_CONTEXT);
      assert.equal(unconfigured.isError, true);
      assert.match((unconfigured.output?.[0] as { text: string }).text, /web\.json/);

      const savedBrave = await host.call({
        module: 'web',
        method: 'save',
        input: {
          provider: 'brave',
          apiKey: 'synthetic-brave-key',
          baseUrl: `http://127.0.0.1:${address.port}/search`,
        },
      }) as WebSettingsValue;
      assert.equal(JSON.stringify(savedBrave).includes('synthetic-brave-key'), false);
      assert.deepEqual(savedBrave, {
        provider: 'brave',
        configured: true,
        source: 'file',
        baseUrl: `http://127.0.0.1:${address.port}/search`,
      });
      assert.equal((await stat(join(home, 'web.json'))).mode & 0o777, 0o600);

      // Re-saving same provider & baseUrl without apiKey keeps the saved key; switching provider requires a new key.
      const keptBrave = await host.call({
        module: 'web',
        method: 'save',
        input: {
          provider: 'brave',
          baseUrl: `http://127.0.0.1:${address.port}/search`,
        },
      }) as WebSettingsValue;
      assert.equal(keptBrave.configured, true);
      await assert.rejects(
        host.call({ module: 'web', method: 'save', input: { provider: 'tavily' } }),
        /key_required/,
      );

      const searched = await searchTool.execute({ query: 'wivyn', limit: 1 }, api, BACKGROUND_CONTEXT);
      assert.equal(searched.isError, undefined);
      assert.deepEqual(JSON.parse((searched.output?.[0] as { text: string }).text), {
        provider: 'brave',
        query: 'wivyn',
        results: [{ title: 'Result One', url: 'https://example.com/one', snippet: 'First snippet' }],
      });

      const savedSearx = await host.call({
        module: 'web',
        method: 'save',
        input: {
          provider: 'searxng',
          baseUrl: `http://127.0.0.1:${address.port}/searx/`,
        },
      }) as WebSettingsValue;
      assert.deepEqual(savedSearx, {
        provider: 'searxng',
        configured: true,
        source: 'file',
        baseUrl: `http://127.0.0.1:${address.port}/searx/`,
      });
      const searxSearched = await searchTool.execute({ query: 'wivyn', limit: 1 }, api, BACKGROUND_CONTEXT);
      assert.equal(searxSearched.isError, undefined);
      assert.deepEqual(JSON.parse((searxSearched.output?.[0] as { text: string }).text), {
        provider: 'searxng',
        query: 'wivyn',
        results: [{ title: 'SearX Result', url: 'https://example.org/searx', snippet: 'Local instance snippet' }],
      });

      const cleared = await host.call({ module: 'web', method: 'clear', input: {} }) as WebSettingsValue;
      assert.deepEqual(cleared, { provider: 'brave', configured: false, source: 'none' });
      await assert.rejects(stat(join(home, 'web.json')));
    } finally {
      await host.close();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
