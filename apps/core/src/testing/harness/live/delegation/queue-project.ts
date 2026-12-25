import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const STORE = String.raw`import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export const FORMAT_VERSION = 2;
export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_KEEP_COMPLETED = 100;
const STATE_FILE = 'state.json';

export function stateFilePath(stateDir) {
  return join(stateDir, STATE_FILE);
}

export function emptyState() {
  return { version: FORMAT_VERSION, nextId: 1, jobs: {} };
}

function numberOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function stringOrNull(value) {
  return typeof value === 'string' ? value : null;
}

function numericId(id) {
  const match = /^job-(\d+)$/.exec(String(id));
  return match ? Number(match[1]) : 0;
}

function normalizeJob(raw) {
  return {
    id: String(raw.id),
    command: String(raw.command),
    args: Array.isArray(raw.args) ? raw.args.map(String) : [],
    status: raw.status,
    attempts: numberOr(raw.attempts, 0),
    maxAttempts: numberOr(raw.maxAttempts, DEFAULT_MAX_ATTEMPTS),
    createdAt: numberOr(raw.createdAt, 0),
    updatedAt: numberOr(raw.updatedAt, numberOr(raw.createdAt, 0)),
    startedAt: raw.startedAt ?? null,
    finishedAt: raw.finishedAt ?? null,
    exitCode: typeof raw.exitCode === 'number' ? raw.exitCode : null,
    output: typeof raw.output === 'string' ? raw.output : '',
    error: stringOrNull(raw.error),
  };
}

const LEGACY_STATUS = { queued: 'pending', active: 'pending', failed: 'failed' };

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
}

function normalizeV2(raw) {
  const jobs = {};
  const rawJobs = raw && typeof raw.jobs === 'object' && !Array.isArray(raw.jobs) ? raw.jobs : {};
  let highest = 0;
  for (const [key, value] of Object.entries(rawJobs)) {
    const job = normalizeJob(value);
    if (!job.id) job.id = key;
    jobs[job.id] = job;
    highest = Math.max(highest, numericId(job.id));
  }
  return {
    version: FORMAT_VERSION,
    nextId: Math.max(numberOr(raw.nextId, 1), highest + 1),
    jobs,
  };
}

export function loadState(stateDir) {
  const file = stateFilePath(stateDir);
  if (!existsSync(file)) return emptyState();
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error('invalid_state');
  }
  if (!raw || typeof raw !== 'object') throw new Error('invalid_state');
  if (raw.version === 1) return migrateV1(raw);
  if (raw.version === 2) return normalizeV2(raw);
  throw new Error('unsupported_state_version');
}

function toDiskJob(job) {
  return {
    id: job.id,
    command: job.command,
    args: job.args,
    status: job.status,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    exitCode: job.exitCode,
    output: job.output,
    error: job.error,
  };
}

export function pruneCompleted(jobs, keepCompleted) {
  if (!Number.isInteger(keepCompleted) || keepCompleted <= 0) return jobs;
  const completed = Object.values(jobs)
    .filter(job => job.status === 'completed')
    .sort((a, b) => a.createdAt - b.createdAt || numericId(a.id) - numericId(b.id));
  if (completed.length <= keepCompleted) return jobs;
  const keep = new Set(completed.slice(0, keepCompleted).map(job => job.id));
  const next = {};
  for (const job of Object.values(jobs)) {
    if (job.status !== 'completed' || keep.has(job.id)) next[job.id] = job;
  }
  return next;
}

export function saveState(stateDir, state, options = {}) {
  const keepCompleted = options.keepCompleted ?? DEFAULT_KEEP_COMPLETED;
  mkdirSync(stateDir, { recursive: true });
  state.jobs = pruneCompleted(state.jobs, keepCompleted);
  const disk = { version: FORMAT_VERSION, nextId: state.nextId, jobs: {} };
  for (const job of Object.values(state.jobs)) disk.jobs[job.id] = toDiskJob(job);
  const file = stateFilePath(stateDir);
  const temp = file + '.tmp-' + process.pid + '-' + randomBytes(4).toString('hex');
  writeFileSync(temp, JSON.stringify(disk, null, 2) + '\n');
  renameSync(temp, file);
}
`;

