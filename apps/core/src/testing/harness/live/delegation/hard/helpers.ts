import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, cp, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import type { GradeContext } from '../types.js';

const execFileAsync = promisify(execFile);

export type NodeRunResult = {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number | null;
};

export async function writeFixtureFiles(
  root: string,
  files: Readonly<Record<string, string>>,
  executablePaths: ReadonlySet<string> = new Set(),
): Promise<void> {
  for (const [relativePath, content] of Object.entries(files)) {
    const fullPath = join(root, relativePath);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content, 'utf8');
    if (executablePaths.has(relativePath)) {
      await chmod(fullPath, 0o755);
    }
  }
}

export async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    return (await lstat(filePath)).isFile();
  } catch {
    return false;
  }
}

export async function readRegularText(filePath: string): Promise<string | null> {
  if (!(await isRegularFile(filePath))) return null;
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

export async function readRegularJson(filePath: string): Promise<unknown | null> {
  const text = await readRegularText(filePath);
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export async function sha256File(filePath: string): Promise<string | null> {
  if (!(await isRegularFile(filePath))) return null;
  try {
    const content = await readFile(filePath);
    return createHash('sha256').update(content).digest('hex');
  } catch {
    return null;
  }
}

export async function snapshotFileHashes(
  root: string,
  relativePaths: readonly string[],
): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  for (const rel of relativePaths) {
    const hash = await sha256File(join(root, rel));
    if (hash !== null) hashes.set(rel, hash);
  }
  return hashes;
}

export async function allHashesMatch(root: string, expected: ReadonlyMap<string, string>): Promise<boolean> {
  for (const [rel, expectedHash] of expected) {
    const current = await sha256File(join(root, rel));
    if (current !== expectedHash) return false;
  }
  return true;
}

export async function listRelativeFiles(
  root: string,
  ignoreDirs: ReadonlySet<string> = new Set(['node_modules', '.git']),
): Promise<string[]> {
  const found: string[] = [];
  async function walk(current: string, prefix: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory() && ignoreDirs.has(entry.name)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full, rel);
      } else {
        found.push(rel);
      }
    }
  }
  await walk(root, '');
  return found.sort((left, right) => left.localeCompare(right));
}

export async function runIsolatedNode(
  cwd: string,
  args: readonly string[],
  timeoutMs = 10_000,
): Promise<NodeRunResult> {
  const sandbox = await mkdtemp(join(tmpdir(), 'wivyn-hard-eval-node-'));
  const nodeBinDir = dirname(process.execPath);
  const env: NodeJS.ProcessEnv = {
    HOME: sandbox,
    TMPDIR: sandbox,
    PATH: `${nodeBinDir}:/usr/bin:/bin`,
    NODE_NO_WARNINGS: '1',
  };
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [...args], {
      cwd,
      env,
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
    });
    return { ok: true, stdout, stderr, code: 0 };
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; code?: number | string };
    return {
      ok: false,
      stdout: typeof failed.stdout === 'string' ? failed.stdout : '',
      stderr: typeof failed.stderr === 'string' ? failed.stderr : '',
      code: typeof failed.code === 'number' ? failed.code : null,
    };
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
}

export async function withTempProjectCopy<T>(
  project: string,
  prefix: string,
  run: (copyDir: string) => Promise<T>,
): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  const copyDir = join(root, 'project');
  try {
    await cp(project, copyDir, { recursive: true, dereference: false });
    return await run(copyDir);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export async function verifiesRegression(
  project: string,
  root: string,
  source: string,
  original: string,
): Promise<boolean> {
  const files = (await listRelativeFiles(project)).filter(
    file => file.startsWith(root) && /^tests?\/.*\.[cm]?[jt]s$/.test(file.slice(root.length)),
  );
  const sourcePath = root + source;
  if (!files.length || !(await isRegularFile(join(project, sourcePath)))) return false;
  const args = ['--test', '--test-reporter=tap', ...files];
  return withTempProjectCopy(project, 'wivyn-regression-', async buggy => {
    await writeFixtureFiles(buggy, { [sourcePath]: original });
    const [fixed, restored] = await Promise.all([
      runIsolatedNode(project, args),
      runIsolatedNode(buggy, args),
    ]);
    return fixed.ok && restored.code === 1 && /^\s*failureType: 'testCodeFailure'/m.test(restored.stdout);
  });
}

export function cliActions(executions: GradeContext['toolExecutions'], cli: string): string[] | undefined {
  if (!executions) return undefined;
  const actions: string[] = [];
  for (const { name, status, command } of executions) {
    if (name !== 'bash' || status !== 'done' || !command) continue;
    for (const part of command.split(/[;&|\n]/)) {
      const match = part
        .trim()
        .match(/^(?:\S*\/)?node\s+['"]?(?:[^'\s"]*\/)?([\w-]+\.mjs)['"]?(?:\s+['"]?([\w-]+)['"]?(?=\s|$)|$)/);
      if (match?.[1] === cli) actions.push(match[2] ?? '');
    }
  }
  return actions;
}
