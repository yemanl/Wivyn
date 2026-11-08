import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { openTrellis } from '../../trellis/trellis.js';
import burgeon from './index.js';

/** Burgeon alone: it seeds the home, and Trellis loads the seeds as user Vines. */
const open = (root: string) => openTrellis({ home: join(root, 'home'), dataDirectory: join(root, 'data'), vines: [burgeon] });

test('Burgeon seeds the Pele Vine once and diagram_check validates Mermaid syntax', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-pele-vine-'));
  const home = join(root, 'home');
  try {
    const host = await open(root);
    try {
      assert.deepEqual(host.vines().find(item => item.name === 'pele'), { name: 'pele', description: 'Mermaid 图表绘图指导与 diagram_check 语法预检', source: 'user', status: 'loaded',
        off: false, switchable: true, requires: [], tools: [{ name: 'diagram_check', effect: 'none' }], sections: ['pele'], hooks: [], methods: [] });
      const extension = host.extension('pele');
      assert.ok(extension);
      const rendered = await extension.sections?.[0]?.render({} as Parameters<NonNullable<typeof extension.sections>[number]['render']>[0], BACKGROUND_CONTEXT);
      assert.match(rendered ?? '', /diagram_check/);
      const tool = extension.tools?.find(item => item.name === 'diagram_check');
      assert.ok(tool);
      assert.equal(tool.effect, 'none');
      const api = {} as Parameters<typeof tool.execute>[1];
      const valid = await tool.execute({ source: 'flowchart LR\n  A[Pergola] --> B[Heartwood]' }, api, BACKGROUND_CONTEXT);
      assert.equal(valid.isError, undefined);
      assert.deepEqual(JSON.parse((valid.output?.[0] as { text: string }).text), { ok: true, type: 'flowchart', mermaidType: 'flowchart-v2' });
      const invalid = await tool.execute({ source: 'flowchart LR\n  A -->' }, api, BACKGROUND_CONTEXT);
      assert.equal(invalid.isError, true);
      const error = JSON.parse((invalid.output?.[0] as { text: string }).text);
      assert.equal(error.ok, false);
      assert.equal(error.code, 'syntax');
      assert.equal(typeof error.line, 'number');
      assert.equal(typeof error.column, 'number');
      assert.equal(typeof error.snippet, 'string');
    } finally {
      await host.close();
    }
    const indexPath = join(home, 'extensions', 'pele', 'index.ts');
    const custom = (await readFile(indexPath, 'utf8')) + '\n// owner customization\n';
    await writeFile(indexPath, custom);
    await (await open(root)).close();
    assert.equal(await readFile(indexPath, 'utf8'), custom);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Burgeon seeds the Web Vine once, web_fetch cleans HTML out of the box and web_search reads web.json on demand', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-web-vine-'));
  const home = join(root, 'home');
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/page') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html><head><title>Wivyn &amp; Vine</title><style>body{color:red}</style><script>alert(1)</script></head><body><h1>Hello</h1><p>Readable&nbsp;paragraph.</p></body></html>');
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
    response.writeHead(404);
    response.end('not found');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    const host = await open(root);
    try {
      assert.equal(host.vines().find(item => item.name === 'web')?.status, 'loaded');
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
      assert.equal(parsedFetch.title, 'Wivyn & Vine');
      assert.equal(parsedFetch.contentType, 'text/html');
      assert.equal(parsedFetch.content, 'Hello\n\nReadable paragraph.');
      assert.equal(parsedFetch.content.includes('alert(1)'), false);

      const unconfigured = await searchTool.execute({ query: 'wivyn' }, api, BACKGROUND_CONTEXT);
      assert.equal(unconfigured.isError, true);
      assert.match((unconfigured.output?.[0] as { text: string }).text, /web\.json/);

      await writeFile(join(home, 'web.json'), JSON.stringify({
        provider: 'brave',
        apiKey: 'synthetic-brave-key',
        baseUrl: `http://127.0.0.1:${address.port}/search`,
      }));
      const searched = await searchTool.execute({ query: 'wivyn', limit: 1 }, api, BACKGROUND_CONTEXT);
      assert.equal(searched.isError, undefined);
      assert.deepEqual(JSON.parse((searched.output?.[0] as { text: string }).text), {
        provider: 'brave',
        query: 'wivyn',
        results: [{ title: 'Result One', url: 'https://example.com/one', snippet: 'First snippet' }],
      });
    } finally {
      await host.close();
    }
    const indexPath = join(home, 'extensions', 'web', 'index.ts');
    const custom = (await readFile(indexPath, 'utf8')) + '\n// owner customization\n';
    await writeFile(indexPath, custom);
    await (await open(root)).close();
    assert.equal(await readFile(indexPath, 'utf8'), custom);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
