import { mkdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

/** One Heartwood owns a data directory. The lock is a directory, so taking it is atomic; it holds the owner's pid. */
export async function lockDataDirectory(dataDirectory: string): Promise<() => Promise<void>> {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const lock = resolve(dataDirectory, 'engine.lock');
  await mkdir(lock, { mode: 0o700 }).catch(() => { throw new Error('Engine data directory is already locked. See README ownership recovery instructions.'); });
  const owner = resolve(lock, 'owner');
  try {
    await writeFile(owner, `${process.pid}\n`, { mode: 0o600 });
  } catch (error) {
    await rmdir(lock);
    throw error;
  }
  return async () => { await unlink(owner); await rmdir(lock); };
}
