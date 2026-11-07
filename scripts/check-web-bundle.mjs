import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

for (const app of ['pergola']) {
  const directory = new URL(`../apps/${app}/dist/assets/`, import.meta.url);
  const assets = await readdir(directory);
  assert.ok(assets.some(file => file.endsWith('.js')), 'Built frontend JavaScript exists');
  for (const asset of assets) {
    const content = await readFile(new URL(asset, directory), 'utf8');
    for (const forbidden of ['@earendil-works/pi-durable', 'wivyn-bundle-secret-sentinel', 'wivyn-web-secret-sentinel', 'WIVYN_MODEL_API_KEY']) {
      assert.equal(content.includes(forbidden), false, `${forbidden} leaked into ${app}/${asset}`);
    }
  }
}
process.stdout.write('The renderer bundle excludes provider secrets and the runtime.\n');
