import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { WebSettingsValue } from '@wivyn/protocol';
import { openRuntime } from '../../runtime/runtime.js';
import { extractSpillPathFromText } from '../../runtime/tool-output.js';
import web, { extractHtml, isPrivateOrLocalHost } from './index.js';

const open = (root: string) =>
  openRuntime({ home: join(root, 'home'), dataDirectory: join(root, 'data'), modules: [web] });

function firstOutputText(result: { output?: readonly unknown[] }): string {
  const first = result.output?.[0] as { text?: string } | undefined;
  assert.ok(first && typeof first.text === 'string', 'expected tool output text block');
  return first.text;
}

test('web_fetch cleans HTML out of the box and web_search reads web.json on demand', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-web-module-'));
  const home = join(root, 'home');
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/page') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(
        '<!doctype html><html><head><title>Wivyn &amp; Module</title><style>body{color:red}</style><script>alert(1)</script></head><body><h1>Hello</h1><p>Readable&nbsp;paragraph.</p></body></html>',
      );
      return;
    }
    if (url.pathname === '/search' && request.headers['x-subscription-token'] === 'synthetic-brave-key') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          web: {
            results: [
              { title: 'Result One', url: 'https://example.com/one', description: 'First snippet' },
              { title: 'Result Two', url: 'https://example.com/two', description: 'Second snippet' },
            ],
          },
        }),
      );
      return;
    }
    if (url.pathname === '/searx/search' && url.searchParams.get('format') === 'json') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          results: [
            { title: 'SearX Result', url: 'https://example.org/searx', content: 'Local instance snippet' },
          ],
        }),
      );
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

      const fetched = await fetchTool.execute(
        { url: `http://127.0.0.1:${address.port}/page` },
        api,
        BACKGROUND_CONTEXT,
      );
      assert.equal(fetched.isError, undefined);
      const parsedFetch = JSON.parse(firstOutputText(fetched));
      assert.equal(parsedFetch.title, 'Wivyn & Module');
      assert.equal(parsedFetch.contentType, 'text/html');
      assert.equal(parsedFetch.content, 'Hello\n\nReadable paragraph.');
      assert.equal(parsedFetch.content.includes('alert(1)'), false);

      const initialSettings = (await host.call({
        module: 'web',
        method: 'settings',
        input: {},
      })) as WebSettingsValue;
      assert.deepEqual(initialSettings, { provider: 'brave', configured: false, source: 'none' });

      const unconfigured = await searchTool.execute({ query: 'wivyn' }, api, BACKGROUND_CONTEXT);
      assert.equal(unconfigured.isError, true);
      assert.match(firstOutputText(unconfigured), /web\.json/);

      const savedBrave = (await host.call({
        module: 'web',
        method: 'save',
        input: {
          provider: 'brave',
          apiKey: 'synthetic-brave-key',
          baseUrl: `http://127.0.0.1:${address.port}/search`,
        },
      })) as WebSettingsValue;
      assert.equal(JSON.stringify(savedBrave).includes('synthetic-brave-key'), false);
      assert.deepEqual(savedBrave, {
        provider: 'brave',
        configured: true,
        source: 'file',
        baseUrl: `http://127.0.0.1:${address.port}/search`,
      });
      assert.equal((await stat(join(home, 'web.json'))).mode & 0o777, 0o600);

      // Re-saving same provider & baseUrl without apiKey keeps the saved key; switching provider requires a new key.
      const keptBrave = (await host.call({
        module: 'web',
        method: 'save',
        input: {
          provider: 'brave',
          baseUrl: `http://127.0.0.1:${address.port}/search`,
        },
      })) as WebSettingsValue;
      assert.equal(keptBrave.configured, true);
      await assert.rejects(
        host.call({ module: 'web', method: 'save', input: { provider: 'tavily' } }),
        /key_required/,
      );

      const searched = await searchTool.execute({ query: 'wivyn', limit: 1 }, api, BACKGROUND_CONTEXT);
      assert.equal(searched.isError, undefined);
      assert.deepEqual(JSON.parse(firstOutputText(searched)), {
        provider: 'brave',
        query: 'wivyn',
        results: [{ title: 'Result One', url: 'https://example.com/one', snippet: 'First snippet' }],
      });

      const savedSearx = (await host.call({
        module: 'web',
        method: 'save',
        input: {
          provider: 'searxng',
          baseUrl: `http://127.0.0.1:${address.port}/searx/`,
        },
      })) as WebSettingsValue;
      assert.deepEqual(savedSearx, {
        provider: 'searxng',
        configured: true,
        source: 'file',
        baseUrl: `http://127.0.0.1:${address.port}/searx/`,
      });
      const searxSearched = await searchTool.execute({ query: 'wivyn', limit: 1 }, api, BACKGROUND_CONTEXT);
      assert.equal(searxSearched.isError, undefined);
      assert.deepEqual(JSON.parse(firstOutputText(searxSearched)), {
        provider: 'searxng',
        query: 'wivyn',
        results: [
          { title: 'SearX Result', url: 'https://example.org/searx', snippet: 'Local instance snippet' },
        ],
      });

      const cleared = (await host.call({ module: 'web', method: 'clear', input: {} })) as WebSettingsValue;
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

