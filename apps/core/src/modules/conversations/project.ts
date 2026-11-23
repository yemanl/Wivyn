import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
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

export async function projectBranch(cwd: string): Promise<string | null> {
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
