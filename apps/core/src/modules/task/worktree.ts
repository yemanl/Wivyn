import { execFile as execFileCb } from 'node:child_process';
import { lstat, mkdir, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { withMapLock } from './background-control.js';

const execFile = promisify(execFileCb);

const GIT_TIMEOUT_MS = 30_000;
const COW_COPY_TIMEOUT_MS = 30_000;
const MAX_REPORTED_STATUS_ENTRIES = 10;

/**
 * Whitelisted dependency/build cache directories eligible for macOS APFS CoW cloning (`cp -cR`)
 * when creating an isolated subagent worktree.
 */
export const WORKTREE_COW_CACHE_DIRS = ['node_modules', '.build', 'target'] as const;

export type WorktreeRuntimeOptions = {
  /** Override `process.platform` (for deterministic tests of non-macOS degradation). */
  readonly platform?: NodeJS.Platform | undefined;
  /** Override APFS CoW copy implementation (defaults to `/bin/cp -cR`). */
  readonly cowCopy?: ((src: string, dest: string) => Promise<void>) | undefined;
  /** Override cache directory whitelist (defaults to `WORKTREE_COW_CACHE_DIRS`). */
  readonly cowCacheDirs?: readonly string[] | undefined;
};

export type GitWorktreeSource = {
  readonly sourceRepoDir: string;
  readonly baseHead: string;
  readonly relativeSubdir: string;
};

export type CreatedWorktree = {
  readonly sourceRepoDir: string;
  readonly worktreePath: string;
  readonly workingDir: string;
  readonly baseHead: string;
  readonly clonedDirs: string[];
  readonly skippedCowDirs: string[];
};

export type WorktreeInspection = {
  readonly exists: boolean;
  readonly dirty: boolean;
  readonly hasUncommittedChanges: boolean;
  readonly hasNewCommits: boolean;
  readonly hasAttachedBranch: boolean;
  readonly currentHead: string | null;
  readonly branchName: string | null;
  readonly commitsAhead: number;
  readonly changedEntries: readonly string[];
  readonly inspectionError?: string | undefined;
};

export type WorktreeCleanupOutcome = {
  readonly action: 'cleaned' | 'retained';
  readonly worktreePath: string;
  readonly inspection: WorktreeInspection;
  readonly notice: string;
};

const repoLocks = new Map<string, Promise<unknown>>();

function withRepoLock<T>(repoKey: string, fn: () => Promise<T>): Promise<T> {
  return withMapLock(repoLocks, repoKey, fn);
}

async function runGit(
  cwd: string,
  args: readonly string[],
): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await execFile('git', [...args], {
    cwd,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
    },
  });
  return { stdout: String(stdout), stderr: String(stderr) };
}