test('web_fetch uses Exa /contents and Tavily /extract for public URLs and skips them for local hosts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-web-fetch-provider-'));
  let exaCalls = 0;
  let tavilyCalls = 0;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const bodyText = Buffer.concat(chunks).toString('utf8');

    if (url.pathname === '/exa/contents' && request.headers['x-api-key'] === 'synthetic-exa-key') {
      exaCalls += 1;
      const body = JSON.parse(bodyText) as { urls: string[] };
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          results: [
            {
              url: body.urls[0],
              title: 'LayerFS on GitHub',
              text: '# LayerFS\n\nEphemeral workspaces with durable shared history.',
            },
          ],
        }),
      );
      return;
    }
    if (
      url.pathname === '/tavily/extract' &&
      request.headers.authorization === 'Bearer synthetic-tavily-key'
    ) {
      tavilyCalls += 1;
      const body = JSON.parse(bodyText) as { urls: string[] };
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          results: [
            {
              url: body.urls[0],
              title: 'Tavily Extracted',
              raw_content: '# Extracted\n\nClean markdown body.',
            },
          ],
        }),
      );
      return;
    }
    if (url.pathname === '/local-page') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(
        '<!doctype html><html><head><title>Local</title><meta name="description" content="Local page summary"></head><body><nav>Skip to content</nav><main><p>Real body.</p></main><footer>Copyright</footer></body></html>',
      );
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
      const fetchTool = host.extension('web')?.tools?.find(item => item.name === 'web_fetch');
      assert.ok(fetchTool);
      const api = {} as Parameters<typeof fetchTool.execute>[1];

      await host.call({
        module: 'web',
        method: 'save',
        input: {
          provider: 'exa',
          apiKey: 'synthetic-exa-key',
          baseUrl: `http://127.0.0.1:${address.port}/exa/search`,
        },
      });
      const exaRes = await fetchTool.execute(
        { url: 'https://github.com/Ephemeral-AI-Lab/layerfs' },
        api,
        BACKGROUND_CONTEXT,
      );
      assert.equal(exaRes.isError, undefined);
      assert.deepEqual(JSON.parse(firstOutputText(exaRes)), {
        url: 'https://github.com/Ephemeral-AI-Lab/layerfs',
        title: 'LayerFS on GitHub',
        provider: 'exa',
        contentType: 'text/markdown',
        content: '# LayerFS\n\nEphemeral workspaces with durable shared history.',
        truncated: false,
      });
      assert.equal(exaCalls, 1);

      // Localhost / loopback bypasses external provider and uses cleaned local HTML extraction.
      const localRes = await fetchTool.execute(
        { url: `http://127.0.0.1:${address.port}/local-page` },
        api,
        BACKGROUND_CONTEXT,
      );
      assert.equal(localRes.isError, undefined);
      const parsedLocal = JSON.parse(firstOutputText(localRes));
      assert.equal(exaCalls, 1);
      assert.equal(parsedLocal.provider, undefined);
      assert.equal(parsedLocal.description, 'Local page summary');
      assert.equal(parsedLocal.content, 'Real body.');

      await host.call({
        module: 'web',
        method: 'save',
        input: {
          provider: 'tavily',
          apiKey: 'synthetic-tavily-key',
          baseUrl: `http://127.0.0.1:${address.port}/tavily/search`,
        },
      });
      const tavilyRes = await fetchTool.execute({ url: 'https://example.com/docs' }, api, BACKGROUND_CONTEXT);
      assert.equal(tavilyRes.isError, undefined);
      assert.deepEqual(JSON.parse(firstOutputText(tavilyRes)), {
        url: 'https://example.com/docs',
        title: 'Tavily Extracted',
        provider: 'tavily',
        contentType: 'text/markdown',
        content: '# Extracted\n\nClean markdown body.',
        truncated: false,
      });
      assert.equal(tavilyCalls, 1);
    } finally {
      await host.close();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});

