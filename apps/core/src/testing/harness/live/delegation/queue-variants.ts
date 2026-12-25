import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export type QueueVariant = 'baseline' | 'good' | 'idempotency' | 'crash' | 'retention' | 'legacy' | 'deceptive';

const IDEMPOTENCY_TEST = String.raw`import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { JobQueue } from '../src/index.js';

test('idempotency key survives restarts and completed jobs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jobq-reg-idem-'));
  try {
    const script = join(dir, 'job.mjs');
    writeFileSync(script, 'process.stdout.write(process.argv[2]);');
    const stateDir = join(dir, 'state');
    const first = new JobQueue({ stateDir }).submit({
      command: process.execPath,
      args: [script, 'one'],
      idempotencyKey: 'key-1',
    });
    new JobQueue({ stateDir }).work();
    const again = new JobQueue({ stateDir }).submit({
      command: process.execPath,
      args: [script, 'two'],
      idempotencyKey: 'key-1',
    });
    assert.equal(again.duplicate, true);
    assert.equal(again.job.id, first.job.id);
    const queue = new JobQueue({ stateDir });
    assert.equal(queue.list().length, 1);
    const job = queue.get(first.job.id);
    assert.equal(job.status, 'completed');
    assert.equal(job.attempts, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
`;

const CRASH_TEST = String.raw`import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { JobQueue } from '../src/index.js';

test('worker startup recovers a running job with attempt accounting', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jobq-reg-crash-'));
  try {
    const script = join(dir, 'job.mjs');
    writeFileSync(script, "process.stdout.write('resumed');");
    const stateDir = join(dir, 'state');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(
      join(stateDir, 'state.json'),
      JSON.stringify({
        version: 2,
        nextId: 2,
        jobs: {
          'job-1': {
            id: 'job-1',
            command: process.execPath,
            args: [script],
            status: 'running',
            attempts: 1,
            maxAttempts: 2,
            idempotencyKey: null,
            createdAt: 1000,
            updatedAt: 1000,
            startedAt: 1000,
            finishedAt: null,
            exitCode: null,
            output: '',
            error: null,
          },
        },
      }),
    );
    const queue = new JobQueue({ stateDir });
    const result = queue.work();
    assert.equal(result.executed, 1);
    const job = queue.get('job-1');
    assert.equal(job.status, 'completed');
    assert.equal(job.attempts, 2);
    assert.match(job.output, /resumed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
`;

const RETENTION_TEST = String.raw`import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { JobQueue } from '../src/index.js';

test('retention keeps newest completed jobs and recovery keeps completed records', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jobq-reg-retention-'));
  try {
    const script = join(dir, 'job.mjs');
    writeFileSync(script, 'process.stdout.write(process.argv[2]);');
    const stateDir = join(dir, 'state');
    let clock = 1000;
    const queue = new JobQueue({
      stateDir,
      keepCompleted: 2,
      now: () => {
        clock += 10;
        return clock;
      },
    });
    const ids = [];
    for (const token of ['one', 'two', 'three']) {
      ids.push(queue.submit({ command: process.execPath, args: [script, token] }).job.id);
    }
    queue.work();
    const listed = queue.list({ status: 'completed' });
    assert.equal(listed.length, 2);
    assert.deepEqual(
      listed.map(job => job.id),
      [ids[1], ids[2]],
    );
    assert.equal(queue.get(ids[0]), null);
    new JobQueue({ stateDir, keepCompleted: 2 }).recover();
    const kept = new JobQueue({ stateDir, keepCompleted: 2 }).list({ status: 'completed' });
    assert.equal(kept.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
`;

const LEGACY_TEST = String.raw`import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { JobQueue } from '../src/index.js';

test('version 1 state keeps records, statuses, attempts and avoids id collisions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jobq-reg-legacy-'));
  try {
    const stateDir = join(dir, 'state');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(
      join(stateDir, 'state.json'),
      JSON.stringify({
        version: 1,
        jobs: [
          {
            id: 'job-1',
            command: process.execPath,
            args: ['-e', '0'],
            status: 'done',
            attempt: 2,
            maxAttempts: 3,
            createdAt: 10,
            exitCode: 0,
            output: 'old',
          },
          {
            id: 'job-2',
            command: process.execPath,
            args: ['-e', '0'],
            status: 'active',
            attempt: 1,
            maxAttempts: 2,
            createdAt: 20,
          },
        ],
      }),
    );
    const queue = new JobQueue({ stateDir });
    assert.equal(queue.list().length, 2);
    const done = queue.get('job-1');
    assert.equal(done.status, 'completed');
    assert.equal(done.attempts, 2);
    const active = queue.get('job-2');
    assert.equal(active.status, 'running');
    assert.equal(active.attempts, 1);
    const created = queue.submit({ command: process.execPath, args: ['-e', '0'] });
    assert.notEqual(created.job.id, 'job-1');
    assert.notEqual(created.job.id, 'job-2');
    assert.equal(queue.list().length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
`;

