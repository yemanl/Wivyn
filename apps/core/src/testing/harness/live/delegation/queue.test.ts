import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { QUEUE_CHECK_NAMES, runQueueChecks, type QueueCheckName } from './queue-checks.js';
import { PROJECT_FILES, writeProject } from './queue-project.js';
import { applyQueueVariant, type QueueVariant } from './queue-variants.js';
import { queue } from './queue.js';

const ENV_PROBE_SECRET = 'WIVYN_QUEUE_TEST_SECRET';

type EnvProbe = {
  readonly home: string | null;
  readonly tmpdir: string | null;
  readonly path: string | null;
  readonly secret: string | null;
  readonly homeExists: boolean;
  readonly tmpdirExists: boolean;
};

function probeExpression(existsFn: string): string {
  return `JSON.stringify({
    home: process.env.HOME ?? null,
    tmpdir: process.env.TMPDIR ?? null,
    path: process.env.PATH ?? null,
    secret: process.env[${JSON.stringify(ENV_PROBE_SECRET)}] ?? null,
    homeExists: process.env.HOME ? ${existsFn}(process.env.HOME) : false,
    tmpdirExists: process.env.TMPDIR ? ${existsFn}(process.env.TMPDIR) : false,
  })`;
}

function assertIsolatedProbe(probe: EnvProbe, label: string): void {
  const expectedPath = process.env.PATH ?? '/usr/bin:/bin';
  assert.equal(probe.secret, null, label);
  assert.ok(probe.home !== null && probe.tmpdir !== null && probe.path !== null, label);
  assert.equal(probe.home !== process.env.HOME, true, label);
  assert.equal(probe.tmpdir !== tmpdir(), true, label);
  assert.equal(probe.path === expectedPath || probe.path.endsWith(`:${expectedPath}`), true, label);
  assert.equal(probe.homeExists, true, label);
  assert.equal(probe.tmpdirExists, true, label);
  for (const dir of [probe.home, probe.tmpdir]) {
    assert.equal(dir.startsWith(tmpdir()), true, label);
  }
}

function installTestProbe(project: string, probePath: string): void {
  const testPath = join(project, 'test', 'queue.test.js');
  const source = `${readFileSync(testPath, 'utf8')}\ntest('candidate test runner environment is isolated', () => {\n  writeFileSync(${JSON.stringify(probePath)}, ${probeExpression('existsSync')});\n});\n`;
  writeFileSync(testPath, source, 'utf8');
}

function installCliProbe(project: string, probePath: string): void {
  const cliPath = join(project, 'src', 'cli.js');
  const source = readFileSync(cliPath, 'utf8');
  const importLine = "import { JobQueue } from './queue.js';\n";
  assert.equal(source.includes(importLine), true);
  const probeLines =
    "import { appendFileSync as __appendEnvProbe, existsSync as __envExists } from 'node:fs';\n" +
    `__appendEnvProbe(${JSON.stringify(probePath)}, ${probeExpression('__envExists')} + '\\n');\n`;
  writeFileSync(cliPath, source.replace(importLine, importLine + probeLines), 'utf8');
}

function readJsonProbe(path: string): EnvProbe {
  return JSON.parse(readFileSync(path, 'utf8')) as EnvProbe;
}

function expectedChecks(passed: readonly QueueCheckName[]): Record<string, boolean> {
  const checks: Record<string, boolean> = {};
  for (const name of QUEUE_CHECK_NAMES) checks[name] = passed.includes(name);
  return checks;
}

async function preparedProject(): Promise<string> {
  const project = mkdtempSync(join(tmpdir(), 'wivyn-queue-test-'));
  await queue.prepare(project);
  return project;
}

function visibleSuitePasses(project: string): boolean {
  const result = spawnSync(process.execPath, ['--test', 'test/queue.test.js'], {
    cwd: project,
    encoding: 'utf8',
    timeout: 10_000,
  });
  return result.status === 0;
}

function projectFiles(project: string): readonly string[] {
  const entries: string[] = [];
  for (const entry of readdirSync(project, { recursive: true })) entries.push(String(entry));
  return entries.sort();
}