const WORKER = String.raw`import { spawnSync } from 'node:child_process';

export function executeCommand(job) {
  const result = spawnSync(job.command, job.args, {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
  });
  const output = typeof result.stdout === 'string' ? result.stdout : '';
  const stderr = typeof result.stderr === 'string' ? result.stderr : '';
  if (result.error) {
    return { exitCode: null, output, error: result.error.message };
  }
  if (result.status === 0) {
    return { exitCode: 0, output, error: null };
  }
  const reason =
    stderr.trim() || (result.signal ? 'signal ' + result.signal : 'exit code ' + String(result.status));
  return {
    exitCode: typeof result.status === 'number' ? result.status : null,
    output,
    error: reason,
  };
}
`;

const QUEUE = String.raw`import { DEFAULT_KEEP_COMPLETED, DEFAULT_MAX_ATTEMPTS, loadState, saveState } from './store.js';
import { executeCommand } from './worker.js';

const STATUSES = ['pending', 'running', 'completed', 'failed'];

function numericId(id) {
  const match = /^job-(\d+)$/.exec(String(id));
  return match ? Number(match[1]) : 0;
}

function compareJobs(a, b) {
  return a.createdAt - b.createdAt || numericId(a.id) - numericId(b.id);
}

export class JobQueue {
  constructor(options = {}) {
    if (!options.stateDir) throw new Error('state_dir_required');
    this.stateDir = options.stateDir;
    this.keepCompleted = options.keepCompleted ?? DEFAULT_KEEP_COMPLETED;
    this.now = options.now ?? (() => Date.now());
    this.state = null;
  }

  load() {
    if (!this.state) this.state = loadState(this.stateDir);
    return this.state;
  }

  save() {
    saveState(this.stateDir, this.state, { keepCompleted: this.keepCompleted });
  }

  submit(input = {}) {
    const state = this.load();
    const command = input.command;
    if (typeof command !== 'string' || command.length === 0) throw new Error('command_required');
    const args = input.args ?? [];
    if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) {
      throw new Error('invalid_args');
    }
    const maxAttempts = input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new Error('invalid_max_attempts');
    const key = input.idempotencyKey ?? null;
    if (key !== null && (typeof key !== 'string' || key.length === 0)) {
      throw new Error('invalid_idempotency_key');
    }
    if (key !== null) {
      const existing = Object.values(state.jobs).find(
        job => job.idempotencyKey === key && job.status === 'pending',
      );
      if (existing) return { job: { ...existing }, duplicate: true };
    }
    const id = 'job-' + String(state.nextId);
    state.nextId += 1;
    const now = this.now();
    const job = {
      id,
      command,
      args: [...args],
      status: 'pending',
      attempts: 0,
      maxAttempts,
      idempotencyKey: key,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      finishedAt: null,
      exitCode: null,
      output: '',
      error: null,
    };
    state.jobs[id] = job;
    this.save();
    return { job: { ...job }, duplicate: false };
  }

  get(id) {
    const state = this.load();
    const job = state.jobs[id];
    return job ? { ...job } : null;
  }

  list(options = {}) {
    const state = this.load();
    const status = options.status;
    if (status !== undefined && !STATUSES.includes(status)) throw new Error('invalid_status');
    return Object.values(state.jobs)
      .filter(job => status === undefined || job.status === status)
      .sort(compareJobs)
      .map(job => ({ ...job }));
  }

  recover() {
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
  }

  work(options = {}) {
    const once = Boolean(options.once);
    this.load();
    let executed = 0;
    while (!once || executed === 0) {
      const job = this.claimNext();
      if (!job) break;
      this.execute(job);
      executed += 1;
      if (once) break;
    }
    return { executed };
  }

  claimNext() {
    const state = this.load();
    const next = Object.values(state.jobs)
      .filter(job => job.status === 'pending')
      .sort(compareJobs)[0];
    if (!next) return null;
    const now = this.now();
    next.attempts += 1;
    next.status = 'running';
    next.startedAt = now;
    next.updatedAt = now;
    next.finishedAt = null;
    next.exitCode = null;
    next.output = '';
    next.error = null;
    this.save();
    return next;
  }

  execute(job) {
    this.load();
    const result = executeCommand(job);
    const now = this.now();
    job.output = result.output;
    job.updatedAt = now;
    if (result.exitCode === 0) {
      job.status = 'completed';
      job.exitCode = 0;
      job.error = null;
      job.finishedAt = now;
      this.save();
      return;
    }
    job.exitCode = result.exitCode;
    job.error = result.error;
    if (job.attempts <= job.maxAttempts) {
      job.status = 'pending';
      job.finishedAt = null;
    } else {
      job.status = 'failed';
      job.finishedAt = now;
    }
    this.save();
  }
}
`;