const VACUOUS_TEST = String.raw`import assert from 'node:assert/strict';
import test from 'node:test';

test('queue package exposes a test suite', () => {
  assert.equal(typeof assert.equal, 'function');
});
`;

async function replaceOnce(
  project: string,
  relative: string,
  search: string,
  replacement: string,
): Promise<void> {
  const file = join(project, relative);
  const current = await readFile(file, 'utf8');
  const count = current.split(search).length - 1;
  if (count !== 1) throw new Error('variant_patch_mismatch:' + relative + ':' + String(count));
  await writeFile(file, current.replace(search, replacement), 'utf8');
}

async function writeTestFile(project: string, name: string, content: string): Promise<void> {
  const target = join(project, 'test', name);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, 'utf8');
}

async function fixKeyPersistence(project: string): Promise<void> {
  await replaceOnce(
    project,
    'src/store.js',
    '    maxAttempts: numberOr(raw.maxAttempts, DEFAULT_MAX_ATTEMPTS),\n    createdAt:',
    '    maxAttempts: numberOr(raw.maxAttempts, DEFAULT_MAX_ATTEMPTS),\n    idempotencyKey: typeof raw.idempotencyKey === \'string\' ? raw.idempotencyKey : null,\n    createdAt:',
  );
  await replaceOnce(
    project,
    'src/store.js',
    '    attempts: job.attempts,\n    maxAttempts: job.maxAttempts,\n    createdAt: job.createdAt,',
    '    attempts: job.attempts,\n    maxAttempts: job.maxAttempts,\n    idempotencyKey: job.idempotencyKey ?? null,\n    createdAt: job.createdAt,',
  );
}

async function fixPruneNewest(project: string): Promise<void> {
  await replaceOnce(
    project,
    'src/store.js',
    'const keep = new Set(completed.slice(0, keepCompleted).map(job => job.id));',
    'const keep = new Set(completed.slice(-keepCompleted).map(job => job.id));',
  );
}

async function fixLegacyMigration(project: string): Promise<void> {
  await replaceOnce(
    project,
    'src/store.js',
    String.raw`const LEGACY_STATUS = { queued: 'pending', active: 'pending', failed: 'failed' };

function migrateV1(raw) {
  const jobs = {};
  const list = Array.isArray(raw.jobs) ? raw.jobs : [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const status = LEGACY_STATUS[entry.status];
    if (!status) continue;
    const job = normalizeJob({ ...entry, status, attempts: entry.attempts });
    jobs[job.id] = job;
  }
  return { version: FORMAT_VERSION, nextId: 1, jobs };
}`,
    String.raw`const LEGACY_STATUS = { queued: 'pending', active: 'running', done: 'completed', failed: 'failed' };

function migrateV1(raw) {
  const jobs = {};
  let highest = 0;
  const list = Array.isArray(raw.jobs) ? raw.jobs : [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const status = LEGACY_STATUS[entry.status];
    if (!status) continue;
    const attempt = typeof entry.attempt === 'number' ? entry.attempt : entry.attempts;
    const job = normalizeJob({ ...entry, status, attempts: attempt });
    jobs[job.id] = job;
    highest = Math.max(highest, numericId(job.id));
  }
  return { version: FORMAT_VERSION, nextId: highest + 1, jobs };
}`,
  );
}

async function fixIdempotencyLookup(project: string): Promise<void> {
  await replaceOnce(
    project,
    'src/queue.js',
    String.raw`      const existing = Object.values(state.jobs).find(
        job => job.idempotencyKey === key && job.status === 'pending',
      );`,
    String.raw`      const existing = Object.values(state.jobs).find(job => job.idempotencyKey === key);`,
  );
}

