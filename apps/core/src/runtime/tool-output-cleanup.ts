import { lstat, readdir, realpath, rmdir, unlink } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';

const TOOL_OUTPUT_DIR_NAME = 'tool-output';

/** Default retention window for spilled tool outputs and artifacts (7 days). */
export const DEFAULT_SPILL_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Default total size cap across `<dataDirectory>/tool-output/` (256 MiB). */
export const DEFAULT_SPILL_MAX_TOTAL_BYTES = 256 * 1024 * 1024;
/** Minimum interval between automatic background spill cleanups per data directory (1 hour). */
export const DEFAULT_SPILL_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

export type CleanupSpillOptions = {
  readonly nowMs?: number | undefined;
  readonly maxAgeMs?: number | undefined;
  readonly maxTotalBytes?: number | undefined;
  readonly preservePaths?: ReadonlySet<string> | readonly string[] | undefined;
};

export type CleanupSpillResult = {
  readonly deletedFiles: number;
  readonly freedBytes: number;
  readonly deletedDirs: number;
};

type ScannedSpillFile = {
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
};

const lastSpillCleanupAt = new Map<string, number>();
const inFlightSpillCleanup = new Set<string>();

/**
 * Symlink-safe lifecycle cleanup for `<dataDirectory>/tool-output/`:
 * 1. Evicts files older than `maxAgeMs` (default 7 days).
 * 2. If total remaining bytes exceed `maxTotalBytes` (default 256 MiB), evicts oldest files
 *    by `mtimeMs` until back within quota.
 * 3. Prunes empty subdirectories under `tool-output/` without removing the root or following symlinks.
 */
export async function cleanupSpillFiles(
  dataDirectory: string | undefined,
  options?: CleanupSpillOptions,
): Promise<CleanupSpillResult> {
  if (!dataDirectory) return { deletedFiles: 0, freedBytes: 0, deletedDirs: 0 };
  const nowMs = options?.nowMs ?? Date.now();
  const maxAgeMs = Math.max(0, options?.maxAgeMs ?? DEFAULT_SPILL_MAX_AGE_MS);
  const maxTotalBytes = Math.max(0, options?.maxTotalBytes ?? DEFAULT_SPILL_MAX_TOTAL_BYTES);
  const preserve = new Set<string>();
  if (options?.preservePaths) {
    for (const p of options.preservePaths) preserve.add(resolve(p));
  }

  let canonicalData: string;
  try {
    canonicalData = await realpath(dataDirectory);
  } catch {
    return { deletedFiles: 0, freedBytes: 0, deletedDirs: 0 };
  }

  const spillRoot = join(canonicalData, TOOL_OUTPUT_DIR_NAME);
  let canonicalRoot: string;
  try {
    const rootStat = await lstat(spillRoot);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      return { deletedFiles: 0, freedBytes: 0, deletedDirs: 0 };
    }
    canonicalRoot = await realpath(spillRoot);
    const rootRel = relative(canonicalData, canonicalRoot);
    if (!rootRel || rootRel.startsWith('..') || isAbsolute(rootRel)) {
      return { deletedFiles: 0, freedBytes: 0, deletedDirs: 0 };
    }
  } catch {
    return { deletedFiles: 0, freedBytes: 0, deletedDirs: 0 };
  }

  const files: ScannedSpillFile[] = [];
  const subdirs: string[] = [];

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 4) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const st = await lstat(full).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        const resolvedSub = await realpath(full).catch(() => null);
        if (!resolvedSub) continue;
        const rel = relative(canonicalRoot, resolvedSub);
        if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
        subdirs.push(resolvedSub);
        await walk(resolvedSub, depth + 1);
      } else if (st.isFile()) {
        files.push({ path: full, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  }

  await walk(canonicalRoot, 0);

  let deletedFiles = 0;
  let freedBytes = 0;
  const surviving: ScannedSpillFile[] = [];
  let remainingBytes = 0;

  const tryDelete = async (file: ScannedSpillFile): Promise<boolean> => {
    if (preserve.has(resolve(file.path))) return false;
    const st = await lstat(file.path).catch(() => null);
    if (!st || st.isSymbolicLink() || !st.isFile()) return false;
    try {
      await unlink(file.path);
      deletedFiles++;
      freedBytes += file.size;
      return true;
    } catch {
      return false;
    }
  };

  // Phase 1: TTL eviction
  for (const file of files) {
    if (nowMs - file.mtimeMs > maxAgeMs && (await tryDelete(file))) {
      continue;
    }
    surviving.push(file);
    remainingBytes += file.size;
  }

  // Phase 2: Total byte quota eviction (oldest first)
  if (remainingBytes > maxTotalBytes) {
    surviving.sort((a, b) => a.mtimeMs - b.mtimeMs || a.path.localeCompare(b.path));
    for (const file of surviving) {
      if (remainingBytes <= maxTotalBytes) break;
      if (await tryDelete(file)) {
        remainingBytes = Math.max(0, remainingBytes - file.size);
      }
    }
  }

  // Phase 3: Prune empty subdirectories deepest-first
  let deletedDirs = 0;
  subdirs.sort((a, b) => b.length - a.length);
  for (const dir of subdirs) {
    const st = await lstat(dir).catch(() => null);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
    const entries = await readdir(dir).catch(() => null);
    if (entries && entries.length === 0) {
      try {
        await rmdir(dir);
        deletedDirs++;
      } catch {
        // Ignore races with concurrent spill writers recreating files in the same directory.
      }
    }
  }

  return { deletedFiles, freedBytes, deletedDirs };
}

/**
 * Throttled, non-blocking background trigger for `cleanupSpillFiles`. Runs at most once per
 * `DEFAULT_SPILL_CLEANUP_INTERVAL_MS` per `dataDirectory` (or immediately when `force` is true).
 */
export function scheduleSpillCleanup(
  dataDirectory: string | undefined,
  nowMs = Date.now(),
  preservePath?: string,
  options?: { readonly force?: boolean | undefined },
): void {
  if (!dataDirectory) return;
  const key = resolve(dataDirectory);
  if (inFlightSpillCleanup.has(key)) return;
  const last = lastSpillCleanupAt.get(key);
  if (!options?.force) {
    if (last === undefined) {
      // Seed the interval clock on first write; Core startup triggers an explicit `force: true` sweep,
      // and long-running processes sweep periodically every `DEFAULT_SPILL_CLEANUP_INTERVAL_MS`.
      lastSpillCleanupAt.set(key, nowMs);
      return;
    }
    if (nowMs - last < DEFAULT_SPILL_CLEANUP_INTERVAL_MS) {
      return;
    }
  }
  lastSpillCleanupAt.set(key, nowMs);
  inFlightSpillCleanup.add(key);
  void cleanupSpillFiles(dataDirectory, {
    nowMs,
    ...(preservePath ? { preservePaths: [preservePath] } : {}),
  })
    .catch(() => {})
    .finally(() => {
      inFlightSpillCleanup.delete(key);
    });
}