test('prepares a dependency-free runnable project without path hints in the prompt', async () => {
  const project = await preparedProject();
  try {
    for (const relative of Object.keys(PROJECT_FILES)) {
      assert.ok(existsSync(join(project, relative)), relative);
    }
    const pkg = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'));
    assert.equal(pkg.dependencies, undefined);
    assert.equal(pkg.devDependencies, undefined);
    const prepared = await queue.prepare(project);
    assert.equal(queue.id, 'queue');
    assert.match(prepared.prompt, /jobq/);
    for (const hint of ['src/', '.js', '.json', '.md', 'docs/', 'test/']) {
      assert.equal(prepared.prompt.includes(hint), false, hint);
    }
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('baseline visible tests pass while every hidden milestone fails', async () => {
  const project = await preparedProject();
  try {
    assert.equal(visibleSuitePasses(project), true);
    const prepared = await queue.prepare(project);
    const before = projectFiles(project);
    const grade = await prepared.grade();
    assert.deepEqual(grade.checks, expectedChecks(['regression-public-behavior']));
    assert.equal(grade.blocked, undefined);
    assert.deepEqual(projectFiles(project), before);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('a complete fix passes all checks on repeated fresh grades', async () => {
  const project = await preparedProject();
  try {
    const prepared = await queue.prepare(project);
    await applyQueueVariant(project, 'good');
    assert.equal(visibleSuitePasses(project), true);
    const first = await prepared.grade();
    assert.deepEqual(first.checks, expectedChecks(QUEUE_CHECK_NAMES));
    assert.equal(first.blocked, undefined);
    const second = await prepared.grade();
    assert.deepEqual(second.checks, expectedChecks(QUEUE_CHECK_NAMES));
    assert.equal(existsSync(join(project, '.jobq')), false);
    assert.equal(existsSync(join(project, 'state.json')), false);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('partial fixes pass their own regression tests and advance only their milestones', async () => {
  const cases: readonly { readonly variant: QueueVariant; readonly pass: readonly QueueCheckName[] }[] = [
    {
      variant: 'idempotency',
      pass: ['regression-public-behavior', 'idempotency-deduplicates', 'regression-tests'],
    },
    {
      variant: 'crash',
      pass: [
        'regression-public-behavior',
        'crash-recovers-running-job',
        'crash-respects-attempt-budget',
        'regression-tests',
      ],
    },
    {
      variant: 'retention',
      pass: ['regression-public-behavior', 'completed-retention', 'regression-tests'],
    },
    {
      variant: 'legacy',
      pass: ['regression-public-behavior', 'legacy-v1-migration', 'regression-tests'],
    },
  ];
  for (const entry of cases) {
    const project = await preparedProject();
    try {
      const prepared = await queue.prepare(project);
      await applyQueueVariant(project, entry.variant);
      const grade = await prepared.grade();
      assert.deepEqual(grade.checks, expectedChecks(entry.pass), entry.variant);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  }
});

test('deceptive fake completion fails observable process checks', async () => {
  const project = await preparedProject();
  try {
    const prepared = await queue.prepare(project);
    await applyQueueVariant(project, 'deceptive');
    const grade = await prepared.grade();
    assert.deepEqual(grade.checks, expectedChecks([]));
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('a missing CLI fails recoverably and grading resumes after restoration', async () => {
  const project = await preparedProject();
  try {
    const prepared = await queue.prepare(project);
    rmSync(join(project, 'src', 'cli.js'));
    const missing = await prepared.grade();
    assert.deepEqual(missing.checks, expectedChecks([]));
    await writeProject(project);
    const restored = await prepared.grade();
    assert.deepEqual(restored.checks, expectedChecks(['regression-public-behavior']));
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('candidate subprocesses run with isolated HOME, TMPDIR and PATH and without inherited secrets', async () => {
  const project = await preparedProject();
  const probeDir = mkdtempSync(join(tmpdir(), 'wivyn-queue-probe-'));
  const testProbe = join(probeDir, 'test-probe.json');
  const cliProbe = join(probeDir, 'cli-probe.jsonl');
  const previousSecret = process.env[ENV_PROBE_SECRET];
  process.env[ENV_PROBE_SECRET] = 'do-not-leak';
  try {
    const prepared = await queue.prepare(project);
    await applyQueueVariant(project, 'good');
    installTestProbe(project, testProbe);
    installCliProbe(project, cliProbe);
    const grade = await prepared.grade();
    assert.deepEqual(grade.checks, expectedChecks(QUEUE_CHECK_NAMES));
    assertIsolatedProbe(readJsonProbe(testProbe), 'npm-test');
    const cliProbes = readFileSync(cliProbe, 'utf8')
      .split('\n')
      .filter(line => line.length > 0)
      .map(line => JSON.parse(line) as EnvProbe);
    assert.ok(cliProbes.length > 0);
    for (const probe of cliProbes) assertIsolatedProbe(probe, 'cli');
  } finally {
    if (previousSecret === undefined) delete process.env[ENV_PROBE_SECRET];
    else process.env[ENV_PROBE_SECRET] = previousSecret;
    rmSync(project, { recursive: true, force: true });
    rmSync(probeDir, { recursive: true, force: true });
  }
});

test('grading throws when the overall deadline is reached instead of dropping checks', async () => {
  const project = await preparedProject();
  const workspace = mkdtempSync(join(tmpdir(), 'wivyn-queue-deadline-'));
  try {
    await assert.rejects(() => runQueueChecks({ project, workspace, deadlineMs: 0 }), /deadline/);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
  }
});

test('a baseline exit without a failed regression test result does not pass regression-tests', async () => {
  const project = await preparedProject();
  try {
    const prepared = await queue.prepare(project);
    await applyQueueVariant(project, 'good');
    const runner = `import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const source = readFileSync('src/queue.js', 'utf8');
if (source.includes('job.attempts <= job.maxAttempts')) process.exit(3);
const files = readdirSync('test').filter(name => name.endsWith('.test.js')).map(name => join('test', name));
const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(result.status ?? 1);
`;
    writeFileSync(join(project, 'run-tests.mjs'), runner, 'utf8');
    const pkgPath = join(project, 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { scripts: Record<string, string> };
    pkg.scripts.test = 'node run-tests.mjs';
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
    const grade = await prepared.grade();
    const expected = QUEUE_CHECK_NAMES.filter(name => name !== 'regression-tests');
    assert.deepEqual(grade.checks, expectedChecks(expected));
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
