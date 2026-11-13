import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';

const OwnerSchema = z.strictObject({
  pid: z.number().int().positive(),
  startedAt: z.number(),
});

type LockOwner = { pid: number; startedAt?: number };

/** `ps` reports whole seconds, and process uptime rounding can drift by a couple of seconds. */
const SLACK_MS = 5000;
/** Grace window for a freshly created lock directory whose `owner` file is still being written. */
const ACQUIRE_GRACE_MS = 5000;

/** A `ps` elapsed time, `[[dd-]hh:]mm:ss`, in seconds; null for anything else. */
export function elapsedSecondsOf(elapsed: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(elapsed.trim());
  if (!match) return null;
  const [, days = '0', hours = '0', minutes = '0', seconds = '0'] = match;
  return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds);
}

function currentProcessStartedAt(): number {
  return Date.now() - Math.round(process.uptime() * 1000);
}

function parseOwner(raw: string): LockOwner | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const pid = Number(trimmed);
    return Number.isSafeInteger(pid) && pid > 0 ? { pid } : null;
  }
  try {
    return OwnerSchema.parse(JSON.parse(trimmed));
  } catch {
    return null;
  }
}

function pidExists(pid: number): 'alive' | 'dead' | 'foreign' {
  try {
    process.kill(pid, 0);
    return 'alive';
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return 'dead';
    return 'foreign';
  }
}

async function processMatchesStart({ pid, startedAt }: LockOwner): Promise<boolean> {
  const existence = pidExists(pid);
  if (existence === 'dead') return false;
  if (startedAt === undefined) return true;
  const elapsed = await new Promise<string | null>(done => {
    execFile('ps', ['-o', 'etime=', '-p', String(pid)], { timeout: 2000 }, (error, stdout) => done(error ? null : stdout));
  });
  if (elapsed === null) return true;
  const seconds = elapsedSecondsOf(elapsed);
  if (seconds === null) return true;
  return Math.abs(Date.now() - seconds * 1000 - startedAt) < SLACK_MS;
}

async function isLockStale(lock: string, ownerPath: string): Promise<boolean> {
  const raw = await readFile(ownerPath, 'utf8').catch(() => null);
  if (raw !== null) {
    const parsed = parseOwner(raw);
    // Never reclaim a lock without a recorded `startedAt`: bare PIDs cannot prove process identity.
    if (!parsed || parsed.startedAt === undefined) return false;
    return !(await processMatchesStart(parsed));
  }
  const info = await stat(lock).catch(() => null);
  if (!info) return false;
  if (Date.now() - info.mtimeMs < ACQUIRE_GRACE_MS) return false;
  const retryRaw = await readFile(ownerPath, 'utf8').catch(() => null);
  return retryRaw === null;
}

/**
 * Acquires an exclusive directory lock (`<directory>/<lockName>`) bound to `{ pid, startedAt }`.
 * Reclaims a leftover lock atomically via `rename` only when its recorded owner process is provably gone or reused.
 */
export async function lockDirectory(
  directory: string,
  lockName = 'engine.lock',
  label = 'Engine data directory',
): Promise<() => Promise<void>> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const lock = resolve(directory, lockName);
  const ownerPath = resolve(lock, 'owner');
  const lockError = () => new Error(`${label} is already locked (${lock}).`);

  let acquired = false;
  for (let attempt = 0; attempt < 3 && !acquired; attempt++) {
    try {
      await mkdir(lock, { mode: 0o700 });
      acquired = true;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
      if (!(await isLockStale(lock, ownerPath))) throw lockError();
      const stale = `${lock}.stale.${randomUUID()}`;
      const moved = await rename(lock, stale).then(() => true, () => false);
      if (moved) await rm(stale, { recursive: true, force: true });
    }
  }
  if (!acquired) throw lockError();

  const record = JSON.stringify({ pid: process.pid, startedAt: currentProcessStartedAt() }) + '\n';
  const tempOwner = `${ownerPath}.tmp.${randomUUID()}`;
  try {
    await writeFile(tempOwner, record, { mode: 0o600 });
    await rename(tempOwner, ownerPath);
  } catch (error) {
    await rm(tempOwner, { force: true }).catch(() => {});
    await rm(ownerPath, { force: true }).catch(() => {});
    await rmdir(lock).catch(() => {});
    throw error;
  }

  let released = false;
  return async () => {
    if (released) return;
    released = true;
    const current = await readFile(ownerPath, 'utf8').then(parseOwner, () => null);
    if (current && current.pid !== process.pid) return;
    await unlink(ownerPath).catch(() => {});
    await rmdir(lock).catch(() => {});
  };
}

/** Exclusive lock on `dataDirectory` (`engine.lock`). */
export function lockDataDirectory(dataDirectory: string): Promise<() => Promise<void>> {
  return lockDirectory(dataDirectory, 'engine.lock', 'Engine data directory');
}

/** Exclusive lock on `home` (`home.lock`), preventing two cores or `nightly:seed` from sharing one Wivyn home. */
export function lockHomeDirectory(home: string): Promise<() => Promise<void>> {
  return lockDirectory(home, 'home.lock', 'Wivyn home directory');
}