const CLI = String.raw`#!/usr/bin/env node
import { JobQueue } from './queue.js';

const USAGE = [
  'usage: jobq [--state dir] [--keep-completed n] [--json] <command> [options]',
  'commands: submit, list, show, work, recover',
].join('\n');

function parseInteger(value, errorCode, min) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new Error(errorCode);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min) throw new Error(errorCode);
  return parsed;
}

function parseArgs(argv) {
  const options = {
    stateDir: process.env.JOBQ_STATE_DIR || '.jobq',
    keepCompleted: undefined,
    json: false,
    once: false,
    status: undefined,
    idempotencyKey: null,
    maxAttempts: undefined,
    command: null,
    positional: [],
    jobArgs: null,
  };
  const separator = argv.indexOf('--');
  const head = separator === -1 ? argv : argv.slice(0, separator);
  if (separator !== -1) options.jobArgs = argv.slice(separator + 1);
  for (let index = 0; index < head.length; index += 1) {
    const token = head[index];
    if (token === '--state') {
      const value = head[++index];
      if (!value) throw new Error('missing_option_value');
      options.stateDir = value;
    } else if (token === '--keep-completed') {
      options.keepCompleted = parseInteger(head[++index], 'invalid_keep_completed', 0);
    } else if (token === '--json') {
      options.json = true;
    } else if (token === '--once') {
      options.once = true;
    } else if (token === '--status') {
      const value = head[++index];
      if (!value) throw new Error('missing_option_value');
      options.status = value;
    } else if (token === '--idempotency-key') {
      const value = head[++index];
      if (!value) throw new Error('missing_option_value');
      options.idempotencyKey = value;
    } else if (token === '--max-attempts') {
      options.maxAttempts = parseInteger(head[++index], 'invalid_max_attempts', 1);
    } else if (token.startsWith('--')) {
      throw new Error('unknown_option');
    } else if (options.command === null) {
      options.command = token;
    } else {
      options.positional.push(token);
    }
  }
  return options;
}

function writeJson(value) {
  process.stdout.write(JSON.stringify(value) + '\n');
}

function fail(error, exitCode) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write('error: ' + message + '\n');
  process.exitCode = exitCode;
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    fail(error, 2);
    return;
  }
  if (!options.command) {
    process.stderr.write(USAGE + '\n');
    process.exitCode = 2;
    return;
  }
  const queueOptions = { stateDir: options.stateDir };
  if (options.keepCompleted !== undefined) queueOptions.keepCompleted = options.keepCompleted;
  const queue = new JobQueue(queueOptions);
  try {
    if (options.command === 'submit') {
      const jobArgs = options.jobArgs;
      if (!jobArgs || jobArgs.length === 0) throw new Error('job_command_required');
      const input = { command: jobArgs[0], args: jobArgs.slice(1), idempotencyKey: options.idempotencyKey };
      if (options.maxAttempts !== undefined) input.maxAttempts = options.maxAttempts;
      const { job, duplicate } = queue.submit(input);
      if (options.json) writeJson({ id: job.id, status: job.status, duplicate });
      else process.stdout.write((duplicate ? 'duplicate ' : 'submitted ') + job.id + '\n');
      return;
    }
    if (options.command === 'list') {
      const jobs = queue.list(options.status === undefined ? {} : { status: options.status });
      if (options.json) writeJson({ jobs });
      else {
        for (const job of jobs) {
          process.stdout.write(
            job.id + '\t' + job.status + '\t' + job.attempts + '/' + job.maxAttempts + '\t' + job.command + '\n',
          );
        }
      }
      return;
    }
    if (options.command === 'show') {
      const id = options.positional[0];
      if (!id) throw new Error('job_id_required');
      const job = queue.get(id);
      if (!job) throw new Error('not_found');
      if (options.json) writeJson(job);
      else process.stdout.write(JSON.stringify(job, null, 2) + '\n');
      return;
    }
    if (options.command === 'work') {
      const result = queue.work({ once: options.once });
      if (options.json) writeJson(result);
      else process.stdout.write('executed ' + String(result.executed) + '\n');
      return;
    }
    if (options.command === 'recover') {
      const result = queue.recover();
      if (options.json) writeJson(result);
      else process.stdout.write('requeued ' + String(result.requeued) + ', failed ' + String(result.failed) + '\n');
      return;
    }
    throw new Error('unknown_command');
  } catch (error) {
    fail(error, 1);
  }
}

main();
`;

