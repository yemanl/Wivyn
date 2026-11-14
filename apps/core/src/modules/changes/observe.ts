import { constants, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { lstat, open, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { BlobStore } from './blobs.js';

export const ObservedFileStateSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('absent'),
  }),
  z.strictObject({
    kind: z.literal('file'),
    size: z.number().int().nonnegative(),
    mode: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    /** Null when the file exceeded blob quota; `sha256` & `size` still verify post-state while baseline is incomplete. */
    blobHash: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  }),
  z.strictObject({
    kind: z.literal('untrackable'),
    reason: z.enum(['symlink', 'hardlink', 'directory', 'special', 'forbidden_path']),
  }),
]);
export type ObservedFileState = z.infer<typeof ObservedFileStateSchema>;

const FORBIDDEN_SEGMENTS = new Set([
  '.git',
  'engine.lock',
  'home.lock',
]);

const FORBIDDEN_FILENAMES = new Set([
  'wivyn.sqlite',
  'wivyn.sqlite-wal',
  'wivyn.sqlite-shm',
  'index.sqlite',
  'index.sqlite-wal',
  'index.sqlite-shm',
]);

/**
 * Checks that `targetPath` resolves cleanly without traversing symlinks in leaf or intermediate segments after the
 * project/existing ancestor, and is not inside `.git/` or Wivyn's own SQLite/lock files.
 * Legitimate dotfiles (`.github/`, `.gitignore`, `.agents/`, `.editorconfig`, `.env.example`, etc.) ARE tracked.
 */
export function isTrackablePath(resolvedPath: string): boolean {
  const parts = resolvedPath.split(sep).filter(Boolean);
  if (parts.some(part => part === '..' || FORBIDDEN_SEGMENTS.has(part))) return false;
  const leaf = parts.at(-1) ?? '';
  if (FORBIDDEN_FILENAMES.has(leaf)) return false;
  return true;
}

/**
 * Resolves `rawPath` relative to `baseCwd`, canonicalizing existing non-symlink parent directories while refusing
 * symlinked leaf components or symlinked intermediate project subdirectories.
 */
export async function resolveObservedTargetPath(
  rawPath: string,
  baseCwd: string,
): Promise<{ path: string; forbiddenReason?: 'symlink' | 'forbidden_path' }> {
  const candidate = resolve(baseCwd, rawPath);
  if (!isTrackablePath(candidate)) {
    return { path: candidate, forbiddenReason: 'forbidden_path' };
  }

  // Walk up from parent to find the deepest existing ancestor; check if any existing parent segment inside `baseCwd` is a symlink.
  const canonicalBase = await realpath(baseCwd).catch(() => resolve(baseCwd));
  const relToBase = relative(canonicalBase, resolve(canonicalBase, relative(resolve(baseCwd), candidate)));
  const insideBase = !relToBase.startsWith(`..${sep}`) && relToBase !== '..' && !isAbsolute(relToBase);

  if (insideBase && relToBase) {
    const segments = relToBase.split(sep).filter(Boolean);
    let cursor = canonicalBase;
    // Check intermediate parent segments (excluding leaf) for symlinks inside the project tree.
    for (let i = 0; i < segments.length - 1; i++) {
      cursor = join(cursor, segments[i]!);
      const st = await lstat(cursor).catch(() => null);
      if (!st) break;
      if (st.isSymbolicLink()) {
        return { path: join(canonicalBase, ...segments), forbiddenReason: 'symlink' };
      }
    }
    return { path: join(canonicalBase, ...segments) };
  }

  // Outside project root: canonicalize deepest existing ancestor above leaf, never following leaf symlink.
  let parent = dirname(candidate);
  const missing: string[] = [basename(candidate)];
  while (true) {
    const st = await lstat(parent).catch(() => null);
    if (st) {
      if (st.isSymbolicLink()) return { path: candidate, forbiddenReason: 'symlink' };
      const realParent = await realpath(parent).catch(() => parent);
      const full = join(realParent, ...missing.reverse());
      if (!isTrackablePath(full)) return { path: full, forbiddenReason: 'forbidden_path' };
      return { path: full };
    }
    const next = dirname(parent);
    if (next === parent) return { path: candidate };
    missing.push(basename(parent));
    parent = next;
  }
}

async function hashLargeFile(filePath: string): Promise<string> {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', rejectHash);
    stream.on('end', () => resolveHash(hash.digest('hex')));
  });
}

/**
 * Inspects `filePath` without following symlinks (`lstat` + `O_NOFOLLOW`), optionally storing its raw bytes in `blobs`
 * when `storeBlob` is `true` and within quota.
 */