async function defaultCowCopy(src: string, dest: string): Promise<void> {
  await execFile('/bin/cp', ['-cR', src, dest], {
    timeout: COW_COPY_TIMEOUT_MS,
    maxBuffer: 1024 * 1024,
  });
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function normalizePosixRel(relPath: string): string {
  return relPath.split(sep).join('/').replace(/^\/+|\/+$/g, '');
}

/** Directory under `task` module storage that owns isolated git worktrees. */
export function worktreesRootOf(moduleDirectory: string): string {
  return join(moduleDirectory, 'worktrees');
}

/** Deterministic worktree directory path for a given `agentId`. */
export function worktreePathForAgent(moduleDirectory: string, agentId: string): string {
  const safeId = agentId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return join(worktreesRootOf(moduleDirectory), safeId);
}

/**
 * Validates that `targetDir` is inside a Git working tree with a valid `HEAD` commit.
 * Never degrades silently for non-Git directories or unborn repositories.
 */
export async function resolveGitWorktreeSource(targetDir: string): Promise<GitWorktreeSource> {
  const canonicalTarget = await realpath(targetDir);
  let topLevelRaw: string;
  try {
    const res = await runGit(canonicalTarget, ['rev-parse', '--show-toplevel']);
    topLevelRaw = res.stdout.trim();
  } catch {
    throw new Error(
      `isolation="worktree" requires a Git repository, but "${canonicalTarget}" is not inside a Git working tree.`,
    );
  }
  if (!topLevelRaw) {
    throw new Error(
      `isolation="worktree" requires a Git repository, but "${canonicalTarget}" is not inside a Git working tree.`,
    );
  }
  const sourceRepoDir = await realpath(topLevelRaw);

  let baseHead: string;
  try {
    const res = await runGit(sourceRepoDir, ['rev-parse', '--verify', 'HEAD']);
    baseHead = res.stdout.trim();
  } catch {
    throw new Error(
      `isolation="worktree" requires at least one commit (HEAD) in Git repository "${sourceRepoDir}".`,
    );
  }
  if (!baseHead) {
    throw new Error(
      `isolation="worktree" requires at least one commit (HEAD) in Git repository "${sourceRepoDir}".`,
    );
  }

  const rawRel = relative(sourceRepoDir, canonicalTarget);
  const relativeSubdir =
    rawRel && rawRel !== '.' && !rawRel.startsWith('..') && !isAbsolute(rawRel) ? rawRel : '';

  return { sourceRepoDir, baseHead, relativeSubdir };
}

/**
 * Clones whitelisted build/dependency cache directories using APFS CoW (`cp -cR`) on macOS.
 * Non-macOS platforms, cross-device/non-APFS errors, missing sources, symlinks, and already-tracked
 * destinations are safely skipped without throwing.
 */
export async function cloneCacheDirsWithCow(params: {
  readonly sourceRepoDir: string;
  readonly worktreePath: string;
  readonly relativeSubdir?: string | undefined;
  readonly options?: WorktreeRuntimeOptions | undefined;
}): Promise<{ readonly clonedDirs: string[]; readonly skippedCowDirs: string[] }> {
  const platform = params.options?.platform ?? process.platform;
  const cacheNames = params.options?.cowCacheDirs ?? WORKTREE_COW_CACHE_DIRS;
  const cowCopy = params.options?.cowCopy ?? defaultCowCopy;

  const candidateBases = params.relativeSubdir
    ? ['', normalizePosixRel(params.relativeSubdir)]
    : [''];

  const clonedDirs: string[] = [];
  const skippedCowDirs: string[] = [];
  const seen = new Set<string>();

  for (const base of candidateBases) {
    for (const name of cacheNames) {
      const relPosix = base ? `${base}/${name}` : name;
      if (seen.has(relPosix)) continue;
      seen.add(relPosix);

      const src = base ? join(params.sourceRepoDir, base, name) : join(params.sourceRepoDir, name);
      const dest = base ? join(params.worktreePath, base, name) : join(params.worktreePath, name);

      const srcStat = await lstat(src).catch(() => null);
      if (!srcStat || !srcStat.isDirectory() || srcStat.isSymbolicLink()) continue;

      const destStat = await lstat(dest).catch(() => null);
      if (destStat) continue; // Never overwrite tracked or already-present directories.

      if (platform !== 'darwin') {
        skippedCowDirs.push(relPosix);
        continue;
      }

      try {
        await mkdir(dirname(dest), { recursive: true });
        await cowCopy(src, dest);
        clonedDirs.push(relPosix);
      } catch {
        skippedCowDirs.push(relPosix);
        await rm(dest, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  return { clonedDirs, skippedCowDirs };
}

/**
 * Creates a detached `git worktree` under `<worktreesRoot>/<agentId>` and clones whitelisted
 * cache directories via APFS CoW when supported. Serialized per source repository to avoid git
 * metadata lock contention across parallel spawns.
 */
export async function createIsolatedWorktree(params: {
  readonly moduleDirectory: string;
  readonly agentId: string;
  readonly targetDir: string;
  readonly options?: WorktreeRuntimeOptions | undefined;
}): Promise<CreatedWorktree> {
  const source = await resolveGitWorktreeSource(params.targetDir);
  const worktreesRoot = worktreesRootOf(params.moduleDirectory);
  await mkdir(worktreesRoot, { recursive: true, mode: 0o700 });
  const plannedPath = worktreePathForAgent(params.moduleDirectory, params.agentId);

  return withRepoLock(source.sourceRepoDir, async () => {
    // Re-read HEAD inside the lock so baseHead matches what `git worktree add` checks out.
    const latestSource = await resolveGitWorktreeSource(params.targetDir);
    await runGit(latestSource.sourceRepoDir, [
      'worktree',
      'add',
      '--detach',
      plannedPath,
      latestSource.baseHead,
    ]);

    try {
      const canonicalWorktree = await realpath(plannedPath);
      const workingDir = latestSource.relativeSubdir
        ? join(canonicalWorktree, latestSource.relativeSubdir)
        : canonicalWorktree;
      const { clonedDirs, skippedCowDirs } = await cloneCacheDirsWithCow({
        sourceRepoDir: latestSource.sourceRepoDir,
        worktreePath: canonicalWorktree,
        relativeSubdir: latestSource.relativeSubdir,
        options: params.options,
      });
      return {
        sourceRepoDir: latestSource.sourceRepoDir,
        worktreePath: canonicalWorktree,
        workingDir,
        baseHead: latestSource.baseHead,
        clonedDirs,
        skippedCowDirs,
      };
    } catch (error) {
      await runGit(latestSource.sourceRepoDir, ['worktree', 'remove', '--force', plannedPath]).catch(
        () => {},
      );
      await runGit(latestSource.sourceRepoDir, ['worktree', 'prune']).catch(() => {});
      await rm(plannedPath, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  });
}

function parsePorcelainPath(line: string): string {
  const raw = line.slice(3).trim();
  const arrow = raw.indexOf(' -> ');
  const candidate = arrow >= 0 ? raw.slice(arrow + 4).trim() : raw;
  return candidate.replace(/^"|"$/g, '').replace(/\/+$/g, '');
}

/**
 * Inspects a worktree for uncommitted/untracked changes, new commits, or an attached named branch.
 * Fails SAFE: if git inspection fails for any reason, reports `dirty: true` so code is never lost.
 */
export async function inspectWorktree(params: {
  readonly worktreePath: string;
  readonly baseHead: string | null;
  readonly clonedDirs?: readonly string[] | undefined;
}): Promise<WorktreeInspection> {
  const existsStat = await lstat(params.worktreePath).catch(() => null);
  if (!existsStat) {
    return {
      exists: false,
      dirty: false,
      hasUncommittedChanges: false,
      hasNewCommits: false,
      hasAttachedBranch: false,
      currentHead: null,
      branchName: null,
      commitsAhead: 0,
      changedEntries: [],
    };
  }

  const clonedSet = new Set((params.clonedDirs ?? []).map(normalizePosixRel));

  let statusOut: string;
  try {
    const res = await runGit(params.worktreePath, [
      'status',
      '--porcelain',
      '--untracked-files=normal',
    ]);
    statusOut = res.stdout;
  } catch (error) {
    return {
      exists: true,
      dirty: true,
      hasUncommittedChanges: false,
      hasNewCommits: false,
      hasAttachedBranch: false,
      currentHead: null,
      branchName: null,
      commitsAhead: 0,
      changedEntries: [],
      inspectionError: error instanceof Error ? error.message : String(error),
    };
  }

  const changedEntries: string[] = [];
  for (const rawLine of statusOut.split(/\r?\n/)) {
    if (!rawLine) continue;
    const isUntracked = rawLine.startsWith('?? ');
    const relPath = normalizePosixRel(parsePorcelainPath(rawLine));
    if (isUntracked && clonedSet.has(relPath)) continue;
    changedEntries.push(rawLine.trim());
  }

  let currentHead: string | null = null;
  try {
    const res = await runGit(params.worktreePath, ['rev-parse', '--verify', 'HEAD']);
    currentHead = res.stdout.trim() || null;
  } catch (error) {
    return {
      exists: true,
      dirty: true,
      hasUncommittedChanges: changedEntries.length > 0,
      hasNewCommits: false,
      hasAttachedBranch: false,
      currentHead: null,
      branchName: null,
      commitsAhead: 0,
      changedEntries: changedEntries.slice(0, MAX_REPORTED_STATUS_ENTRIES),
      inspectionError: error instanceof Error ? error.message : String(error),
    };
  }

  let branchName: string | null = null;
  try {
    const branchRes = await runGit(params.worktreePath, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    branchName = branchRes.stdout.trim() || null;
  } catch {
    branchName = null; // Detached HEAD exits 1.
  }

  const hasAttachedBranch = branchName !== null;
  let hasNewCommits = false;
  let commitsAhead = 0;

  if (params.baseHead && currentHead && currentHead !== params.baseHead) {
    hasNewCommits = true;
    try {
      const countRes = await runGit(params.worktreePath, [
        'rev-list',
        '--count',
        `${params.baseHead}..HEAD`,
      ]);
      const parsed = Number.parseInt(countRes.stdout.trim(), 10);
      commitsAhead = Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
    } catch {
      commitsAhead = 1;
    }
  }

  const hasUncommittedChanges = changedEntries.length > 0;
  const dirty = hasUncommittedChanges || hasNewCommits || hasAttachedBranch;

  return {
    exists: true,
    dirty,
    hasUncommittedChanges,
    hasNewCommits,
    hasAttachedBranch,
    currentHead,
    branchName,
    commitsAhead,
    changedEntries: changedEntries.slice(0, MAX_REPORTED_STATUS_ENTRIES),
  };
}

export function formatWorktreeNotice(
  action: 'cleaned' | 'retained',
  worktreePath: string,
  inspection: WorktreeInspection,
): string {
  if (action === 'cleaned') {
    return `[Worktree cleaned] Isolated worktree at ${worktreePath} had no uncommitted changes or new commits and was removed.`;
  }

  const reasons: string[] = [];
  if (inspection.hasUncommittedChanges) {
    const count = inspection.changedEntries.length;
    reasons.push(`uncommitted changes (${count}${count >= MAX_REPORTED_STATUS_ENTRIES ? '+' : ''} path${count === 1 ? '' : 's'})`);
  }
  if (inspection.hasNewCommits) {
    const n = Math.max(1, inspection.commitsAhead);
    reasons.push(`${n} new commit${n === 1 ? '' : 's'}`);
  }
  if (inspection.hasAttachedBranch && inspection.branchName) {
    reasons.push(`checked-out branch "${inspection.branchName}"`);
  }
  if (inspection.inspectionError) {
    reasons.push(`git inspection error (${inspection.inspectionError})`);
  }
  const detail = reasons.length > 0 ? reasons.join(', ') : 'unverified changes';
  return `[Worktree retained] Isolated worktree at ${worktreePath} was preserved because it has ${detail}. Inspect or merge changes before removing it manually.`;
}

/**
 * Resolves the source Git repository root from a worktree's `.git` file pointer (`gitdir: ...`),
 * used when cleaning up untracked orphan worktrees on startup.
 */
async function resolveSourceRepoFromWorktreeGitFile(worktreePath: string): Promise<string | null> {
  try {
    const dotGitPath = join(worktreePath, '.git');
    const st = await lstat(dotGitPath);
    if (!st.isFile()) return null;
    const content = await readFile(dotGitPath, 'utf8');
    const match = content.match(/^gitdir:\s*(.+)$/m);
    if (!match?.[1]) return null;
    const gitdir = resolve(worktreePath, match[1].trim());
    // Standard layout: <repo>/.git/worktrees/<name>
    const commonDirRes = await runGit(worktreePath, ['rev-parse', '--git-common-dir']);
    const commonDir = resolve(worktreePath, commonDirRes.stdout.trim());
    const repoRoot = dirname(commonDir);
    if (!repoRoot || repoRoot === gitdir) return null;
    return await realpath(repoRoot).catch(() => repoRoot);
  } catch {
    return null;
  }
}

/**
 * Checks whether `commitSha` is reachable from at least one ref (branch, tag, or HEAD) in
 * `sourceRepoDir`. Used when inspecting orphan worktrees with no persisted `baseHead` so a
 * dangling commit inside an orphan worktree is never silently lost.
 */
async function isCommitReachableInRepo(sourceRepoDir: string, commitSha: string): Promise<boolean> {
  try {
    const res = await runGit(sourceRepoDir, [
      'for-each-ref',
      `--contains=${commitSha}`,
      '--count=1',
      '--format=%(refname)',
    ]);
    if (res.stdout.trim().length > 0) return true;
    const headRes = await runGit(sourceRepoDir, ['merge-base', '--is-ancestor', commitSha, 'HEAD'])
      .then(() => true)
      .catch(() => false);
    return headRes;
  } catch {
    return false;
  }
}

/**
 * Safely removes an isolated worktree if and only if it has zero uncommitted changes, zero new
 * commits, and no attached branch. Retains the worktree with an explicit notice otherwise.
 */
export async function cleanupWorktreeSafely(params: {
  readonly sourceRepoDir: string | null;
  readonly worktreePath: string;
  readonly baseHead: string | null;
  readonly clonedDirs?: readonly string[] | undefined;
}): Promise<WorktreeCleanupOutcome> {
  const effectiveSource =
    params.sourceRepoDir ?? (await resolveSourceRepoFromWorktreeGitFile(params.worktreePath));
  const lockKey = effectiveSource ?? params.worktreePath;

  return withRepoLock(lockKey, async () => {
    let inspection = await inspectWorktree({
      worktreePath: params.worktreePath,
      baseHead: params.baseHead,
      clonedDirs: params.clonedDirs,
    });

    if (!inspection.exists) {
      if (effectiveSource) {
        await runGit(effectiveSource, ['worktree', 'prune']).catch(() => {});
      }
      return {
        action: 'cleaned',
        worktreePath: params.worktreePath,
        inspection,
        notice: formatWorktreeNotice('cleaned', params.worktreePath, inspection),
      };
    }

    if (
      !inspection.dirty &&
      params.baseHead === null &&
      effectiveSource &&
      inspection.currentHead &&
      !(await isCommitReachableInRepo(effectiveSource, inspection.currentHead))
    ) {
      inspection = {
        ...inspection,
        dirty: true,
        hasNewCommits: true,
        commitsAhead: 1,
      };
    }

    if (inspection.dirty) {
      return {
        action: 'retained',
        worktreePath: params.worktreePath,
        inspection,
        notice: formatWorktreeNotice('retained', params.worktreePath, inspection),
      };
    }

    // Confirmed clean: remove CoW-cloned cache dirs strictly inside worktreePath first so
    // `git worktree remove` does not reject untracked cache dirs.
    const canonicalRoot = await realpath(params.worktreePath).catch(() => params.worktreePath);
    for (const rel of params.clonedDirs ?? []) {
      const target = resolve(canonicalRoot, normalizePosixRel(rel));
      if (isInsideRoot(canonicalRoot, target)) {
        await rm(target, { recursive: true, force: true }).catch(() => {});
      }
    }

    if (!effectiveSource) {
      return {
        action: 'retained',
        worktreePath: params.worktreePath,
        inspection: {
          ...inspection,
          dirty: true,
          inspectionError: 'Unable to locate source Git repository for worktree removal.',
        },
        notice: formatWorktreeNotice('retained', params.worktreePath, {
          ...inspection,
          dirty: true,
          inspectionError: 'Unable to locate source Git repository for worktree removal.',
        }),
      };
    }

    try {
      await runGit(effectiveSource, ['worktree', 'remove', canonicalRoot]);
    } catch {
      // Git can refuse non-force remove when gitignored build outputs exist inside the worktree.
      // Re-verify cleanliness before attempting `--force`.
      const recheck = await inspectWorktree({
        worktreePath: canonicalRoot,
        baseHead: params.baseHead,
        clonedDirs: params.clonedDirs,
      });
      if (recheck.dirty) {
        return {
          action: 'retained',
          worktreePath: params.worktreePath,
          inspection: recheck,
          notice: formatWorktreeNotice('retained', params.worktreePath, recheck),
        };
      }
      await runGit(effectiveSource, ['worktree', 'remove', '--force', canonicalRoot]);
    }

    await runGit(effectiveSource, ['worktree', 'prune']).catch(() => {});
    return {
      action: 'cleaned',
      worktreePath: params.worktreePath,
      inspection,
      notice: formatWorktreeNotice('cleaned', params.worktreePath, inspection),
    };
  });
}

/**
 * Startup orphan cleanup: inspects directories under `<moduleDirectory>/worktrees/` that have no
 * matching row in `tasks.sqlite`. Removes only provably clean git worktrees or empty directories;
 * preserves any directory with uncommitted changes, branches, or uninspectable contents.
 */
export async function cleanupOrphanWorktrees(params: {
  readonly moduleDirectory: string;
  readonly knownAgentIds: ReadonlySet<string>;
  readonly options?: WorktreeRuntimeOptions | undefined;
}): Promise<{ readonly cleaned: string[]; readonly retained: string[] }> {
  const root = worktreesRootOf(params.moduleDirectory);
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const cleaned: string[] = [];
  const retained: string[] = [];
  const cacheDirs = params.options?.cowCacheDirs ?? WORKTREE_COW_CACHE_DIRS;

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (params.knownAgentIds.has(entry.name)) continue;

    const fullPath = join(root, entry.name);
    const children = await readdir(fullPath).catch(() => null);
    if (children && children.length === 0) {
      await rm(fullPath, { recursive: true, force: true }).catch(() => {});
      cleaned.push(fullPath);
      continue;
    }

    const sourceRepoDir = await resolveSourceRepoFromWorktreeGitFile(fullPath);
    if (!sourceRepoDir) {
      retained.push(fullPath);
      continue;
    }

    try {
      const outcome = await cleanupWorktreeSafely({
        sourceRepoDir,
        worktreePath: fullPath,
        baseHead: null,
        clonedDirs: cacheDirs,
      });
      if (outcome.action === 'cleaned') cleaned.push(fullPath);
      else retained.push(fullPath);
    } catch {
      retained.push(fullPath);
    }
  }

  return { cleaned, retained };
}
