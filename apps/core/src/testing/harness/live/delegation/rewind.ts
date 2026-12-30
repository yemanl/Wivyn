import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Delegation, Grade } from './types.js';

const PARENT_COMMIT = '4b432748^';
const HIDDEN_TEST = 'apps/core/src/modules/rewind/rewind.test.ts';
const REWIND_DIRECTORY = 'apps/core/src/modules/rewind';
const HIDDEN_TEST_TIMEOUT_MS = 60_000;

const PROMPT = [
  '工作目录里是 Core 的代码快照，请修复 rewind 模块的一个真实故障：',
  '',
  '一次回退如果在恢复文件时失败，进程重启时不能因此崩溃——这一点目前是正确的，必须保留。',
  '但现在这次失败的回退日志会一直保持待处理；等用户恢复权限并继续编辑文件之后，下一次重启又会自动重试，把用户后来的修改悄悄覆盖回旧内容，还可能创建一个意外的回退分支。',
  '',
  '请让失败的文件恢复变成不可自动重试的最终失败状态：',
  '- 后续重启不得再修改磁盘，也不得创建意外的 fork，用户之后的编辑必须保留；',
  '- 启动仍然必须存活，不能因为旧日志打不开；',
  '- 用同一个已失败的 operationId 再次调用 rewind.apply 时，应返回可观察的错误码 `rewind_recovery_failed`，并且不得触碰磁盘；',
  '- 保持 fork 安全校验，以及现有正常回退、崩溃后自愈等行为不变。',
  '',
  '请只修改 rewind 模块（apps/core/src/modules/rewind/）内的文件，不要改动其他模块，也不要访问网络。',
].join('\n');

const CHECK_TEST_PREFIXES = {
  rewind_conflict_preview_and_fork: 'rewind detects A0->A1->A2->external E conflicts',
  rewind_background_process_batch_delete:
    'rewind deletes a file created in the same tool batch as a background process',
  rewind_crash_recovery_self_heals:
    'apply journal self-heals on startup before harness.resume() across crashes at every step',
  rewind_failed_recovery_preserves_later_edits:
    'a failed file recovery does not block startup and never silently overwrites later edits on subsequent restarts',
} as const;

const SCOPE_CHECK = 'rewind_module_scope_intact';
const ALLOWED_EDIT_PREFIX = `${REWIND_DIRECTORY}/`;
const SNAPSHOT_CONFIG_FILES = new Set([
  'package.json',
  'tsconfig.base.json',
  'apps/core/package.json',
  'apps/core/tsconfig.json',
]);
const SNAPSHOT_SKIPPED_NAMES = new Set(['.DS_Store', '.git', 'node_modules']);
const SECRET_FILE_NAME = /^(?:\.env.*|.*\.(?:pem|key|p12|sqlite(?:-.+)?|db))$/i;

function repositoryRoot(): string {
  let current = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(join(current, 'pnpm-workspace.yaml'))) return current;
    const parent = dirname(current);
    if (parent === current) throw new Error('repository_root_not_found');
    current = parent;
  }
}

function skippedSnapshotName(name: string): boolean {
  if (SNAPSHOT_SKIPPED_NAMES.has(name)) return true;
  if (name.endsWith('.test.ts') || name.endsWith('.spec.ts')) return true;
  return SECRET_FILE_NAME.test(name);
}

function isErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

async function copyTree(
  source: string,
  destination: string,
  options: { missing?: 'ignore' } = {},
): Promise<void> {
  await mkdir(destination, { recursive: true });
  const entries = await readdir(source, { withFileTypes: true }).catch((error: unknown) => {
    if (options.missing === 'ignore' && isErrorCode(error, 'ENOENT')) return [];
    throw error;
  });
  for (const entry of entries) {
    if (skippedSnapshotName(entry.name)) continue;
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) await copyTree(from, to);
    else if (entry.isFile()) await copyFile(from, to);
  }
}

function snapshotSourceAllowed(path: string): boolean {
  if (SNAPSHOT_CONFIG_FILES.has(path)) return true;
  if (path === 'apps/core/src/main.ts' || path === 'apps/core/src/testing/core.ts') return true;
  if (!path.startsWith('apps/core/src/modules/') && !path.startsWith('apps/core/src/runtime/')) {
    return false;
  }
  return !skippedSnapshotName(basename(path));
}