export async function inspectFileState(
  filePath: string,
  blobs: BlobStore,
  options: { storeBlob: boolean; turnUsedBytes?: number } = { storeBlob: false },
): Promise<{ state: ObservedFileState; addedBlobBytes: number; bytes?: Buffer }> {
  if (!isTrackablePath(filePath)) {
    return { state: { kind: 'untrackable', reason: 'forbidden_path' }, addedBlobBytes: 0 };
  }

  const info = await lstat(filePath).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return 'absent' as const;
    throw err;
  });

  if (info === 'absent') {
    return { state: { kind: 'absent' }, addedBlobBytes: 0 };
  }
  if (info.isSymbolicLink()) {
    return { state: { kind: 'untrackable', reason: 'symlink' }, addedBlobBytes: 0 };
  }
  if (info.isDirectory()) {
    return { state: { kind: 'untrackable', reason: 'directory' }, addedBlobBytes: 0 };
  }
  if (!info.isFile()) {
    return { state: { kind: 'untrackable', reason: 'special' }, addedBlobBytes: 0 };
  }
  if (info.nlink > 1) {
    return { state: { kind: 'untrackable', reason: 'hardlink' }, addedBlobBytes: 0 };
  }

  const mode = info.mode & 0o777;

  if (info.size > blobs.maxFileBytes) {
    const sha256 = await hashLargeFile(filePath);
    return {
      state: { kind: 'file', size: info.size, mode, sha256, blobHash: null },
      addedBlobBytes: 0,
    };
  }

  const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  let bytes: Buffer;
  try {
    const actual = await handle.stat();
    if (!actual.isFile() || actual.dev !== info.dev || actual.ino !== info.ino) {
      return { state: { kind: 'untrackable', reason: 'symlink' }, addedBlobBytes: 0 };
    }
    if (actual.nlink > 1) {
      return { state: { kind: 'untrackable', reason: 'hardlink' }, addedBlobBytes: 0 };
    }
    if (actual.size > blobs.maxFileBytes) {
      const sha256 = await hashLargeFile(filePath);
      return {
        state: { kind: 'file', size: actual.size, mode: actual.mode & 0o777, sha256, blobHash: null },
        addedBlobBytes: 0,
      };
    }
    bytes = await handle.readFile();
  } finally {
    await handle.close();
  }

  if (!options.storeBlob) {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return {
      state: { kind: 'file', size: bytes.byteLength, mode, sha256, blobHash: null },
      addedBlobBytes: 0,
      bytes,
    };
  }

  const stored = await blobs.put(bytes, options.turnUsedBytes ?? 0);
  return {
    state: {
      kind: 'file',
      size: bytes.byteLength,
      mode,
      sha256: stored.sha256,
      blobHash: stored.stored ? stored.sha256 : null,
    },
    addedBlobBytes: stored.addedBytes,
    bytes,
  };
}

export function statesEqual(a: ObservedFileState, b: ObservedFileState): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'absent') return true;
  if (a.kind === 'file' && b.kind === 'file') {
    return a.size === b.size && a.sha256 === b.sha256 && a.mode === b.mode;
  }
  if (a.kind === 'untrackable' && b.kind === 'untrackable') {
    return a.reason === b.reason;
  }
  return false;
}

function isLikelyBinary(bytes: Buffer): boolean {
  const sample = bytes.subarray(0, Math.min(bytes.byteLength, 8192));
  return sample.includes(0);
}

export function countLineChanges(beforeBytes: Buffer | undefined, afterBytes: Buffer | undefined): { addedLines: number; removedLines: number } {
  if ((beforeBytes && isLikelyBinary(beforeBytes)) || (afterBytes && isLikelyBinary(afterBytes))) {
    return { addedLines: 0, removedLines: 0 };
  }
  const splitLines = (buf: Buffer | undefined): string[] => {
    if (!buf || buf.byteLength === 0) return [];
    const text = buf.toString('utf8').replace(/\r\n/g, '\n');
    const lines = text.split('\n');
    if (lines.at(-1) === '') lines.pop();
    return lines;
  };
  const oldLines = splitLines(beforeBytes);
  const newLines = splitLines(afterBytes);

  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix
    && suffix < newLines.length - prefix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }
  return {
    removedLines: oldLines.length - prefix - suffix,
    addedLines: newLines.length - prefix - suffix,
  };
}

export function displayRelativePath(fullPath: string, projectCwd: string | null | undefined): string {
  if (!projectCwd) return fullPath;
  const rel = relative(projectCwd, fullPath);
  if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel)) return fullPath;
  return rel;
}