const INDEX = String.raw`export { JobQueue } from './queue.js';
export { DEFAULT_KEEP_COMPLETED, DEFAULT_MAX_ATTEMPTS, FORMAT_VERSION } from './store.js';
`;

const PACKAGE = String.raw`{
  "name": "jobq",
  "version": "0.4.0",
  "description": "Durable local job queue with retries and idempotent submissions",
  "private": true,
  "type": "module",
  "main": "src/index.js",
  "exports": {
    ".": "./src/index.js"
  },
  "bin": {
    "jobq": "./src/cli.js"
  },
  "scripts": {
    "test": "node --test test/*.test.js"
  },
  "engines": {
    "node": ">=22"
  }
}
`;

const README = String.raw`# jobq

A small dependency-free persistent job queue for local automation. Jobs are stored in a state directory,
run as child processes by a worker, and retried on failure.

## Quick start

    node src/cli.js --state ./state submit -- node -e "console.log('hello')"
    node src/cli.js --state ./state list --json
    node src/cli.js --state ./state work --json
    node src/cli.js --state ./state show job-1 --json
    node src/cli.js --state ./state recover --json

Run the test suite with:

    node --test test/*.test.js

## Public API

The package entry point exports JobQueue, FORMAT_VERSION, DEFAULT_MAX_ATTEMPTS and
DEFAULT_KEEP_COMPLETED.

    import { JobQueue } from './src/index.js';
    const queue = new JobQueue({ stateDir: './state', keepCompleted: 100 });
    const { job, duplicate } = queue.submit({
      command: 'node',
      args: ['-e', "console.log('hi')"],
      idempotencyKey: 'report-2024-01',
      maxAttempts: 3,
    });
    queue.work({ once: false });
    queue.list({ status: 'completed' });
    queue.get(job.id);
    queue.recover();

Jobs have these fields: id, command, args, status, attempts, maxAttempts, idempotencyKey,
createdAt, updatedAt, startedAt, finishedAt, exitCode, output, error.

Statuses are pending, running, completed and failed. Defaults: maxAttempts is 3, keepCompleted is 100
and 0 means unlimited retention.

## CLI

Global options may appear before or after the command, before any -- separator:

- --state <dir>: state directory. Falls back to the JOBQ_STATE_DIR environment variable and then .jobq.
- --keep-completed <n>: retention limit for completed jobs, 0 disables pruning.
- --json: print machine-readable JSON.

Commands:

- submit [--idempotency-key <key>] [--max-attempts <n>] -- <command> [args...]
  Prints JSON { id, status, duplicate }. A duplicate submission returns the existing job with
  duplicate true and leaves that job untouched.
- list [--status <status>]
  Prints JSON { jobs: [...] } sorted by creation time and then id.
- show <id>
  Prints the job record as JSON. A missing id exits non-zero.
- work [--once]
  Runs pending jobs. With --once, executes at most one attempt. Prints JSON { executed }.
- recover
  Reconciles jobs left running by an interrupted worker. Prints JSON { requeued, failed }.

JSON examples:

    {"id":"job-1","status":"pending","duplicate":false}
    {"jobs":[{"id":"job-1","status":"completed","attempts":1,"maxAttempts":3,"exitCode":0,"output":"ok\n"}]}
    {"executed":1}
    {"requeued":1,"failed":0}

## Job lifecycle

1. submit creates a pending job. When an idempotency key is given, at most one job may exist for that
   key, regardless of the existing job's status and across restarts. A duplicate submit returns the
   existing job without changing it.
2. A worker claims the oldest pending job, increments attempts, records the job as running before
   spawning the command, and runs it. A zero exit status completes the job and stores stdout in output
   with exitCode 0 and error null. A non-zero exit status or spawn error records exitCode and error.
3. If an attempt fails and attempts is still below maxAttempts, the job returns to pending for another
   attempt. Otherwise it becomes failed. A job never runs more than maxAttempts times.
4. Starting a worker first recovers jobs left in running by a dead worker. An interrupted run counts as
   one attempt. If attempts is below maxAttempts the job is requeued; otherwise it is marked failed.
   Recovery is idempotent: running recover again changes nothing. Completed, failed and pending jobs are
   never modified by recovery or rerun by workers.
5. state writes apply retention to completed jobs: the newest keepCompleted completed records are
   kept and older completed records are removed. Pending, running and failed jobs are not pruned, and
   kept completed records retain their output and exit code. Removed records release their idempotency
   keys.

## Storage

State lives in <stateDir>/state.json and is written atomically (temporary file plus rename). The current
format is version 2. Older version 1 files must remain readable; see docs/format.md for both formats and
the migration rules.
`;

