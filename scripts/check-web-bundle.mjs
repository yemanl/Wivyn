import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

for (const app of ['web', 'renderer']) {
  const directory = new URL(`../apps/${app}/dist/assets/`, import.meta.url);
  const assets = await readdir(directory);
  assert.ok(assets.some(file => file.endsWith('.js')), 'Built frontend JavaScript exists');
  for (const asset of assets) {
    const content = await readFile(new URL(asset, directory), 'utf8');
    for (const forbidden of ['@earendil-works/pi-durable', 'wivyn-bundle-secret-sentinel', 'WIVYN_MODEL_API_KEY']) {
      assert.equal(content.includes(forbidden), false, `${forbidden} leaked into ${app}/${asset}`);
    }
  }
}
const host = await readFile(new URL('../apps/desktop/dist/main.js', import.meta.url), 'utf8');
assert.equal(host.includes('--test-lost-ack'), false, 'Production host includes test fault flag');
assert.equal(host.includes('--test-before-admission'), false, 'Production host includes test fault flag');
process.stdout.write('Both frontend bundles exclude provider secrets/runtime; production host excludes test flags.\n');
