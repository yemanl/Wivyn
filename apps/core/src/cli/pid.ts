import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { elapsedSecondsOf } from '../runtime/lock.js';

const PID_SLACK_MS = 5_000;
const DEFAULT_STOP_TIMEOUT_MS = 5_000;
const POLL_INTERVAL_MS = 50;

const PidRecordSchema = z.object({
  pid: z.number().int().positive(),
  startedAt: z.number().optional(),
  channel: z.string().optional(),
  dataDirectory: z.string().optional(),
  logFile: z.string().optional(),
});

export type PidRecord = z.infer<typeof PidRecordSchema>;

export type ProcessControl = {
  readonly kill: (pid: number, signal: NodeJS.Signals | 0) => void;
  readonly readElapsed: (pid: number) => Promise<string | null>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
};

const defaultProcessControl: ProcessControl = {
  kill: (pid, signal) => {
    process.kill(pid, signal);
  },
  readElapsed: pid =>
    new Promise(done => {
      execFile('ps', ['-o', 'etime=', '-p', String(pid)], { timeout: 2_000 }, (error, stdout) =>
        done(error ? null : String(stdout)),
      );
    }),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

export function currentProcessStartMs(now = Date.now()): number {
  return now - Math.round(process.uptime() * 1000);
}

export function parsePidRecord(raw: string): PidRecord | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const pid = Number(trimmed);
    return Number.isSafeInteger(pid) && pid > 0 ? { pid } : null;
  }
  try {
    const parsed = PidRecordSchema.safeParse(JSON.parse(trimmed));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function readPidRecord(pidFile: string): Promise<PidRecord | null> {
  const raw = await readFile(pidFile, 'utf8').catch(() => null);
  return raw === null ? null : parsePidRecord(raw);
}

export async function writePidRecord(pidFile: string, record: PidRecord): Promise<void> {
  await mkdir(dirname(pidFile), { recursive: true, mode: 0o700 });
  const temp = `${pidFile}.tmp.${randomUUID()}`;
  try {
    await writeFile(temp, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    await rename(temp, pidFile);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

export async function removePidFile(pidFile: string, expectedPid?: number): Promise<void> {
  if (expectedPid !== undefined) {
    const current = await readPidRecord(pidFile);
    if (current && current.pid !== expectedPid) return;
  }
  await unlink(pidFile).catch(() => {});
}

export function signalZeroStatus(
  pid: number,
  killFn: ProcessControl['kill'] = defaultProcessControl.kill,
): 'alive' | 'dead' | 'foreign' {
  try {
    killFn(pid, 0);
    return 'alive';
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return 'dead';
    return 'foreign';
  }
}

/**
 * Checks whether a recorded PID is still the same live process (verifying elapsed uptime against
 * `startedAt` when recorded to avoid false positives from OS PID reuse).
 */
export async function isRecordAlive(
  record: PidRecord,
  ctrl: Partial<ProcessControl> = {},
): Promise<boolean> {
  const control: ProcessControl = { ...defaultProcessControl, ...ctrl };
  const existence = signalZeroStatus(record.pid, control.kill);
  if (existence === 'dead') return false;
  if (record.startedAt === undefined) return true;
  const elapsed = await control.readElapsed(record.pid);
  if (elapsed === null) return true;
  const seconds = elapsedSecondsOf(elapsed);
  if (seconds === null) return true;
  return Math.abs(control.now() - seconds * 1000 - record.startedAt) < PID_SLACK_MS;
}

/** Reads a live lock owner from `<dir>/<lockName>/owner`, if any. */
export async function readActiveLockOwner(
  directory: string,
  lockName: string,
  ctrl: Partial<ProcessControl> = {},
): Promise<PidRecord | null> {
  const owner = await readPidRecord(join(directory, lockName, 'owner'));
  if (!owner) return null;
  return (await isRecordAlive(owner, ctrl)) ? owner : null;
}

export type StopOutcome =
  | { readonly status: 'not_running' }
  | { readonly status: 'stale_cleaned'; readonly pid: number }
  | { readonly status: 'stopped'; readonly pid: number; readonly forced: boolean };

/**
 * Gracefully stops the process referenced by `pidFile` (`SIGTERM` -> wait -> `SIGKILL`) and
 * cleans up `pidFile`.
 */
export async function stopManagedProcess(
  pidFile: string,
  options: {
    readonly timeoutMs?: number | undefined;
    readonly control?: Partial<ProcessControl> | undefined;
  } = {},
): Promise<StopOutcome> {
  const control: ProcessControl = { ...defaultProcessControl, ...options.control };
  const timeoutMs = Math.max(100, options.timeoutMs ?? DEFAULT_STOP_TIMEOUT_MS);

  const record = await readPidRecord(pidFile);
  if (!record) return { status: 'not_running' };

  if (!(await isRecordAlive(record, control))) {
    await removePidFile(pidFile, record.pid);
    return { status: 'stale_cleaned', pid: record.pid };
  }

  try {
    control.kill(record.pid, 'SIGTERM');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') {
      await removePidFile(pidFile, record.pid);
      return { status: 'stale_cleaned', pid: record.pid };
    }
    throw error;
  }

  const deadline = control.now() + timeoutMs;
  while (control.now() < deadline) {
    await control.sleep(POLL_INTERVAL_MS);
    if (!(await isRecordAlive(record, control))) {
      await removePidFile(pidFile, record.pid);
      return { status: 'stopped', pid: record.pid, forced: false };
    }
  }

  try {
    control.kill(record.pid, 'SIGKILL');
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) {
      throw error;
    }
  }

  const killDeadline = control.now() + 2_000;
  while (control.now() < killDeadline) {
    if (!(await isRecordAlive(record, control))) break;
    await control.sleep(POLL_INTERVAL_MS);
  }
  await removePidFile(pidFile, record.pid);
  return { status: 'stopped', pid: record.pid, forced: true };
}
