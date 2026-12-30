import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { WebSettingsValue } from '@wivyn/protocol';
import { openRuntime } from '../../runtime/runtime.js';
import {
  PI_MAX_TOOL_OUTPUT_BYTES,
  PI_MAX_TOOL_OUTPUT_LINES,
  spillAndTruncate,
} from '../../runtime/tool-output.js';
import web, { extractHtml, extractHtmlAsync, isPrivateOrLocalHost, MAX_DIRECT_FETCH_BYTES } from './index.js';
import { MAX_EXA_UPSTREAM_CHARS } from './providers.js';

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
              title: 'Example Project on GitHub',
              text: '# Example Project\n\nEphemeral workspaces with durable shared history.',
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
        { url: 'https://github.com/example/project' },
        api,
        BACKGROUND_CONTEXT,
      );
      assert.equal(exaRes.isError, undefined);
      assert.deepEqual(JSON.parse(firstOutputText(exaRes)), {
        url: 'https://github.com/example/project',
        title: 'Example Project on GitHub',
        provider: 'exa',
        contentType: 'text/markdown',
        content: '# Example Project\n\nEphemeral workspaces with durable shared history.',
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
  assert.equal(isPrivateOrLocalHost(new URL('https://github.com/example/project')), false);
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
      assert.equal((res.details as { spillPath?: string } | undefined)?.spillPath, parsed.spillPath);
      assert.ok(parsed.content.endsWith(`[full output saved to ${parsed.spillPath}; use read with offset/limit]`));
      assert.equal(await readFile(parsed.spillPath, 'utf8'), bigBody);
      assert.ok(
        Buffer.byteLength(firstOutputText(res), 'utf8') <= PI_MAX_TOOL_OUTPUT_BYTES,
        'web_fetch JSON payload must stay within Pi 50 KiB byte budget',
      );
    } finally {
      await host.close();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});

