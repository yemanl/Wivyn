import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile, rm, copyFile, readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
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


for (const sameWorktree of [false, true]) {
  test(`concurrent runners isolate failure and cleanup (${sameWorktree ? 'same' : 'separate'} worktree)`, { timeout: 20_000 }, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'wivyn-concurrent-'));
    const children = [];
    const waitFor = async predicate => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const value = await predicate();
        if (value) return value;
        await delay(25);
      }
      assert.fail('Concurrent fake Docker runners did not reach the expected barrier');
    };
    try {
      const bin = join(directory, 'bin');
      const state = join(directory, 'state');
      await mkdir(bin);
      await mkdir(state);
      await writeFile(join(bin, 'docker'), `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const file = name => path.join(process.env.STATE, name);
fs.appendFileSync(file('calls.jsonl'), JSON.stringify(args) + '\\n');
if (args[0] === 'info') console.log('linux/aarch64');
if (args[0] === 'build') fs.writeFileSync(file(args[2]), 'image');
if (args[0] === 'create') console.log(args[2]);
if (args[0] === 'start') {
  const name = args.at(-1);
  fs.writeFileSync(file(name + '.active'), 'running');
  const timer = setInterval(() => {
    if (fs.existsSync(file(name + '.release'))) { clearInterval(timer); process.exit(0); }
  }, 10);
}
if (args[0] === 'inspect') console.log(fs.readFileSync(file(args.at(-1) + '.release'), 'utf8'));
if (args[0] === 'stop') fs.unlinkSync(file(args.at(-1) + '.active'));
if (args[0] === 'cp') {
  fs.mkdirSync(args[2], { recursive: true });
  fs.writeFileSync(path.join(args[2], 'owner.txt'), args[1].split(':')[0]);
}
if (args[0] === 'image') fs.unlinkSync(file(args.at(-1)));
`, { mode: 0o755 });
      for (let index = 0; index < 2; index++) {
        const root = join(directory, sameWorktree ? 'worktree' : `worktree-${index}`);
        await mkdir(join(root, 'scripts'), { recursive: true });
        if (!sameWorktree || index === 0) await copyFile(resolve('scripts/e2e-isolated.mjs'), join(root, 'scripts/e2e-isolated.mjs'));
        const child = spawn(process.execPath, [join(root, 'scripts/e2e-isolated.mjs')], { env: { ...process.env, PATH: bin, STATE: state }, stdio: ['ignore', 'pipe', 'pipe'] });
        const run = { child, root, output: '', code: undefined };
        run.closed = new Promise((done, reject) => {
          child.on('error', reject);
          child.on('close', code => { run.code = code; done(code); });
        });
        child.stdout.on('data', chunk => { run.output += chunk; });
        child.stderr.on('data', chunk => { run.output += chunk; });
        children.push(run);
      }
      const active = await waitFor(async () => {
        const names = (await readdir(state)).filter(name => name.endsWith('.active'));
        return names.length === 2 && names.map(name => name.replace(/\.active$/, ''));
      });
      assert.notEqual(active[0], active[1]);
      await writeFile(join(state, `${active[0]}.release`), '9');
      await waitFor(() => children.some(run => run.code !== undefined));
      const failed = children.find(run => run.code !== undefined);
      assert.equal(failed.code, 9, failed.output);
      const survivor = children.find(run => run !== failed);
      assert.equal(survivor.code, undefined);
      assert.ok((await readdir(state)).includes(`${active[1]}.active`));
      assert.ok((await readdir(state)).includes(`${active[1]}:local`));
      await writeFile(join(state, `${active[1]}.release`), '0');
      assert.equal(await survivor.closed, 0, survivor.output);
      const artifacts = children.map(run => run.output.match(/Isolated artifacts: (.+)/)?.[1]);
      assert.ok(artifacts.every(Boolean));
      assert.notEqual(artifacts[0], artifacts[1]);
      const calls = (await readFile(join(state, 'calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
      assert.deepEqual(new Set(calls.filter(args => args[0] === 'build').map(args => args[2])), new Set(active.map(name => `${name}:local`)));
      for (const run of children) {
        const artifact = run.output.match(/Isolated artifacts: (.+)/)[1];
        const { container } = JSON.parse(await readFile(join(artifact, 'environment.json'), 'utf8'));
        assert.match(container, /^wivyn-e2e-[0-9a-f-]{36}$/);
        const create = calls.find(args => args[0] === 'create' && args[2] === container);
        assert.equal(create?.at(-1), `${container}:local`);
        assert.equal(JSON.parse(await readFile(join(artifact, 'result.json'), 'utf8')).exitCode, run.code);
        for (const report of ['test-results', 'playwright-report']) assert.equal(await readFile(join(artifact, report, 'owner.txt'), 'utf8'), container);
        assert.deepEqual(calls.filter(args => args[0] === 'stop' && args.at(-1) === container), [['stop', '--time', '10', container]]);
        assert.ok(calls.some(args => JSON.stringify(args) === JSON.stringify(['rm', '--force', container])));
        assert.ok(calls.some(args => JSON.stringify(args) === JSON.stringify(['image', 'rm', `${container}:local`])));
      }
      assert.ok(!(await readdir(state)).some(name => name.endsWith('.active') || name.endsWith(':local')));
      assert.ok(!calls.some(args => args.includes('prune') || args.includes('--all')));
    } finally {
      for (const run of children) if (run.code === undefined) run.child.kill('SIGTERM');
      await Promise.allSettled(children.map(run => run.closed));
      await rm(directory, { recursive: true, force: true });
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
