import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { GitStatusSchema, type GitChangedFile, type GitStatus } from '@wivyn/protocol';

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 1500;
const GIT_MAX_BUFFER = 4 * 1024 * 1024;
const MAX_GIT_FILES = 200;

export const NOT_A_GIT_REPO: GitStatus = {
  isRepo: false,
  root: null,
  branch: null,
  detached: false,
  ahead: 0,
  behind: 0,
  dirtyCount: 0,
  files: [],
  truncated: false,
};

function gitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
  };
}

async function runGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args],
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER,
        encoding: 'utf8',
        env: gitEnv(),
      },
    );
    return stdout;
  } catch {
    return null;
  }
}

/** Extracts the remainder of `record` after `spaceCount` single-space-delimited fields. */
function fieldAfterSpaces(record: string, spaceCount: number): string {
  let idx = 0;
  for (let seen = 0; seen < spaceCount; seen++) {
    const next = record.indexOf(' ', idx);
    if (next === -1) return '';
    idx = next + 1;
  }
  return record.slice(idx);
}

function classifyOrdinaryStatus(x: string, y: string): GitChangedFile['status'] {
  if (x === 'A' || y === 'A') return 'added';
  if (x === 'D' || y === 'D') return 'deleted';
  return 'modified';
}

/** Parses `git status --porcelain=v2 --branch -z --untracked-files=normal` stdout. */
export function parsePorcelainV2(stdout: string, root: string): GitStatus {
  const tokens = stdout.split('\0');
  let oid: string | null = null;
  let headName: string | null = null;
  let ahead = 0;
  let behind = 0;
  let dirtyCount = 0;
  const files: GitChangedFile[] = [];

  const pushFile = (entry: GitChangedFile) => {
    dirtyCount++;
    if (files.length < MAX_GIT_FILES) {
      files.push(entry);
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (!token) continue;

    if (token.startsWith('# ')) {
      if (token.startsWith('# branch.oid ')) {
        oid = token.slice('# branch.oid '.length).trim() || null;
      } else if (token.startsWith('# branch.head ')) {
        headName = token.slice('# branch.head '.length).trim() || null;
      } else if (token.startsWith('# branch.ab ')) {
        const match = /^# branch\.ab \+(\d+) -(\d+)$/.exec(token);
        if (match) {
          ahead = Number(match[1]);
          behind = Number(match[2]);
        }
      }
      continue;
    }

    const kind = token[0];
    if (kind === '1' && token.length > 4) {
      const x = token[2]!;
      const y = token[3]!;
      const path = fieldAfterSpaces(token, 8);
      if (path) {
        pushFile({
          path,
          status: classifyOrdinaryStatus(x, y),
          staged: x !== '.',
          unstaged: y !== '.',
        });
      }
    } else if (kind === '2' && token.length > 4) {
      const x = token[2]!;
      const y = token[3]!;
      const path = fieldAfterSpaces(token, 9);
      // Rename/copy records are followed by an extra NUL-terminated original path token.
      i++;
      if (path) {
        pushFile({
          path,
          status: 'renamed',
          staged: x !== '.',
          unstaged: y !== '.',
        });
      }
    } else if (kind === 'u' && token.length > 4) {
      const x = token[2]!;
      const y = token[3]!;
      const path = fieldAfterSpaces(token, 10);
      if (path) {
        pushFile({
          path,
          status: 'conflicted',
          staged: x !== '.',
          unstaged: y !== '.',
        });
      }
    } else if (kind === '?' && token.length > 2) {
      const path = token.slice(2);
      if (path) {
        pushFile({
          path,
          status: 'untracked',
          staged: false,
          unstaged: true,
        });
      }
    }
  }

  const detached = headName === '(detached)';
  const branch = detached
    ? (oid && oid !== '(initial)' ? oid.slice(0, 7) : null)
    : headName;

  return GitStatusSchema.parse({
    isRepo: true,
    root,
    branch,
    detached,
    ahead,
    behind,
    dirtyCount,
    files,
    truncated: dirtyCount > MAX_GIT_FILES,
  });
}

/** Reads workspace git status safely with lock-free flags and a 1.5s timeout. */
export async function getGitStatus(cwd: string): Promise<GitStatus> {
  const [topLevel, porcelain] = await Promise.all([
    runGit(cwd, ['rev-parse', '--show-toplevel']),
    runGit(cwd, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal']),
  ]);
  if (topLevel === null || porcelain === null) {
    return NOT_A_GIT_REPO;
  }
  const root = topLevel.trim();
  if (!root) {
    return NOT_A_GIT_REPO;
  }
  return parsePorcelainV2(porcelain, root);
}
