import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

for (const app of ['web', 'renderer', 'ui']) {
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
const host = await readFile(new URL('../apps/desktop/dist/main.js', import.meta.url), 'utf8');
for (const hook of ['--test-lost-ack', '--test-before-admission', 'dropAck', 'blockSnapshots', 'beforeAdmission', '--test-memory-lost-ack', '--test-memory-uncertain', 'memoryFault', '--test-execution', '--test-resident-tray', 'desktop-e2e.js', '--test-task-lost-ack', '--test-notifications', '__wivynNotifications']) {
  assert.equal(host.includes(hook), false, `Production host includes test hook: ${hook}`);
}
process.stdout.write('All frontend bundles exclude provider secrets/runtime; production host excludes test flags.\n');