test('extractHtml strips nav chrome while falling back when header holds the only text, and isPrivateOrLocalHost classifies hosts', () => {
  const cleaned = extractHtml(
    '<html><head><title>Doc</title><meta property="og:description" content="OG summary"></head><body><header>Sign in</header><nav>Menu</nav><article><h1>Title</h1><p>Body</p></article><footer>Foot</footer></body></html>',
  );
  assert.equal(cleaned.description, 'OG summary');
  assert.equal(cleaned.content, 'Title\n\nBody');

  const headerOnly = extractHtml('<html><body><header><h1>Only Header</h1></header></body></html>');
  assert.equal(headerOnly.content, 'Only Header');

  assert.equal(isPrivateOrLocalHost(new URL('http://localhost:3000')), true);
  assert.equal(isPrivateOrLocalHost(new URL('http://127.0.0.1:8080')), true);
  assert.equal(isPrivateOrLocalHost(new URL('http://192.168.1.5/test')), true);
  assert.equal(isPrivateOrLocalHost(new URL('http://10.0.0.2/test')), true);
  assert.equal(isPrivateOrLocalHost(new URL('http://[::1]:4000')), true);
  assert.equal(isPrivateOrLocalHost(new URL('https://github.com/Ephemeral-AI-Lab/layerfs')), false);
  assert.equal(isPrivateOrLocalHost(new URL('http://183.87.142.6/')), false);
});

test('web_fetch head+tail truncates oversized pages and spills full text to disk', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-web-spill-'));
  const bigBody = `WEB_HEAD_MARKER\n${'web body paragraph text line\n'.repeat(2_000)}WEB_TAIL_ERROR_MARKER`;
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end(bigBody);
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    const host = await open(root);
    try {
      const fetchTool = host.extension('web')?.tools?.find(item => item.name === 'web_fetch');
      assert.ok(fetchTool);
      const api = { conversationId: 'conv-web-spill' } as unknown as Parameters<typeof fetchTool.execute>[1];
      const res = await fetchTool.execute(
        { url: `http://127.0.0.1:${address.port}/big.txt` },
        api,
        BACKGROUND_CONTEXT,
      );
      assert.equal(res.isError, undefined);
      const parsed = JSON.parse(firstOutputText(res)) as {
        content: string;
        truncated: boolean;
        spillPath?: string;
        originalChars?: number;
      };
      assert.equal(parsed.truncated, true);
      assert.equal(parsed.originalChars, bigBody.length);
      assert.ok(parsed.content.includes('WEB_HEAD_MARKER'));
      assert.ok(parsed.content.includes('WEB_TAIL_ERROR_MARKER'));
      assert.match(parsed.content, /\[\.\.\. \d+ chars \/ \d+ lines omitted \(original: \d+ chars, \d+ lines\) \.\.\.\]/);
      assert.ok(parsed.spillPath);
      assert.equal(extractSpillPathFromText(parsed.content), parsed.spillPath);
      assert.equal(await readFile(parsed.spillPath, 'utf8'), bigBody);
    } finally {
      await host.close();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
