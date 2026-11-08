import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

// Snapshots of project files and the line diffs between them. Sensitive and ignored paths are never read.

/** The longest file text kept for a diff. */
export const CAPTURE_LIMIT = 16_384;
/** One file a tool wrote: its text before and after, each at most `CAPTURE_LIMIT` characters; null when absent. */
export type FileChange = { path: string; before: string | null; after: string | null };

export function fileDiff(before: string | null, after: string | null) {
  const oldLines = before === null ? [] : before.split('\n');
  const newLines = after === null ? [] : after.split('\n');
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start++;
  let end = 0;
  while (end < oldLines.length - start && end < newLines.length - start && oldLines[oldLines.length - end - 1] === newLines[newLines.length - end - 1]) end++;
  return [
    ...(start > 0 ? ['...'] : []),
    ...oldLines.slice(start, oldLines.length - end).map((line, index) => `-${start + index + 1} ${line}`),
    ...newLines.slice(start, newLines.length - end).map((line, index) => `+${start + index + 1} ${line}`),
    ...(end > 0 ? ['...'] : []),
  ].join('\n');
}

const exec = promisify(execFile);
export const PROJECT_FILE_LIMIT = 2000;
export const PROJECT_TEXT_LIMIT = 1_048_576;
/**
 * A project's readable files, the ignored paths (`excluded`), the listed paths it did not read (`unread`: private,
 * binary, too large or past a limit), and how many paths it skipped in all.
 */
export type ProjectCapture = { cwd: string; files: { path: string; text: string | null }[]; excluded?: string[]; unread?: string[]; skipped: number };
const gitOptions = { timeout: 2000, maxBuffer: 1_048_576, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } };

export async function captureGitAllowed(cwd: string, path: string): Promise<boolean> {
  try {
    await exec('git', ['-C', cwd, 'check-ignore', '--no-index', '--quiet', '--', path], gitOptions);
    return false;
  } catch (error) {
    return !!error && typeof error === 'object' && 'code' in error && error.code === 1;
  }
}

export async function isGitProject(cwd: string) {
  try { await exec('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], gitOptions); return true; }
  catch { return false; }
}
export type TurnDelta = { files: { path: string; diff: string }[]; incomplete: boolean; skipped: number; scope: 'project' | 'tools' };
/**
 * A turn's files as they were before it: the text of each file it changed or may have changed (null: the file did not
 * exist), and `missed`, files it changed whose earlier text was never read.
 */
export type Baseline = { files: { path: string; before: string | null }[]; missed: string[] };

export function capturePathAllowed(path: string) {
  return path.split(/[\\/]/).every(part => part && part !== '..' && !part.startsWith('.') &&
    !/(credential|secret|token|password|id_rsa|id_ed25519)/i.test(part) &&
    !/\.(db|sqlite\d*|db3|pem|key|p12|pfx|keystore)(-wal|-shm|-journal)?$/i.test(part));
}

export async function captureText(path: string, cwd?: string): Promise<string | null | undefined> {
  try {
    if (cwd) {
      const canonical = await realpath(path);
      const local = relative(cwd, canonical);
      if (local.startsWith(`..${sep}`) || local === '..' || isAbsolute(local) || !capturePathAllowed(local)) return undefined;
    }
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== 1 || info.size > CAPTURE_LIMIT * 4) return undefined;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const actual = await file.stat();
      if (actual.dev !== info.dev || actual.ino !== info.ino || actual.size > CAPTURE_LIMIT * 4) return undefined;
      const buffer = Buffer.alloc(CAPTURE_LIMIT * 4 + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead));
      return bytesRead <= CAPTURE_LIMIT * 4 && text.length <= CAPTURE_LIMIT && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text) ? text : undefined;
    } finally { await file.close(); }
  } catch (error) {
    return error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT' ? null : undefined;
  }
}