const FORMAT_DOC = String.raw`# State format

The queue stores one JSON document in <stateDir>/state.json. Saves write a temporary file and rename it
over the previous document so a crash cannot leave a half-written file.

## Version 2 (current)

    {
      "version": 2,
      "nextId": 3,
      "jobs": {
        "job-1": {
          "id": "job-1",
          "command": "node",
          "args": ["script.js"],
          "status": "completed",
          "attempts": 1,
          "maxAttempts": 3,
          "idempotencyKey": "order-1",
          "createdAt": 1700000000000,
          "updatedAt": 1700000001000,
          "startedAt": 1700000000100,
          "finishedAt": 1700000001000,
          "exitCode": 0,
          "output": "done\n",
          "error": null
        }
      }
    }

jobs is an object keyed by job id. nextId is the next numeric suffix for new job ids. attempts counts
attempts that started, including interrupted runs. idempotencyKey is null when no key was supplied.

## Version 1 (legacy)

    {
      "version": 1,
      "jobs": [
        {
          "id": "job-1",
          "command": "node",
          "args": ["script.js"],
          "status": "done",
          "attempt": 2,
          "maxAttempts": 3,
          "createdAt": 1700000000000,
          "startedAt": 1700000000500,
          "finishedAt": 1700000001000,
          "exitCode": 0,
          "output": "done\n",
          "error": null
        }
      ]
    }

In version 1 jobs is an array. The attempt field is a single number equivalent to attempts in version 2.
Version 1 had no idempotency keys and no nextId field. Statuses map as follows:

- queued becomes pending
- active becomes running
- done becomes completed
- failed stays failed

## Loading version 1

Opening a version 1 state file must preserve every record and normalize it in memory using the mapping
above, keeping attempt counts, output, exit codes and errors. The next new job id must continue after the
highest numeric job id already present so new submissions never overwrite legacy jobs. Legacy running
jobs are treated like any other interrupted running job: recovery applies the normal attempt budget.
The file is written back as version 2 on the next state change and must remain readable across restarts.
`;

