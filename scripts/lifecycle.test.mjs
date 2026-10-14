import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);
function dev() {
  const child = spawn(process.execPath, ['scripts/dev.mjs'], { cwd: root, env: { ...process.env, WIVYN_MODEL_ENABLED: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  return { child, output: () => output };
}
async function reachable(port) {
  try { return (await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(250) })).status > 0; }
  catch { return false; }
}
async function waitFor(predicate, detail) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await pause(50);
  }
  assert.fail(detail());
}

test('dev signal stops both actual loopback servers', { timeout: 15_000 }, async () => {
  const run = dev();
  try {
    await waitFor(async () => (await reachable(5173)) && (await reachable(4318)), run.output);
    const closed = once(run.child, 'exit');
    run.child.kill('SIGTERM');
    const [code] = await closed;
    assert.equal(code, 0, run.output());
    assert.equal(await reachable(5173), false);
    assert.equal(await reachable(4318), false);
  } finally { run.child.kill('SIGTERM'); }
});

for (const port of [4318, 5173]) {
  test(`dev startup failure on occupied port ${port} stops its other server`, { timeout: 15_000 }, async () => {
    const blocker = createServer();
    await new Promise(resolve => blocker.listen(port, '127.0.0.1', resolve));
    const run = dev();
    try {
      await waitFor(() => run.child.exitCode !== null, run.output);
      assert.notEqual(run.child.exitCode, 0, run.output());
      assert.equal(await reachable(port === 4318 ? 5173 : 4318), false);
    } finally {
      run.child.kill('SIGTERM');
      await new Promise(resolve => blocker.close(resolve));
    }
  });
}