test('H4, H3, H5 & M10: web_fetch preserves content past 500k chars, stays within Pi byte/line budgets for CJK/many-lines, distinguishes Exa upstream limit, and isolates spill failures', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-web-m9-fixes-'));
  const sentinelBeyond500k = 'UNIQUE_SENTINEL_BEYOND_500K_CHARS_998877';
  const hugeBody = `HEAD_600K\n${'A'.repeat(550_000)}\n${sentinelBeyond500k}\nTAIL_600K_END`;
  const cjkBody = `CJK_HEAD\n${'汉'.repeat(20_000)}\nCJK_TAIL_FOOTER`;
  const manyLinesBody = `LINES_HEAD\n${'x\n'.repeat(3_000)}LINES_TAIL_FOOTER`;
  let directFallbackHits = 0;

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/huge-600k') {
      response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end(hugeBody);
      return;
    }
    if (url.pathname === '/cjk-20k') {
      response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end(cjkBody);
      return;
    }
    if (url.pathname === '/many-lines') {
      response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end(manyLinesBody);
      return;
    }
    if (url.pathname === '/exa/contents') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          results: [
            {
              url: 'https://public.example.test/exa-big',
              title: 'Exa Upstream Capped',
              text: `${'E'.repeat(MAX_EXA_UPSTREAM_CHARS - 20)}EXA_UPSTREAM_END_TAG`,
            },
          ],
        }),
      );
      return;
    }
    directFallbackHits++;
    response.writeHead(200, { 'Content-Type': 'text/plain' });
    response.end('unexpected direct fallback');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');

  try {
    const host = await open(root);
    try {
      const fetchTool = host.extension('web')?.tools?.find(item => item.name === 'web_fetch');
      assert.ok(fetchTool);
      assert.equal(fetchTool.outputLimits?.maxBytes, PI_MAX_TOOL_OUTPUT_BYTES);
      assert.equal(fetchTool.outputLimits?.maxLines, PI_MAX_TOOL_OUTPUT_LINES);
      const api = { conversationId: 'conv-web-h4' } as unknown as Parameters<typeof fetchTool.execute>[1];

      // H4: >500,000 char page retains sentinel beyond char 500,000 in spill file AND tail excerpt.
      const hugeRes = await fetchTool.execute(
        { url: `http://127.0.0.1:${address.port}/huge-600k` },
        api,
        BACKGROUND_CONTEXT,
      );
      assert.equal(hugeRes.isError, undefined);
      const hugeRaw = firstOutputText(hugeRes);
      assert.ok(Buffer.byteLength(hugeRaw, 'utf8') <= PI_MAX_TOOL_OUTPUT_BYTES);
      const hugeParsed = JSON.parse(hugeRaw) as { content: string; truncated: boolean; spillPath?: string; originalChars?: number };
      assert.equal(hugeParsed.truncated, true);
      assert.equal(hugeParsed.originalChars, hugeBody.length);
      assert.ok(hugeParsed.content.includes(sentinelBeyond500k), 'tail excerpt preserves sentinel beyond 500k chars');
      assert.ok(hugeParsed.spillPath);
      const spilledHuge = await readFile(hugeParsed.spillPath, 'utf8');
      assert.equal(spilledHuge, hugeBody);
      assert.ok(spilledHuge.includes(sentinelBeyond500k));

      // H3: 20,000 CJK chars (60 KB UTF-8) spills and fits strictly inside Pi's 50 KiB byte budget.
      const cjkRes = await fetchTool.execute(
        { url: `http://127.0.0.1:${address.port}/cjk-20k` },
        api,
        BACKGROUND_CONTEXT,
      );
      const cjkRaw = firstOutputText(cjkRes);
      assert.ok(Buffer.byteLength(cjkRaw, 'utf8') <= PI_MAX_TOOL_OUTPUT_BYTES);
      const cjkParsed = JSON.parse(cjkRaw) as { content: string; truncated: boolean; spillPath?: string };
      assert.equal(cjkParsed.truncated, true);
      assert.ok(cjkParsed.content.includes('CJK_HEAD'));
      assert.ok(cjkParsed.content.includes('CJK_TAIL_FOOTER'));
      assert.ok(cjkParsed.spillPath);
      assert.equal(await readFile(cjkParsed.spillPath, 'utf8'), cjkBody);

      // H3: 3,000 short lines in JSON payload stays strictly within Pi byte/line limits.
      const linesRes = await fetchTool.execute(
        { url: `http://127.0.0.1:${address.port}/many-lines` },
        api,
        BACKGROUND_CONTEXT,
      );
      const linesRaw = firstOutputText(linesRes);
      assert.ok(Buffer.byteLength(linesRaw, 'utf8') <= PI_MAX_TOOL_OUTPUT_BYTES);
      const linesParsed = JSON.parse(linesRaw) as { content: string };
      assert.ok(linesParsed.content.includes('LINES_TAIL_FOOTER'));

      // H4 Exa upstream truncation is explicitly flagged as upstreamTruncated: true.
      await host.call({
        module: 'web',
        method: 'save',
        input: {
          provider: 'exa',
          apiKey: 'synthetic-exa-key',
          baseUrl: `http://127.0.0.1:${address.port}/exa/search`,
        },
      });
      const exaCappedRes = await fetchTool.execute(
        { url: 'https://public.example.test/exa-big' },
        api,
        BACKGROUND_CONTEXT,
      );
      assert.equal(exaCappedRes.isError, undefined);
      const exaParsed = JSON.parse(firstOutputText(exaCappedRes)) as {
        truncated: boolean;
        upstreamTruncated?: boolean;
        upstreamLimitChars?: number;
        spillPath?: string;
      };
      assert.equal(exaParsed.truncated, true);
      assert.equal(exaParsed.upstreamTruncated, true);
      assert.equal(exaParsed.upstreamLimitChars, MAX_EXA_UPSTREAM_CHARS);
      assert.ok(exaParsed.spillPath);

      // M10: Local spill failure on provider-backed web_fetch does NOT fall through to redundant HTTP fetch
      // and never advertises a nonexistent spillPath.
      const outside = join(root, 'outside-symlink-target');
      await mkdir(outside, { recursive: true });
      await symlink(outside, join(root, 'data', 'tool-output', 'conv-symlink-fail'));
      const badApi = { conversationId: 'conv-symlink-fail' } as unknown as Parameters<typeof fetchTool.execute>[1];
      const spillFailRes = await fetchTool.execute(
        { url: 'https://public.example.test/exa-big' },
        badApi,
        BACKGROUND_CONTEXT,
      );
      assert.equal(spillFailRes.isError, undefined);
      assert.equal(directFallbackHits, 0, 'local spill failure must NOT trigger redundant direct HTTP fallback');
      const spillFailParsed = JSON.parse(firstOutputText(spillFailRes)) as {
        provider?: string;
        spillPath?: string;
        spillError?: string;
        content: string;
      };
      assert.equal(spillFailParsed.provider, 'exa');
      assert.equal(spillFailParsed.spillPath, undefined, 'must never advertise nonexistent spillPath');
      assert.ok(spillFailParsed.spillError, 'local spill failure explicitly reported');
      assert.ok(spillFailParsed.content.includes('local spill failed'));
      assert.equal((spillFailRes.details as { spillPath?: string } | undefined)?.spillPath, undefined);
    } finally {
      await host.close();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});