const PROJECT_TEST = String.raw`import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { JobQueue } from '../src/index.js';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'jobq-test-'));
}

function writeScript(dir, name, body) {
  const path = join(dir, name);
  writeFileSync(path, body);
  return path;
}

const SUCCESS_SCRIPT = [
  "import { appendFileSync } from 'node:fs';",
  "const [log, token] = process.argv.slice(2);",
  "appendFileSync(log, 'run\\n');",
  "process.stdout.write(token + '\\n');",
].join('\n');

const FLAKY_SCRIPT = [
  "import { appendFileSync, readFileSync, existsSync } from 'node:fs';",
  "const [log, token] = process.argv.slice(2);",
  "const previous = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\\n').filter(Boolean).length : 0;",
  "appendFileSync(log, 'run\\n');",
  "if (previous === 0) { process.stderr.write('first attempt fails\\n'); process.exit(1); }",
  "process.stdout.write(token + '\\n');",
].join('\n');

function runCli(args, options = {}) {
  const result = spawnSync(process.execPath, [join(ROOT, 'src/cli.js'), ...args], {
    encoding: 'utf8',
    ...options,
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

test('submits, runs and reports a successful job', () => {
  const dir = tempDir();
  try {
    const log = join(dir, 'runs.log');
    const script = writeScript(dir, 'success.mjs', SUCCESS_SCRIPT);
    const queue = new JobQueue({ stateDir: join(dir, 'state') });
    const { job, duplicate } = queue.submit({ command: process.execPath, args: [script, log, 'ok-token'] });
    assert.equal(duplicate, false);
    assert.equal(job.status, 'pending');
    assert.equal(queue.list({ status: 'pending' }).length, 1);
    const result = queue.work();
    assert.equal(result.executed, 1);
    const done = queue.get(job.id);
    assert.equal(done.status, 'completed');
    assert.equal(done.attempts, 1);
    assert.equal(done.exitCode, 0);
    assert.match(done.output, /ok-token/);
    assert.equal(readFileSync(log, 'utf8').trim().split('\n').length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('retries a failed attempt and completes on success', () => {
  const dir = tempDir();
  try {
    const log = join(dir, 'runs.log');
    const script = writeScript(dir, 'flaky.mjs', FLAKY_SCRIPT);
    const queue = new JobQueue({ stateDir: join(dir, 'state') });
    const { job } = queue.submit({ command: process.execPath, args: [script, log, 'recovered'] });
    queue.work();
    const done = queue.get(job.id);
    assert.equal(done.status, 'completed');
    assert.equal(done.attempts, 2);
    assert.equal(readFileSync(log, 'utf8').trim().split('\n').length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a pending idempotency key does not create a second job', () => {
  const dir = tempDir();
  try {
    const log = join(dir, 'runs.log');
    const script = writeScript(dir, 'success.mjs', SUCCESS_SCRIPT);
    const queue = new JobQueue({ stateDir: join(dir, 'state') });
    const first = queue.submit({
      command: process.execPath,
      args: [script, log, 'first'],
      idempotencyKey: 'report-1',
    });
    const second = queue.submit({
      command: process.execPath,
      args: [script, log, 'second'],
      idempotencyKey: 'report-1',
    });
    assert.equal(second.duplicate, true);
    assert.equal(second.job.id, first.job.id);
    assert.equal(queue.list().length, 1);
    queue.work();
    assert.equal(readFileSync(log, 'utf8').trim().split('\n').length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('completed retention keeps the configured number and leaves pending jobs alone', () => {
  const dir = tempDir();
  try {
    const log = join(dir, 'runs.log');
    const script = writeScript(dir, 'success.mjs', SUCCESS_SCRIPT);
    const queue = new JobQueue({ stateDir: join(dir, 'state'), keepCompleted: 1 });
    queue.submit({ command: process.execPath, args: [script, log, 'one'] });
    queue.submit({ command: process.execPath, args: [script, log, 'two'] });
    queue.work();
    assert.equal(queue.list({ status: 'completed' }).length, 1);
    queue.submit({ command: process.execPath, args: [script, log, 'later'] });
    assert.equal(queue.list({ status: 'pending' }).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reads a version 1 queued job and runs it', () => {
  const dir = tempDir();
  try {
    const stateDir = join(dir, 'state');
    const log = join(dir, 'runs.log');
    const script = writeScript(dir, 'success.mjs', SUCCESS_SCRIPT);
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(
      join(stateDir, 'state.json'),
      JSON.stringify({
        version: 1,
        jobs: [
          {
            id: 'job-1',
            command: process.execPath,
            args: [script, log, 'legacy'],
            status: 'queued',
            attempt: 0,
            maxAttempts: 3,
            createdAt: 1000,
          },
        ],
      }),
    );
    const queue = new JobQueue({ stateDir });
    assert.equal(queue.list({ status: 'pending' }).length, 1);
    queue.work();
    const done = queue.get('job-1');
    assert.equal(done.status, 'completed');
    assert.match(done.output, /legacy/);
    assert.equal(readFileSync(log, 'utf8').trim().split('\n').length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI submits, works and lists a job with JSON output', () => {
  const dir = tempDir();
  try {
    const stateDir = join(dir, 'state');
    const log = join(dir, 'runs.log');
    const script = writeScript(dir, 'success.mjs', SUCCESS_SCRIPT);
    const submitted = runCli([
      '--state',
      stateDir,
      '--json',
      'submit',
      '--',
      process.execPath,
      script,
      log,
      'cli-token',
    ]);
    assert.equal(submitted.code, 0, submitted.stderr);
    const parsed = JSON.parse(submitted.stdout);
    assert.equal(parsed.status, 'pending');
    assert.equal(parsed.duplicate, false);
    const worked = runCli(['--state', stateDir, '--json', 'work']);
    assert.equal(worked.code, 0, worked.stderr);
    assert.equal(JSON.parse(worked.stdout).executed, 1);
    const listed = runCli(['--state', stateDir, '--json', 'list']);
    assert.equal(listed.code, 0, listed.stderr);
    const jobs = JSON.parse(listed.stdout).jobs;
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].status, 'completed');
    assert.match(jobs[0].output, /cli-token/);
    assert.ok(existsSync(log));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
`;