export async function captureProject(cwd: string): Promise<ProjectCapture | null> {
  const options = gitOptions;
  try {
    cwd = await realpath(cwd);
    await exec('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], options);
  } catch { return null; }
  try {
    const [{ stdout }, ignored] = await Promise.all([
      exec('git', ['-C', cwd, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'], options),
      exec('git', ['-C', cwd, 'ls-files', '-z', '--cached', '--others', '--ignored', '--exclude-standard', '--', '.'], options),
    ]);
    const excluded = new Set(ignored.stdout.split('\0').filter(Boolean));
    const names = [...new Set(stdout.split('\0').filter(Boolean))].sort();
    const files: ProjectCapture['files'] = [];
    const unread: string[] = [];
    let skipped = excluded.size;
    let size = 0;
    const skip = (path: string) => { skipped++; if (path.length <= 4096 && unread.length < PROJECT_FILE_LIMIT) unread.push(path); };
    for (const path of names) {
      if (excluded.has(path)) continue;
      if (!capturePathAllowed(path) || resolve(cwd, path).length > 4096 || files.length >= PROJECT_FILE_LIMIT) { skip(path); continue; }
      const text = await captureText(resolve(cwd, path), cwd);
      if (text === undefined || size + (text?.length ?? 0) > PROJECT_TEXT_LIMIT) { skip(path); continue; }
      size += text?.length ?? 0;
      files.push({ path, text });
    }
    return { cwd, files, excluded: [...excluded].filter(path => path.length <= 4096).slice(0, PROJECT_FILE_LIMIT), unread, skipped };
  } catch { return { cwd, files: [], skipped: 1 }; }
}

/**
 * What a turn changed between two snapshots of its project: the delta shown in the transcript, and the baseline that
 * undoes it. A file the turn may have changed but that is no longer read (removed, ignored or too large now) is in the
 * baseline with its earlier text, since writing that back is right either way.
 */
export async function projectChanges(before: ProjectCapture, after: ProjectCapture): Promise<{ delta: TurnDelta; baseline: Baseline }> {
  const previous = new Map(before.files.map(file => [file.path, file.text]));
  const current = new Map(after.files.map(file => [file.path, file.text]));
  const files: TurnDelta['files'] = [];
  const baseline: Baseline = { files: [], missed: [] };
  // Every path the snapshot skipped is named, so a path it neither read nor named did not exist.
  const named = new Set([...(before.excluded ?? []), ...(before.unread ?? [])]);
  const beforeWhole = before.excluded !== undefined && before.unread !== undefined && named.size >= before.skipped;
  let skipped = before.skipped + after.skipped;
  let remaining = 65_536;
  for (const path of new Set([...previous.keys(), ...current.keys()])) {
    const absolute = resolve(before.cwd, path);
    if (previous.has(path)) { if (!current.has(path) || previous.get(path) !== current.get(path)) baseline.files.push({ path: absolute, before: previous.get(path) ?? null }); }
    else if (beforeWhole && !named.has(path)) baseline.files.push({ path: absolute, before: null });
    else baseline.missed.push(absolute);
    if ((!previous.has(path) && before.excluded === undefined) ||
      before.excluded?.includes(path) || after.excluded?.includes(path) ||
      (!previous.has(path) && before.skipped > (before.excluded?.length ?? 0)) ||
      (!current.has(path) && after.skipped > (after.excluded?.length ?? 0))) { skipped++; continue; }
    if (!current.has(path)) {
      if (!await captureGitAllowed(after.cwd, path)) { skipped++; continue; }
      try { await lstat(resolve(after.cwd, path)); skipped++; continue; }
      catch (error) {
        if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') { skipped++; continue; }
      }
    }
    const old = previous.get(path) ?? null;
    const next = current.get(path) ?? null;
    if (old === next) continue;
    const diff = fileDiff(old, next);
    if (files.length >= 200 || diff.length > remaining) { skipped++; continue; }
    files.push({ path: absolute, diff });
    remaining -= diff.length;
  }
  return { delta: { files, incomplete: skipped > 0, skipped, scope: 'project' }, baseline };
}