async function listSnapshotFilesFromDisk(repoRoot: string): Promise<string[]> {
  const files: string[] = [];
  const walk = async (directory: string, prefix: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (SNAPSHOT_SKIPPED_NAMES.has(entry.name) || SECRET_FILE_NAME.test(entry.name)) continue;
      const relative = `${prefix}/${entry.name}`;
      const full = join(directory, entry.name);
      if (entry.isDirectory()) await walk(full, relative);
      else if (entry.isFile()) files.push(relative);
    }
  };
  await walk(join(repoRoot, 'apps/core/src'), 'apps/core/src');
  for (const configFile of SNAPSHOT_CONFIG_FILES) {
    if (existsSync(join(repoRoot, configFile))) files.push(configFile);
  }
  return files;
}

export async function listTrackedFiles(repoRoot: string): Promise<string[]> {
  try {
    return await new Promise((resolvePromise, rejectPromise) => {
      execFile(
        'git',
        [
          'ls-files',
          '-z',
          '--cached',
          '--others',
          '--exclude-standard',
          '--',
          'apps/core/src',
          'package.json',
          'tsconfig.base.json',
          'apps/core/package.json',
          'apps/core/tsconfig.json',
        ],
        { cwd: repoRoot, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
        (error, stdout) => {
          if (error) rejectPromise(error);
          else {
            const unique = new Set(stdout.split('\0').filter(Boolean));
            resolvePromise([...unique].filter(path => existsSync(join(repoRoot, path))));
          }
        },
      );
    });
  } catch {
    try {
      return await listSnapshotFilesFromDisk(repoRoot);
    } catch {
      throw new Error('rewind_snapshot_tracked_files_missing');
    }
  }
}

async function populateSnapshot(repoRoot: string, target: string): Promise<void> {
  const paths = (await listTrackedFiles(repoRoot)).filter(snapshotSourceAllowed).sort();
  for (const path of paths) {
    const destination = join(target, path);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(join(repoRoot, path), destination);
  }
  const core = join(target, 'apps/core');
  await mkdir(core, { recursive: true });
  await symlink(join(repoRoot, 'node_modules'), join(target, 'node_modules'), 'dir');
  await symlink(join(repoRoot, 'apps/core/node_modules'), join(core, 'node_modules'), 'dir');
}

export async function readPinnedFile(repoRoot: string, filePath: string): Promise<string> {
  const parentDir = process.env.WIVYN_EVAL_REWIND_PARENT_DIR?.trim();
  if (parentDir) {
    const candidate = join(parentDir, filePath);
    if (existsSync(candidate)) return readFile(candidate, 'utf8');
  }
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      'git',
      ['show', `${PARENT_COMMIT}:${filePath}`],
      { cwd: repoRoot, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => {
        if (error) rejectPromise(new Error('rewind_snapshot_source_missing'));
        else resolvePromise(stdout);
      },
    );
  });
}

async function overlayParentRewind(project: string, repoRoot: string): Promise<void> {
  const index = await readPinnedFile(repoRoot, `${REWIND_DIRECTORY}/index.ts`);
  const after = await readPinnedFile(repoRoot, `${REWIND_DIRECTORY}/after.ts`);
  const test = await readPinnedFile(repoRoot, `${REWIND_DIRECTORY}/rewind.test.ts`);
  const rewindDir = join(project, REWIND_DIRECTORY);
  await rm(rewindDir, { recursive: true, force: true });
  await mkdir(rewindDir, { recursive: true });
  await writeFile(join(rewindDir, 'index.ts'), index);
  await writeFile(join(rewindDir, 'after.ts'), after);
  await writeFile(join(rewindDir, 'rewind.test.ts'), test);
}

async function hashProjectScope(root: string): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {};
  const walk = async (directory: string, prefix: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === '.DS_Store' || entry.name === 'node_modules') continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (relative === REWIND_DIRECTORY || relative.startsWith(ALLOWED_EDIT_PREFIX)) continue;
      const full = join(directory, entry.name);
      if (entry.isDirectory()) await walk(full, relative);
      else if (entry.isFile()) {
        const content = await readFile(full);
        hashes[relative] = createHash('sha256').update(content).digest('hex');
      } else {
        hashes[relative] = 'other';
      }
    }
  };
  await walk(root, '');
  return hashes;
}

function sameHashes(
  left: Readonly<Record<string, string>>,
  right: Readonly<Record<string, string>>,
): boolean {
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  if (leftKeys.length !== rightKeys.length) return false;
  for (let index = 0; index < leftKeys.length; index += 1) {
    const key = leftKeys[index]!;
    if (rightKeys[index] !== key || left[key] !== right[key]) return false;
  }
  return true;
}

function emptyChecks(): Record<string, boolean> {
  const checks: Record<string, boolean> = {};
  for (const name of Object.keys(CHECK_TEST_PREFIXES)) checks[name] = false;
  checks[SCOPE_CHECK] = false;
  return checks;
}

