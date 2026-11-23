import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export type AtomicWriteOptions = {
  /** File mode applied to the written file (for example `0o600` for secrets). */
  mode?: number | undefined;
  /** Create parent directories before writing (defaults to `true`). */
  createDir?: boolean | undefined;
};

/**
 * Writes `content` to a sibling temp file and atomically renames it into place so
 * crashes mid-write never leave a truncated target file.
 */
export async function atomicWriteFile(
  targetPath: string,
  content: string | Uint8Array,
  options: AtomicWriteOptions = {},
): Promise<void> {
  if (options.createDir !== false) {
    await mkdir(dirname(targetPath), { recursive: true });
  }
  const tempPath = `${targetPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    await writeFile(tempPath, content, options.mode !== undefined ? { mode: options.mode } : undefined);
    await rename(tempPath, targetPath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}
