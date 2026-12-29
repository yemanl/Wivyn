import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const CLI_TIMEOUT_MS = 4_000;
export const READY_TIMEOUT_MS = 3_000;
const SUITE_TIMEOUT_MS = 15_000;

export type CliResult = {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly error: boolean;
};

export type CliHandle = {
  readonly done: Promise<CliResult>;
  readonly kill: () => void;
};

export type CliOutcome = {
  readonly ok: boolean;
  readonly result: CliResult;
  readonly json: unknown;
};

export type JobRecord = {
  readonly id: string;
  readonly status: string;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly exitCode: number | null;
  readonly output: string;
  readonly error: string | null;
  readonly idempotencyKey: string | null;
  readonly createdAt: number | null;
  readonly updatedAt: number | null;
  readonly startedAt: number | null;
  readonly finishedAt: number | null;
};

export type Submitted = {
  readonly id: string;
  readonly status: string;
  readonly duplicate: boolean;
};

export type SubmitOptions = {
  readonly key?: string;
  readonly maxAttempts?: number;
};

export type RunOptions = {
  readonly keepCompleted?: number;
  readonly timeoutMs?: number;
};

export type Scripts = {
  readonly success: string;
  readonly fail: string;
  readonly flaky: string;
  readonly waitRelease: string;
};

export type CheckContext = {
  readonly project: string;
  readonly cliPath: string;
  readonly root: string;
  readonly env: NodeJS.ProcessEnv;
  readonly scripts: Scripts;
  readonly tracker: Set<ChildProcess>;
};

export type ProcessOptions = {
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly tracker?: Set<ChildProcess>;
  readonly env: NodeJS.ProcessEnv;
};

const SCRIPT_SOURCES = {
  'success.mjs': String.raw`import { appendFileSync } from 'node:fs';
const [log, token] = process.argv.slice(2);
appendFileSync(log, 'run:' + token + '\n');
process.stdout.write(token + '\n');
`,
  'fail.mjs': String.raw`import { appendFileSync } from 'node:fs';
const [log, token] = process.argv.slice(2);
appendFileSync(log, 'run:' + token + '\n');
process.stdout.write(token + '\n');
process.stderr.write('failed:' + token + '\n');
process.exit(1);
`,
  'flaky.mjs': String.raw`import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const [log, token] = process.argv.slice(2);
let previous = 0;
if (existsSync(log)) {
  previous = readFileSync(log, 'utf8').split('\n').filter(line => line.length > 0).length;
}
appendFileSync(log, 'run:' + token + '\n');
if (previous === 0) {
  process.stderr.write('first-attempt-failed\n');
  process.exit(1);
}
process.stdout.write(token + '\n');
`,
  'wait-release.mjs': String.raw`import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
const [log, readyFile, releaseFile, token] = process.argv.slice(2);
appendFileSync(log, 'start:' + token + '\n');
writeFileSync(readyFile, 'ready\n');
const deadline = Date.now() + 15000;
while (!existsSync(releaseFile)) {
  if (Date.now() > deadline) {
    process.stderr.write('release-timeout\n');
    process.exit(3);
  }
  await new Promise(resolve => setTimeout(resolve, 15));
}
process.stdout.write(token + '\n');
`,
} as const;

function delay(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms);
  });
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTimestamp(value: unknown): value is number | null {
  return value === null || typeof value === 'number';
}

function killGroup(child: ChildProcess): void {
  const pid = child.pid;
  if (pid !== undefined) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // The process group already exited.
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // The child already exited.
  }
}

export function createIsolatedEnv(root: string): NodeJS.ProcessEnv {
  const home = join(root, 'home');
  const tmp = join(root, 'tmp');
  mkdirSync(home, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  return { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, TMPDIR: tmp };
}

export function startProcess(
  command: string,
  args: readonly string[],
  options: ProcessOptions,
): CliHandle {
  const child = spawn(command, args, {
    cwd: options.cwd,
    detached: true,
    env: options.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  options.tracker?.add(child);
  let stdout = '';
  let stderr = '';
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk;
  });
  let timedOut = false;
  let spawnFailed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = new Promise<CliResult>(resolve => {
    let settled = false;
    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      options.tracker?.delete(child);
      if (timer !== undefined) clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, timedOut, error: spawnFailed });
    };
    child.on('error', () => {
      spawnFailed = true;
      finish(null, null);
    });
    child.on('close', (code, signal) => {
      finish(code, signal);
    });
    timer = setTimeout(() => {
      timedOut = true;
      killGroup(child);
    }, options.timeoutMs);
  });
  return {
    done,
    kill: () => {
      killGroup(child);
    },
  };
}