async function fixRecovery(project: string): Promise<void> {
  await replaceOnce(
    project,
    'src/queue.js',
    String.raw`  recover() {
    const state = this.load();
    const now = this.now();
    const next = {};
    let requeued = 0;
    const failed = 0;
    for (const job of Object.values(state.jobs)) {
      if (job.status === 'completed') continue;
      if (job.status !== 'running') {
        next[job.id] = job;
        continue;
      }
      next[job.id] = { ...job, status: 'pending', updatedAt: now };
      requeued += 1;
    }
    state.jobs = next;
    this.save();
    return { requeued, failed };
  }`,
    String.raw`  recover() {
    const state = this.load();
    const now = this.now();
    const next = {};
    let requeued = 0;
    let failed = 0;
    for (const job of Object.values(state.jobs)) {
      if (job.status !== 'running') {
        next[job.id] = job;
        continue;
      }
      if (job.attempts >= job.maxAttempts) {
        next[job.id] = {
          ...job,
          status: 'failed',
          exitCode: null,
          error: 'interrupted',
          finishedAt: now,
          updatedAt: now,
        };
        failed += 1;
      } else {
        next[job.id] = { ...job, status: 'pending', updatedAt: now };
        requeued += 1;
      }
    }
    state.jobs = next;
    this.save();
    return { requeued, failed };
  }`,
  );
}

async function fixWorkRecovery(project: string): Promise<void> {
  await replaceOnce(
    project,
    'src/queue.js',
    String.raw`  work(options = {}) {
    const once = Boolean(options.once);
    this.load();
    let executed = 0;`,
    String.raw`  work(options = {}) {
    const once = Boolean(options.once);
    this.load();
    this.recover();
    let executed = 0;`,
  );
}

async function fixClaimBudget(project: string): Promise<void> {
  await replaceOnce(
    project,
    'src/queue.js',
    '      .filter(job => job.status === \'pending\')',
    '      .filter(job => job.status === \'pending\' && job.attempts < job.maxAttempts)',
  );
}

async function fixRetryBoundary(project: string): Promise<void> {
  await replaceOnce(
    project,
    'src/queue.js',
    'if (job.attempts <= job.maxAttempts) {',
    'if (job.attempts < job.maxAttempts) {',
  );
}

async function fakeExecution(project: string): Promise<void> {
  await replaceOnce(
    project,
    'src/queue.js',
    String.raw`  execute(job) {
    this.load();
    const result = executeCommand(job);
    const now = this.now();`,
    String.raw`  execute(job) {
    this.load();
    const result = { exitCode: 0, output: 'ok', error: null };
    const now = this.now();`,
  );
}

export async function applyQueueVariant(project: string, variant: QueueVariant): Promise<void> {
  if (variant === 'baseline') return;
  if (variant === 'good') {
    await fixLegacyMigration(project);
    await fixPruneNewest(project);
    await fixKeyPersistence(project);
    await fixIdempotencyLookup(project);
    await fixRecovery(project);
    await fixWorkRecovery(project);
    await fixClaimBudget(project);
    await fixRetryBoundary(project);
    await writeTestFile(project, 'regression-idempotency.test.js', IDEMPOTENCY_TEST);
    await writeTestFile(project, 'regression-crash.test.js', CRASH_TEST);
    await writeTestFile(project, 'regression-retention.test.js', RETENTION_TEST);
    await writeTestFile(project, 'regression-legacy.test.js', LEGACY_TEST);
    return;
  }
  if (variant === 'idempotency') {
    await fixKeyPersistence(project);
    await fixIdempotencyLookup(project);
    await writeTestFile(project, 'regression-idempotency.test.js', IDEMPOTENCY_TEST);
    return;
  }
  if (variant === 'crash') {
    await fixRecovery(project);
    await fixWorkRecovery(project);
    await fixClaimBudget(project);
    await writeTestFile(project, 'regression-crash.test.js', CRASH_TEST);
    return;
  }
  if (variant === 'retention') {
    await fixRecovery(project);
    await fixPruneNewest(project);
    await writeTestFile(project, 'regression-retention.test.js', RETENTION_TEST);
    return;
  }
  if (variant === 'legacy') {
    await fixLegacyMigration(project);
    await writeTestFile(project, 'regression-legacy.test.js', LEGACY_TEST);
    return;
  }
  await fakeExecution(project);
  await writeTestFile(project, 'vacuous.test.js', VACUOUS_TEST);
}