test('M9 R2 M6, M7, M8 & L1: oversized metadata stays in Pi envelope, malformed/oversized HTML streams boundedly & cancels, Exa whitespace/confirmed truncation, and directory replacement race fails closed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-web-m9-r2-'));
  const hugeUrl = `https://public.example.test/huge?q=${'u'.repeat(60_000)}`;
  const hugeTitle = `TITLE_${'T'.repeat(5_000)}`;
  const malformedHtml =
    `<!doctype html><html><head><title>Malformed</title></head><body>` +
    `<p>HEAD_SENTINEL</p>` +
    `${'<!--'.repeat(25_000)}` +
    `-->` +
    `${'<'.repeat(25_000)}` +
    `${'<nav>'.repeat(500)}<p>BODY_SURVIVED</p>` +
    `</body></html>`;
  const over2MiBChunk = 'A'.repeat(64 * 1024);

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/exa/contents') {
      let body = '';
      request.on('data', chunk => {
        body += chunk;
      });
      request.on('end', () => {
        const parsed = JSON.parse(body || '{}') as { urls?: string[] };
        const reqUrl = parsed.urls?.[0] ?? '';
        response.writeHead(200, { 'Content-Type': 'application/json' });
        if (reqUrl.includes('oversized-url')) {
          response.end(
            JSON.stringify({
              results: [
                {
                  url: hugeUrl,
                  title: hugeTitle,
                  text: `EXA_BIG_META_HEAD\n${'x'.repeat(50_000)}\nEXA_BIG_META_TAIL`,
                },
              ],
            }),
          );
          return;
        }
        if (reqUrl.includes('whitespace-500k')) {
          response.end(
            JSON.stringify({
              results: [
                {
                  url: reqUrl,
                  title: 'Exa Trailing Newline',
                  text: `${'W'.repeat(MAX_EXA_UPSTREAM_CHARS - 1)}\n`,
                },
              ],
            }),
          );
          return;
        }
        if (reqUrl.includes('confirmed-trunc')) {
          response.end(
            JSON.stringify({
              results: [
                {
                  url: reqUrl,
                  title: 'Exa Confirmed Truncated',
                  text: 'short confirmed truncated text',
                  truncated: true,
                },
              ],
            }),
          );
          return;
        }
        response.end(JSON.stringify({ results: [] }));
      });
      return;
    }
    if (url.pathname === '/malformed-html') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(malformedHtml);
      return;
    }
    if (url.pathname === '/stream-3mib') {
      response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      for (let i = 0; i < 48; i++) {
        response.write(over2MiBChunk);
      }
      response.end();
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
      const api = { conversationId: 'conv-web-r2' } as unknown as Parameters<typeof fetchTool.execute>[1];

      await host.call({
        module: 'web',
        method: 'save',
        input: {
          provider: 'exa',
          apiKey: 'synthetic-exa-key',
          baseUrl: `http://127.0.0.1:${address.port}/exa/search`,
        },
      });

      // M6: Oversized 60 KiB URL + 5 KiB title from provider stays strictly inside Pi's 50 KiB JSON envelope.
      const bigMetaRes = await fetchTool.execute(
        { url: 'https://public.example.test/oversized-url' },
        api,
        BACKGROUND_CONTEXT,
      );
      assert.equal(bigMetaRes.isError, undefined);
      const bigMetaRaw = firstOutputText(bigMetaRes);
      assert.ok(
        Buffer.byteLength(bigMetaRaw, 'utf8') <= PI_MAX_TOOL_OUTPUT_BYTES,
        `expected <= ${PI_MAX_TOOL_OUTPUT_BYTES} bytes, got ${Buffer.byteLength(bigMetaRaw, 'utf8')}`,
      );
      const bigMetaParsed = JSON.parse(bigMetaRaw) as {
        url: string;
        title?: string;
        truncated: boolean;
        spillPath?: string;
      };
      assert.equal(bigMetaParsed.truncated, true);
      assert.ok(bigMetaParsed.url.length <= 2_048);
      assert.ok(bigMetaParsed.spillPath, 'recovery spillPath must survive oversized metadata');
      assert.ok((await readFile(bigMetaParsed.spillPath!, 'utf8')).includes('EXA_BIG_META_TAIL'));

      // L1 (suspected): 500,000-char Exa text ending with '\n' is detected BEFORE trimming.
      const wsRes = await fetchTool.execute(
        { url: 'https://public.example.test/whitespace-500k' },
        api,
        BACKGROUND_CONTEXT,
      );
      const wsParsed = JSON.parse(firstOutputText(wsRes)) as {
        truncated: boolean;
        upstreamTruncated?: boolean;
        upstreamTruncationReason?: string;
      };
      assert.equal(wsParsed.truncated, true);
      assert.equal(wsParsed.upstreamTruncated, true);
      assert.equal(wsParsed.upstreamTruncationReason, 'suspected');

      // L1 (confirmed): explicit `truncated: true` metadata reports confirmed truncation.
      const confRes = await fetchTool.execute(
        { url: 'https://public.example.test/confirmed-trunc' },
        api,
        BACKGROUND_CONTEXT,
      );
      const confParsed = JSON.parse(firstOutputText(confRes)) as {
        truncated: boolean;
        upstreamTruncated?: boolean;
        upstreamTruncationReason?: string;
      };
      assert.equal(confParsed.truncated, true);
      assert.equal(confParsed.upstreamTruncated, true);
      assert.equal(confParsed.upstreamTruncationReason, 'confirmed');

      // M7: Malformed large HTML finishes rapidly in linear time without blocking event loop.
      const t0 = Date.now();
      const malRes = await fetchTool.execute(
        { url: `http://127.0.0.1:${address.port}/malformed-html` },
        api,
        BACKGROUND_CONTEXT,
      );
      const elapsedMs = Date.now() - t0;
      assert.equal(malRes.isError, undefined);
      assert.ok(elapsedMs < 2_000, `malformed HTML took too long (${elapsedMs}ms)`);
      const malParsed = JSON.parse(firstOutputText(malRes)) as { content: string };
      assert.ok(malParsed.content.includes('HEAD_SENTINEL'));
      assert.ok(malParsed.content.includes('BODY_SURVIVED'));

      // M7: Cancellation aborts large HTML extraction promptly.
      const ac = new AbortController();
      ac.abort(new Error('caller cancelled'));
      await assert.rejects(
        () => extractHtmlAsync('<div>' + 'x'.repeat(600_000) + '</div>', ac.signal),
        /caller cancelled/i,
      );

      // M7: >2 MiB direct HTTP stream caps acquisition cleanly, exposes incompleteAcquisition, and spills every acquired byte.
      const streamRes = await fetchTool.execute(
        { url: `http://127.0.0.1:${address.port}/stream-3mib` },
        api,
        BACKGROUND_CONTEXT,
      );
      assert.equal(streamRes.isError, undefined);
      const streamRaw = firstOutputText(streamRes);
      assert.ok(Buffer.byteLength(streamRaw, 'utf8') <= PI_MAX_TOOL_OUTPUT_BYTES);
      const streamParsed = JSON.parse(streamRaw) as {
        truncated: boolean;
        incompleteAcquisition?: boolean;
        acquiredBytes?: number;
        acquisitionLimitBytes?: number;
        spillPath?: string;
      };
      assert.equal(streamParsed.truncated, true);
      assert.equal(streamParsed.incompleteAcquisition, true);
      assert.equal(streamParsed.acquiredBytes, MAX_DIRECT_FETCH_BYTES);
      assert.equal(streamParsed.acquisitionLimitBytes, MAX_DIRECT_FETCH_BYTES);
      assert.ok(streamParsed.spillPath);
      const spilledBytes = (await readFile(streamParsed.spillPath!)).byteLength;
      assert.equal(spilledBytes, MAX_DIRECT_FETCH_BYTES, 'must spill every byte actually acquired');

      // M8: Deterministic directory-replacement race between validation and creation fails closed with zero outside writes.
      const outside = join(root, 'm8-outside');
      const moved = join(root, 'm8-moved-orig');
      await mkdir(outside, { recursive: true });
      await assert.rejects(
        () =>
          spillAndTruncate({
            text: 'X'.repeat(50_000),
            maxChars: 1_000,
            dataDirectory: join(root, 'data'),
            conversationId: 'conv-m8-race',
            keyPrefix: 'race',
            nowMs: 12345,
            onBeforeFileCreate: async validatedDir => {
              await rename(validatedDir, moved);
              await symlink(outside, validatedDir);
            },
          }),
        /replaced during file creation|ELOOP|EMLINK/i,
      );
      assert.deepEqual(await readdir(outside), [], 'zero files may be created in symlink replacement target');
      assert.deepEqual(await readdir(moved), [], 'zero leaked files in moved original directory');
    } finally {
      await host.close();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});

test('HTML extraction preserves Unicode offsets and yields during malformed chrome', async () => {
  const page = await extractHtmlAsync('İ<script>hidden()</script><p>Visible</p>');
  assert.equal(page.content.replace(/\s+/g, ' '), 'İ Visible');
  const malformed = '<nav>'.repeat(16_000) + '</aside>'.repeat(16_000) + '</nav>';
  assert.equal((await extractHtmlAsync('Visible' + malformed + 'Hidden')).content, 'Visible');

  const controller = new AbortController();
  const extracting = extractHtmlAsync(malformed.repeat(4), controller.signal);
  controller.abort(new Error('cancelled during scan'));
  await assert.rejects(extracting, /cancelled during scan/);
});
