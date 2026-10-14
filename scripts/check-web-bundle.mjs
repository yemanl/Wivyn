import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

const directory = new URL('../apps/web/dist/assets/', import.meta.url);
const assets = await readdir(directory);
assert.ok(assets.some(file => file.endsWith('.js')), 'Built frontend JavaScript exists');
for (const asset of assets) {
  const content = await readFile(new URL(asset, directory), 'utf8');
  assert.equal(content.includes('@earendil-works/pi-durable'), false, `Engine runtime leaked into ${asset}`);
  assert.equal(content.includes('wivyn-bundle-secret-sentinel'), false, `Provider key leaked into ${asset}`);
}
process.stdout.write('Frontend bundle excludes the provider-key sentinel.\n');