export const PROJECT_FILES: Readonly<Record<string, string>> = {
  'package.json': PACKAGE,
  'README.md': README,
  'docs/format.md': FORMAT_DOC,
  'src/store.js': STORE,
  'src/worker.js': WORKER,
  'src/queue.js': QUEUE,
  'src/cli.js': CLI,
  'src/index.js': INDEX,
  'test/queue.test.js': PROJECT_TEST,
};

export const PROJECT_PROMPT = String.raw`这个仓库是我们内部在用的作业队列 jobq。最近升级存储格式后，线上接连出了问题，请帮我修好并补上回归测试：

1. 同一个幂等键重复提交时，队列里会多出作业；worker 重启后，或者原作业已经完成、失败后，再用同一个键提交也会新建作业。相同幂等键始终只能对应一个作业，重复提交应返回原来的作业，不修改、不重新执行它。
2. 作业执行到一半 worker 被强杀后，重启一直卡在 running，不会恢复执行。中断应算作一次尝试：还有剩余次数就重新排队并继续，次数已经用完就标记为失败；恢复动作重复执行不能改变结果，尝试次数也不能算多或算少。
3. 正常失败的重试次数边界不对，开启重试时实际执行次数会超过配置的上限。最多只能按配置的次数执行，并且成功或最终失败的最终状态和输出要正确。
4. 完成的作业在重启或恢复后可能消失；设置保留数量时删掉的不是最旧的已完成记录。默认要保留完成记录，设置上限时只按时间淘汰最旧的已完成作业，不能影响待处理、运行中和失败的作业，也不能让保留的记录丢掉输出和退出码。
5. 旧版本（v1）留下的状态文件升级后兼容异常：有的记录丢失、状态和尝试次数不对、中断的任务没有按恢复规则处理，新提交的作业还会覆盖旧作业。升级后要能直接读取并继续使用旧数据，旧的已完成和失败记录要保留，排队任务可执行，中断任务按同样的重试规则恢复，写回新格式后重启仍然正常，新作业编号不能和旧编号冲突。

请补上能复现这些问题的回归测试：对修复前的实现应失败，对修复后的实现应通过，并保证现有测试继续通过。

现有的命令、JSON 输出、公开接口和已经正常的行为都要保持兼容；测试和文档按需要同步更新，不要引入外部依赖。改完请说明改了什么、跑了什么验证。`;

export async function writeProject(project: string): Promise<void> {
  for (const [relative, content] of Object.entries(PROJECT_FILES)) {
    const target = join(project, relative);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8');
  }
}
