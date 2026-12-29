import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { lstat, readdir, unlink } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { isTextBuffer } from './merge.js';

const execFileAsync = promisify(execFile);

export type WorkspaceFileEdit =
  | { relPath: string; action: 'write'; content: Buffer; mode: number }
  | { relPath: string; action: 'delete' };

export type ManifestFileMeta = {
  size: number;
  mtimeMs: number;
  mode: number;
};

export type ProjectManifest = Record<string, ManifestFileMeta>;

// Resolve existing ancestors too, including a symlink to the project followed by a new file.
function canonicalTarget(path: string): string {
  let ancestor = path;
  while (true) {
    try {
      return join(realpathSync.native(ancestor), relative(ancestor, path));
    } catch (error) {
      // ENOTDIR/EACCES/ELOOP: leave the path as written so Pi's own tool reports the file error.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return path;
      if (ancestor === dirname(ancestor)) return path;
      ancestor = dirname(ancestor);
    }
  }
}

export function remapHostPathToWorkspace(rawPath: string, projectCwd: string, mountPath: string): string {
  if (!rawPath) return rawPath;
  let path = rawPath;
  if (path === '~' || path.startsWith('~/')) path = join(homedir(), path.slice(2));
  if (path.startsWith('file://')) {
    try {
      path = fileURLToPath(path);
    } catch {
      // Pi treats malformed URLs as ordinary relative paths.
    }
  }
  const target = resolve(mountPath, path);
  const map = (root: string, candidate: string) => {
    const suffix = relative(root, candidate);
    return suffix === '..' || suffix.startsWith('../') ? undefined : join(mountPath, suffix);
  };
  const normalize = (p: string) => resolve(p).replace(/^\/private(?=\/(?:tmp|var|etc)(?:\/|$))/, '');
  const direct = map(normalize(projectCwd), normalize(target))
    ?? map(canonicalTarget(resolve(projectCwd)), canonicalTarget(target));
  if (direct !== undefined) return direct;
  // Pi's `read`/`edit` fall back to alternate spellings of the given path (Unicode spaces, NFD accents,
  // curly apostrophes, narrow no-break space before AM/PM). If any spelling Pi may open lands inside the
  // project, remap it too, so an isolated workspace never reaches the host project through a spelling variant.
  for (const spelling of readToolSpellings(target)) {
    if (spelling === target) continue;
    const mapped = map(normalize(projectCwd), normalize(spelling))
      ?? map(canonicalTarget(resolve(projectCwd)), canonicalTarget(spelling));
    if (mapped !== undefined) return mapped;
  }
  return rawPath;
}

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/** Mirror of Pi Durable `resolveReadToolPath()` spellings, plus the reverse apostrophe and NFC forms. */
function readToolSpellings(path: string): string[] {
  const out = new Set<string>();
  for (const base of [path, path.replace(UNICODE_SPACES, ' ')]) {
    for (const a of [base, base.replace(/'/g, '\u2019'), base.replace(/\u2019/g, "'")]) {
      for (const form of [a, a.normalize('NFC'), a.normalize('NFD')]) {
        out.add(form);
        out.add(form.replace(/ (AM|PM)\./gi, '\u202F$1.'));
        out.add(form.replace(/\u202F(AM|PM)\./gi, ' $1.'));
      }
    }
  }
  return [...out];
}

/**
 * Excludes VCS internals and build-system lock/cache artifacts from host write-back and conflict detection,
 * while keeping source dotfiles like `.gitignore` and `.github/...`.
 */
export function isIgnoredWorkspacePath(relPath: string): boolean {
  const normalized = relPath.replace(/^\/+/, '').replace(/\\/g, '/');
  if (!normalized) return true;
  const parts = normalized.split('/');
  if (parts[0] === '.git') return true;
  if (parts.includes('.DS_Store')) return true;
  if (parts.includes('.build')) return true;
  return false;
}

/**
 * APFS clone-copies `sourceDir` into `stageDir` and strips Unix sockets / FIFOs / device nodes
 * (such as `.git/fsmonitor--daemon.ipc`) that LayerFS `project init` rejects.
 */
export async function stageForImport(sourceDir: string, stageDir: string): Promise<void> {
  const { rm } = await import('node:fs/promises');
  await rm(stageDir, { recursive: true, force: true }).catch(() => {});
  try {
    await execFileAsync('cp', ['-c', '-R', sourceDir, stageDir], { maxBuffer: 16 * 1024 * 1024 });
  } catch {
    await rm(stageDir, { recursive: true, force: true });
    await execFileAsync('cp', ['-R', sourceDir, stageDir], { maxBuffer: 16 * 1024 * 1024 });
  }

  async function stripSpecialNodes(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const info = await lstat(full).catch(() => null);
      if (!info) continue;
      if (info.isDirectory()) {
        await stripSpecialNodes(full);
      } else if (!info.isFile() && !info.isSymbolicLink()) {
        await unlink(full).catch(() => {});
      }
    }
  }

  await stripSpecialNodes(stageDir);
}

export async function collectFilesRecursively(dir: string, rootDir: string, out: string[]): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = join(dir, entry.name);
    const info = await lstat(full).catch(() => null);
    if (!info) continue;
    if (info.isDirectory()) {
      await collectFilesRecursively(full, rootDir, out);
    } else if (info.isFile()) {
      out.push(relative(rootDir, full).replace(/\\/g, '/'));
    }
  }
}