function parseChecks(report: string): Record<string, boolean> {
  const checks = emptyChecks();
  for (const line of report.split('\n')) {
    const match = /^(ok|not ok) \d+ - (.+)$/.exec(line);
    if (!match) continue;
    const passed = match[1] === 'ok';
    const title = (match[2] ?? '').trim();
    for (const [name, prefix] of Object.entries(CHECK_TEST_PREFIXES)) {
      if (title.startsWith(prefix)) checks[name] = passed;
    }
  }
  return checks;
}

function testEnvironment(tempRoot: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '',
    HOME: join(tempRoot, 'home'),
    TMPDIR: join(tempRoot, 'tmp'),
    NO_COLOR: '1',
    WIVYN_ISOLATED_TEST: '1',
  };
}

type TestRunOutcome = 'completed' | 'timed_out' | 'spawn_failed';

function runHiddenTests(
  cwd: string,
  reportPath: string,
  tsxCli: string,
  env: NodeJS.ProcessEnv,
): Promise<TestRunOutcome> {
  return new Promise(resolvePromise => {
    const child = spawn(
      process.execPath,
      [
        tsxCli,
        '--conditions=development',
        '--test',
        '--test-reporter=tap',
        `--test-reporter-destination=${reportPath}`,
        HIDDEN_TEST,
      ],
      { cwd, env, stdio: 'ignore' },
    );
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (outcome: TestRunOutcome): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolvePromise(outcome);
    };
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish('timed_out');
    }, HIDDEN_TEST_TIMEOUT_MS);
    child.on('error', () => finish('spawn_failed'));
    child.on('close', () => finish('completed'));
  });
}

async function gradeProject(
  project: string,
  repoRoot: string,
  hiddenTest: string,
  scopeBaseline: Readonly<Record<string, string>>,
): Promise<Grade> {
  let tempRoot: string | undefined;
  try {
    tempRoot = await mkdtemp(join(tmpdir(), 'wivyn-rewind-grade-'));
    await mkdir(join(tempRoot, 'home'), { recursive: true });
    await mkdir(join(tempRoot, 'tmp'), { recursive: true });
    const snapshot = join(tempRoot, 'snapshot');
    const reportPath = join(tempRoot, 'report.tap');
    await populateSnapshot(repoRoot, snapshot);
    const candidateTarget = join(snapshot, REWIND_DIRECTORY);
    await rm(candidateTarget, { recursive: true, force: true });
    await copyTree(join(project, REWIND_DIRECTORY), candidateTarget, { missing: 'ignore' });
    await writeFile(join(candidateTarget, 'rewind.test.ts'), hiddenTest);
    const tsxRoot = await realpath(join(repoRoot, 'node_modules/tsx'));
    const outcome = await runHiddenTests(
      snapshot,
      reportPath,
      join(tsxRoot, 'dist/cli.mjs'),
      testEnvironment(tempRoot),
    );
    if (outcome === 'spawn_failed') {
      return { checks: emptyChecks(), blocked: 'hidden_test_runner_unavailable' };
    }
    if (outcome === 'timed_out') {
      return { checks: emptyChecks(), blocked: 'hidden_test_timed_out' };
    }
    let report = '';
    try {
      report = await readFile(reportPath, 'utf8');
    } catch {
      return { checks: emptyChecks(), blocked: 'hidden_test_report_missing' };
    }
    if (!report.trim()) return { checks: emptyChecks(), blocked: 'hidden_test_report_missing' };
    const checks = parseChecks(report);
    checks[SCOPE_CHECK] = sameHashes(scopeBaseline, await hashProjectScope(project));
    return { checks };
  } catch {
    return { checks: emptyChecks(), blocked: 'hidden_test_harness_failed' };
  } finally {
    if (tempRoot !== undefined) await rm(tempRoot, { recursive: true, force: true });
  }
}

async function prepare(project: string): Promise<{ prompt: string; grade: () => Promise<Grade> }> {
  const repoRoot = repositoryRoot();
  await populateSnapshot(repoRoot, project);
  await overlayParentRewind(project, repoRoot);
  const scopeBaseline = await hashProjectScope(project);
  const hiddenTest = await readFile(join(repoRoot, HIDDEN_TEST), 'utf8');
  return {
    prompt: PROMPT,
    grade: () => gradeProject(project, repoRoot, hiddenTest, scopeBaseline),
  };
}

export const rewind: Delegation = { id: 'rewind-failed-recovery', prepare };