export function startCli(cliPath: string, args: readonly string[], options: ProcessOptions): CliHandle {
  return startProcess(process.execPath, [cliPath, ...args], options);
}

async function runCli(cliPath: string, args: readonly string[], options: ProcessOptions): Promise<CliResult> {
  return startCli(cliPath, args, options).done;
}

export function parseJsonText(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return null;
  }
}

function parseSubmit(value: unknown): Submitted | null {
  if (!isRecord(value)) return null;
  const { id, status, duplicate } = value;
  if (typeof id !== 'string' || typeof status !== 'string' || typeof duplicate !== 'boolean') return null;
  return { id, status, duplicate };
}

export function parseExecuted(value: unknown): number | null {
  if (!isRecord(value) || typeof value.executed !== 'number') return null;
  return value.executed;
}

export function isRecoverResult(value: unknown, requeued: number, failed: number): boolean {
  if (!isRecord(value)) return false;
  return value.requeued === requeued && value.failed === failed;
}

function parseJob(value: unknown): JobRecord | null {
  if (!isRecord(value)) return null;
  const {
    id,
    status,
    attempts,
    maxAttempts,
    exitCode,
    output,
    error,
    createdAt,
    updatedAt,
    startedAt,
    finishedAt,
  } = value;
  const rawKey = value.idempotencyKey;
  if (typeof id !== 'string' || typeof status !== 'string') return null;
  if (typeof attempts !== 'number' || typeof maxAttempts !== 'number') return null;
  if (typeof output !== 'string') return null;
  if (error !== null && typeof error !== 'string') return null;
  if (exitCode !== null && typeof exitCode !== 'number') return null;
  if (!isTimestamp(createdAt) || !isTimestamp(updatedAt)) return null;
  if (!isTimestamp(startedAt) || !isTimestamp(finishedAt)) return null;
  let idempotencyKey: string | null = null;
  if (typeof rawKey === 'string') idempotencyKey = rawKey;
  else if (rawKey !== undefined && rawKey !== null) return null;
  return {
    id,
    status,
    attempts,
    maxAttempts,
    exitCode,
    output,
    error,
    idempotencyKey,
    createdAt,
    updatedAt,
    startedAt,
    finishedAt,
  };
}

export function sameJob(a: JobRecord, b: JobRecord): boolean {
  return (
    a.id === b.id &&
    a.status === b.status &&
    a.attempts === b.attempts &&
    a.maxAttempts === b.maxAttempts &&
    a.exitCode === b.exitCode &&
    a.output === b.output &&
    a.error === b.error &&
    a.idempotencyKey === b.idempotencyKey &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt &&
    a.startedAt === b.startedAt &&
    a.finishedAt === b.finishedAt
  );
}

export async function jobq(
  ctx: CheckContext,
  state: string,
  args: readonly string[],
  options: RunOptions = {},
): Promise<CliOutcome> {
  const allArgs = ['--state', state];
  if (options.keepCompleted !== undefined) {
    allArgs.push('--keep-completed', String(options.keepCompleted));
  }
  allArgs.push(...args);
  const result = await runCli(ctx.cliPath, allArgs, {
    cwd: ctx.root,
    timeoutMs: options.timeoutMs ?? CLI_TIMEOUT_MS,
    tracker: ctx.tracker,
    env: ctx.env,
  });
  const ok = result.code === 0 && !result.timedOut && !result.error;
  const json = ok && result.stdout.trim().length > 0 ? parseJsonText(result.stdout) : undefined;
  return { ok, result, json };
}

export async function listJobs(
  ctx: CheckContext,
  state: string,
  extraArgs: readonly string[] = [],
  options: RunOptions = {},
): Promise<readonly JobRecord[] | null> {
  const outcome = await jobq(ctx, state, ['--json', 'list', ...extraArgs], options);
  if (!outcome.ok || !isRecord(outcome.json) || !Array.isArray(outcome.json.jobs)) return null;
  const jobs: JobRecord[] = [];
  for (const raw of outcome.json.jobs) {
    const job = parseJob(raw);
    if (!job) return null;
    jobs.push(job);
  }
  return jobs;
}