/**
 * Scans host project regular files into a lightweight metadata manifest for incremental LayerFS sync.
 * Skips `.git`, `.DS_Store`, `.build`, symlinks and special device nodes.
 */
export async function scanProjectManifest(projectCwd: string): Promise<ProjectManifest> {
  const manifest: ProjectManifest = {};

  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === '.DS_Store' || entry.name === '.build') continue;
      const full = join(dir, entry.name);
      const info = await lstat(full).catch(() => null);
      if (!info) continue;
      if (info.isDirectory()) {
        await walk(full);
      } else if (info.isFile()) {
        const rel = relative(projectCwd, full).replace(/\\/g, '/');
        manifest[rel] = { size: info.size, mtimeMs: Math.trunc(info.mtimeMs), mode: info.mode & 0o777 };
      }
    }
  }

  await walk(projectCwd);
  return manifest;
}

export function diffProjectManifests(
  previous: ProjectManifest,
  current: ProjectManifest,
): { addedOrModified: Array<{ relPath: string; mode: number }>; removed: string[] } {
  const addedOrModified: Array<{ relPath: string; mode: number }> = [];
  const removed: string[] = [];

  for (const [relPath, cur] of Object.entries(current)) {
    const old = previous[relPath];
    if (!old || old.size !== cur.size || old.mtimeMs !== cur.mtimeMs || old.mode !== cur.mode) {
      addedOrModified.push({ relPath, mode: cur.mode });
    }
  }
  for (const relPath of Object.keys(previous)) {
    if (!(relPath in current)) {
      removed.push(relPath);
    }
  }
  return { addedOrModified, removed };
}

export function buildStagedPreview(edits: readonly WorkspaceFileEdit[]): string {
  if (edits.length === 0) return '(no file changes)';
  const lines: string[] = [];
  let remaining = 3200;
  function append(line: string) {
    const part = line.slice(0, remaining);
    lines.push(part);
    remaining -= part.length + 1;
  }
  for (const edit of edits) {
    if (remaining <= 0) break;
    if (edit.action === 'delete') {
      append(`- [delete] ${edit.relPath}`);
      continue;
    }
    append(`- [write] ${edit.relPath} (${edit.content.length} bytes)`);
    if (remaining > 0 && isTextBuffer(edit.content)) {
      const snippet = edit.content.toString('utf8').slice(0, Math.min(800, remaining));
      append(
        `\`\`\`\n${snippet}${edit.content.length > snippet.length ? '\n...(truncated)' : ''}\n\`\`\``,
      );
    }
  }
  return lines.join('\n');
}
