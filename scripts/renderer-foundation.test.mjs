import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {test} from 'node:test';
const read = path => readFileSync(new URL(`../${path}`, import.meta.url),'utf8');

test('renderer uses one reduced-motion presentation root and generated admission Button without a toast demo', () => {
  const root = read('apps/renderer/src/Presentation.tsx');
  assert.equal((root.match(/<MotionConfig\b/g)||[]).length,1);
  assert.match(root,/reducedMotion="user"/);
  assert.equal((root.match(/<Toaster\b/g)||[]).length,1);
  assert.match(root,/theme="dark"/);
  const app = read('apps/renderer/src/main.tsx');
  assert.match(app,/<Presentation><App\s*\/><\/Presentation>/);
  assert.match(app,/<Button type="submit" disabled=\{!ready \|\| sending \|\| !draft.trim\(\)\}/);
  assert.doesNotMatch(app,/↻|↑/);
  assert.doesNotMatch(root,/next-themes|toast\(/);
});

test('Nova registry configuration resolves renderer source and configures official agent registries', () => {
  const config=JSON.parse(read('apps/renderer/components.json'));
  assert.equal(config.style,'radix-nova');
  assert.equal(config.iconLibrary,'lucide');
  assert.equal(config.rsc,false);
  assert.equal(config.aliases.ui,'@/components/ui');
  assert.deepEqual(config.registries,{
    '@ai-elements':'https://ai-sdk.dev/elements/api/registry/{name}.json',
    '@prompt-kit':'https://www.prompt-kit.com/c/{name}.json',
    '@cult-ui':'https://cult-ui.com/r/{name}.json',
  });
});

test('production Vite pipeline generates utilities and bundles Sonner CSS without its runtime style injection', async () => {
  const { build } = await import('vite');
  // pnpm test precedes pnpm build in a clean host snapshot. Prepare the actual
  // production exports rather than relying on dist left by an earlier command.
  // A failed prerequisite rejects this test before Vite or any assertions run.
  await promisify(execFile)('pnpm', ['--filter', '@wivyn/contracts', 'build'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
  });
  const result = await build({ root: fileURLToPath(new URL('../apps/renderer', import.meta.url)), logLevel:'error', build:{write:false,minify:false} });
  const outputs = (Array.isArray(result)?result:[result]).flatMap(item=>item.output);
  const js = outputs.filter(item=>item.type==='chunk').map(item=>item.code).join('\n');
  const css = outputs.filter(item=>item.type==='asset' && item.fileName.endsWith('.css')).map(item=>String(item.source)).join('\n');
  assert.doesNotMatch(js,/__insertCSS/,'Sonner must not attempt a CSP-blocked style injection');
  assert.match(css,/\[data-sonner-toaster\]/,'Sonner exported CSS must be bundled locally');
  assert.match(css,/\.shrink-0\s*\{\s*flex-shrink:\s*0/,'generated utility used by the admission control');
  assert.match(css,/\.bg-primary\s*\{\s*background-color:\s*var\(--primary\)/);
  assert.doesNotMatch(css,/@theme\s|@import\s|@tailwind\s/,'CSS must be compiled');
  assert.doesNotMatch(css, /(?:^|[\n,])\s*::file-selector-button\s*[, {]/m, 'Preflight must not reset existing native controls');
});

test('idle production presentation retains one Sonner section without fabricating a toast list', async () => {
  const { tsImport } = await import('tsx/esm/api');
  const { createRequire } = await import('node:module');
  const localRequire = createRequire(new URL('../apps/renderer/package.json', import.meta.url));
  const React = localRequire('react');
  const { renderToStaticMarkup } = localRequire('react-dom/server');
  const { Presentation } = await tsImport('../apps/renderer/src/Presentation.tsx', import.meta.url);
  const html = renderToStaticMarkup(React.createElement(Presentation, null, React.createElement('main', null, 'Existing app')));
  assert.equal((html.match(/aria-label="Notifications alt\+T"/g)||[]).length,1);
  assert.doesNotMatch(html,/data-sonner-toaster|data-sonner-toast/);
  assert.match(html,/<main>Existing app<\/main>/);
});