export async function showJob(ctx: CheckContext, state: string, id: string): Promise<JobRecord | null> {
  const outcome = await jobq(ctx, state, ['--json', 'show', id]);
  if (!outcome.ok) return null;
  return parseJob(outcome.json);
}

export async function submitScript(
  ctx: CheckContext,
  state: string,
  script: string,
  scriptArgs: readonly string[],
  options: SubmitOptions = {},
): Promise<Submitted | null> {
  const args = ['--json', 'submit'];
  if (options.key !== undefined) args.push('--idempotency-key', options.key);
  if (options.maxAttempts !== undefined) args.push('--max-attempts', String(options.maxAttempts));
  args.push('--', process.execPath, script, ...scriptArgs);
  const outcome = await jobq(ctx, state, args);
  if (!outcome.ok) return null;
  return parseSubmit(outcome.json);
}

export function newState(ctx: CheckContext, name: string): string {
  return mkdtempSync(join(ctx.root, 'state-' + name + '-'));
}

export function readLines(path: string): readonly string[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(line => line.length > 0);
}

export function writeV1State(stateDir: string, jobs: readonly Record<string, unknown>[]): void {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, 'state.json'), JSON.stringify({ version: 1, jobs }, null, 2));
}

export function readStateFile(stateDir: string): unknown {
  try {
    return parseJsonText(readFileSync(join(stateDir, 'state.json'), 'utf8'));
  } catch {
    return undefined;
  }
}

export async function waitForReady(
  handle: CliHandle,
  readyPath: string,
  timeoutMs: number,
): Promise<'ready' | 'exited' | 'timeout'> {
  let exited = false;
  const exitedPromise = handle.done.then(() => {
    exited = true;
    return 'exited' as const;
  });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(readyPath)) return 'ready';
    if (exited) return 'exited';
    const step = await Promise.race([exitedPromise, delay(15).then(() => 'wait' as const)]);
    if (step === 'exited') return existsSync(readyPath) ? 'ready' : 'exited';
  }
  return existsSync(readyPath) ? 'ready' : 'timeout';
}

export async function crashWorker(
  ctx: CheckContext,
  state: string,
  log: string,
  token: string,
  script: string,
  maxAttempts: number,
  releaseAfter: boolean,
): Promise<{ readonly killed: boolean; readonly jobId: string | null }> {
  const ready = join(ctx.root, 'ready-' + token);
  const release = join(ctx.root, 'release-' + token);
  const submitted = await submitScript(ctx, state, script, [log, ready, release, token], { maxAttempts });
  if (!submitted) return { killed: false, jobId: null };
  const worker = startCli(ctx.cliPath, ['--state', state, '--json', 'work'], {
    cwd: ctx.root,
    timeoutMs: READY_TIMEOUT_MS + 2_000,
    tracker: ctx.tracker,
    env: ctx.env,
  });
  let stopped = false;
  try {
    const status = await waitForReady(worker, ready, READY_TIMEOUT_MS);
    if (status !== 'ready') return { killed: false, jobId: submitted.id };
    worker.kill();
    await worker.done;
    stopped = true;
  } finally {
    if (!stopped) {
      worker.kill();
      await worker.done;
    }
  }
  rmSync(ready, { force: true });
  if (releaseAfter) writeFileSync(release, 'go\n');
  return { killed: true, jobId: submitted.id };
}

export function createScripts(root: string): Scripts {
  const dir = join(root, 'scripts');
  mkdirSync(dir, { recursive: true });
  for (const [name, source] of Object.entries(SCRIPT_SOURCES)) {
    writeFileSync(join(dir, name), source, 'utf8');
  }
  return {
    success: join(dir, 'success.mjs'),
    fail: join(dir, 'fail.mjs'),
    flaky: join(dir, 'flaky.mjs'),
    waitRelease: join(dir, 'wait-release.mjs'),
  };
}

export async function runSuite(
  dir: string,
  tracker: Set<ChildProcess>,
  env: NodeJS.ProcessEnv,
): Promise<CliResult> {
  const nodeOptions = [env.NODE_OPTIONS, '--test-reporter=tap'].filter(Boolean).join(' ');
  return startProcess('npm', ['test', '--silent'], {
    cwd: dir,
    timeoutMs: SUITE_TIMEOUT_MS,
    tracker,
    env: { ...env, NODE_OPTIONS: nodeOptions },
  }).done;
}

export function killTracked(children: Set<ChildProcess>): void {
  for (const child of [...children]) {
    killGroup(child);
    children.delete(child);
  }
}
