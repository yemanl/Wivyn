import { execFile } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { ModuleError } from '@wivyn/protocol';

const exec = promisify(execFile);

/** The canonical path of an existing absolute directory; `invalid_project` otherwise. */
export async function projectDirectory(path: string) {
  if (!isAbsolute(path)) throw new ModuleError('invalid_project');
  const cwd = await realpath(path).catch(() => {
    throw new ModuleError('invalid_project');
  });
  if (!(await stat(cwd)).isDirectory()) throw new ModuleError('invalid_project');
  return cwd;
}

async function resolveGitDir(cwd: string): Promise<string | null> {
  let dir = cwd;
  for (;;) {
    const dotGit = join(dir, '.git');
    try {
      const info = await stat(dotGit);
      if (info.isDirectory()) return dotGit;
      if (info.isFile()) {
        const content = (await readFile(dotGit, 'utf8')).trim();
        if (content.startsWith('gitdir:')) {
          return resolve(dir, content.slice('gitdir:'.length).trim());
        }
      }
    } catch {
      // Not at this level; walk up.
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export async function projectBranch(cwd: string): Promise<string | null> {
  const gitDir = await resolveGitDir(cwd);
  if (!gitDir) return null;
  try {
    const head = (await readFile(join(gitDir, 'HEAD'), 'utf8')).trim();
    if (head.startsWith('ref: refs/heads/')) {
      return head.slice('ref: refs/heads/'.length).trim() || null;
    }
    if (!head.startsWith('ref:')) {
      // Detached HEAD — matches `git symbolic-ref --quiet --short HEAD` (exits non-zero).
      return null;
    }
  } catch {
    return null;
  }
  try {
    const { stdout } = await exec('git', ['-C', cwd, 'symbolic-ref', '--quiet', '--short', 'HEAD'], {
      timeout: 1000,
      maxBuffer: 8192,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/** Resolves unique project branches concurrently, deduplicating repeated cwds. */
export async function projectBranches(cwds: Iterable<string>): Promise<Map<string, string | null>> {
  const unique = [...new Set(cwds)];
  const resolved = await Promise.all(unique.map(async cwd => [cwd, await projectBranch(cwd)] as const));
  return new Map(resolved);
}
