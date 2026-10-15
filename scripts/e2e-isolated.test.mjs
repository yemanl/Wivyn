import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { assertNativeE2E } from './e2e-guard.mjs';

test('native guard requires exact owner opt-in only on macOS', () => {
  assert.throws(() => assertNativeE2E('darwin', {}), /e2e:isolated/);
  assert.throws(() => assertNativeE2E('darwin', { WIVYN_ALLOW_NATIVE_E2E: 'true' }));
  assert.doesNotThrow(() => assertNativeE2E('darwin', { WIVYN_ALLOW_NATIVE_E2E: '1' }));
  assert.doesNotThrow(() => assertNativeE2E('linux', {}));
});

for (const scenario of ['missing-cli', 'daemon', 'build', 'pass', 'fail', 'artifact-failure', 'interrupt']) {
  test(`isolated runner: ${scenario}`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'wivyn-runner-'));
    const calls = join(directory, 'calls.jsonl');
    let artifacts;
    try {
      if (scenario !== 'missing-cli') await writeFile(join(directory, 'docker'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CALLS, JSON.stringify(args) + '\\n');
if (args[0] === 'info') { console.log('linux/aarch64'); process.exit(process.env.SCENARIO === 'daemon' ? 1 : 0); }
if (args[0] === 'cp' && process.env.SCENARIO === 'artifact-failure') process.exit(1);
if (args[0] === 'build' && process.env.SCENARIO === 'build') process.exit(7);
if (args[0] === 'start' && process.env.SCENARIO === 'interrupt') { console.log('READY_FOR_SIGNAL'); setInterval(() => {}, 1000); }
else if (args[0] === 'inspect') console.log(process.env.SCENARIO === 'fail' ? '9' : '0');
else if (args[0] === 'create') console.log('fake-container');
`, { mode: 0o755 });
      const child = spawn(process.execPath, [resolve('scripts/e2e-isolated.mjs')], { env: { ...process.env, PATH: directory, CALLS: calls, SCENARIO: scenario }, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      child.stdout.on('data', chunk => {
        output += chunk;
        if (chunk.toString().includes('READY_FOR_SIGNAL')) child.kill('SIGTERM');
      });
      child.stderr.on('data', chunk => { output += chunk; });
      const code = await new Promise(done => child.on('close', done));
      artifacts = output.match(/Isolated artifacts: (.+)/)?.[1];
      assert.equal(code, scenario === 'pass' ? 0 : scenario === 'fail' ? 9 : scenario === 'interrupt' ? 143 : 1, output);
      const commands = scenario === 'missing-cli' ? [] : (await readFile(calls, 'utf8')).trim().split('\n').map(JSON.parse);
      if (['pass', 'fail', 'artifact-failure', 'interrupt'].includes(scenario)) {
        const create = commands.find(args => args[0] === 'create');
        assert.equal(create[create.indexOf('--network') + 1], 'none');
        assert.ok(!create.some(value => /^(--privileged|--volume|--mount|--ipc|--pid|--platform)$|DISPLAY|docker.sock/.test(value)));
        assert.equal(commands.filter(args => args[0] === 'cp').length, 2);
        assert.ok(commands.some(args => args[0] === 'stop'));
        assert.ok(commands.some(args => args[0] === 'rm'));
        assert.deepEqual(commands.at(-1).slice(0, 2), ['image', 'rm']);
        assert.equal(JSON.parse(await readFile(join(artifacts, 'result.json'))).exitCode, code);
      } else {
        assert.ok(!commands.some(args => args[0] === 'start'));
        assert.match(output, /Isolated E2E failed/);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
      if (artifacts) await rm(artifacts, { recursive: true, force: true });
    }
  });
}


test('docs checker ignores generated report Markdown without opening a browser', async () => {
  await mkdir(resolve('e2e-artifacts'), { recursive: true });
  const directory = await mkdtemp(resolve('e2e-artifacts', 'docs-probe-'));
  try {
    await writeFile(join(directory, 'error-context.md'), '[generated broken link](missing-report-file)');
    const result = spawnSync(process.execPath, [resolve('scripts/check-docs.mjs')], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Documentation check passed/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
