import { stageMindSeed, installMindSeed, type MindSeedManifest, type MIND_DATABASES } from './mind-seed.js';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { defaultChannelPaths, pathsOverlap, resolveCanonicalPath } from './channels.js';
import { lockDataDirectory, lockHomeDirectory } from './lock.js';

const WHITELIST_FILES = new Set([
  'config.json',
  'mcp.json',
  'web.json',
  'projects.json',
]);

const WHITELIST_DIRECTORIES = new Set([
  'skills',
]);

const FORBIDDEN_NAMES = new Set([
  'wivyn.sqlite',
  'wivyn.sqlite-wal',
  'wivyn.sqlite-shm',
  'index.sqlite',
  'index.sqlite-wal',
  'index.sqlite-shm',
  'running.json',
  'engine.lock',
  'home.lock',
]);

const MAX_STABILITY_ATTEMPTS = 3;

export type SeedResult = {
  sourceHome: string;
  sourceDataDirectory: string;
  mindManifest: MindSeedManifest;
  mindBackup: string;
  targetHome: string;
  targetDataDirectory: string;
  copiedFiles: string[];
  rewrittenMcpServers: string[];
  externalMcpServers: string[];
};

type CapturedFile = {
  relativePath: string;
  bytes: Buffer;
  executable: boolean;
};

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function rewriteStringPath(
  value: string,
  replacements: readonly { from: RegExp; to: string }[],
): { value: string; changed: boolean } {
  let current = value;
  let changed = false;
  for (const { from, to } of replacements) {
    const next = current.replace(from, to);
    if (next !== current) {
      current = next;
      changed = true;
    }
  }
  return { value: current, changed };
}

function inspectAndRewriteMcpConfig(
  rawBytes: Buffer,
  sourceForms: readonly string[],
  targetHome: string,
  canonicalUserHome: string,
): { bytes: Buffer; rewrittenServers: string[]; externalServers: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBytes.toString('utf8'));
  } catch {
    throw new Error('invalid_mcp_json');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('invalid_mcp_json');
  }
  const root = parsed as Record<string, unknown>;
  const servers = root.mcpServers;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
    return { bytes: rawBytes, rewrittenServers: [], externalServers: [] };
  }

  const patterns: { from: RegExp; to: string }[] = [];
  for (const src of new Set(sourceForms)) {
    patterns.push({ from: new RegExp(`${escapeRegExp(src)}(?=$|[/"'\\s:])`, 'g'), to: targetHome });
    if (src.startsWith(canonicalUserHome + sep)) {
      const sourceTilde = `~/${relative(canonicalUserHome, src)}`;
      const targetTilde = targetHome.startsWith(canonicalUserHome + sep) ? `~/${relative(canonicalUserHome, targetHome)}` : targetHome;
      patterns.push({ from: new RegExp(`${escapeRegExp(sourceTilde)}(?=$|[/"'\\s:])`, 'g'), to: targetTilde });
    }
  }

  const rewrittenServers = new Set<string>();
  const externalServers: string[] = [];
  const nextServers: Record<string, unknown> = {};

  for (const [name, entry] of Object.entries(servers as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      nextServers[name] = entry;
      continue;
    }
    externalServers.push(name);
    const server = { ...(entry as Record<string, unknown>) };
    for (const key of ['command', 'cwd'] as const) {
      if (typeof server[key] === 'string') {
        const res = rewriteStringPath(server[key], patterns);
        if (res.changed) {
          server[key] = res.value;
          rewrittenServers.add(name);
        }
      }
    }
    if (Array.isArray(server.args)) {
      server.args = server.args.map(arg => {
        if (typeof arg !== 'string') return arg;
        const res = rewriteStringPath(arg, patterns);
        if (res.changed) rewrittenServers.add(name);
        return res.value;
      });
    }
    if (server.env && typeof server.env === 'object' && !Array.isArray(server.env)) {
      const envObj: Record<string, unknown> = {};
      for (const [envKey, envVal] of Object.entries(server.env as Record<string, unknown>)) {
        if (typeof envVal === 'string') {
          const res = rewriteStringPath(envVal, patterns);
          if (res.changed) rewrittenServers.add(name);
          envObj[envKey] = res.value;
        } else {
          envObj[envKey] = envVal;
        }
      }
      server.env = envObj;
    }
    nextServers[name] = server;
  }

  if (!rewrittenServers.size) {
    return { bytes: rawBytes, rewrittenServers: [], externalServers };
  }
  const serialized = Buffer.from(JSON.stringify({ ...root, mcpServers: nextServers }, null, 2) + '\n', 'utf8');
  return { bytes: serialized, rewrittenServers: [...rewrittenServers], externalServers };
}

async function readStableFileSnapshot(fullPath: string, relativePath: string, underSkills: boolean): Promise<CapturedFile> {
  for (let attempt = 0; attempt < MAX_STABILITY_ATTEMPTS; attempt++) {
    const before = await lstat(fullPath);
    if (before.isSymbolicLink()) throw new Error(`symbolic_link_forbidden:${relativePath}`);
    if (!before.isFile()) throw new Error(`unsupported_entry:${relativePath}`);
    if (before.nlink > 1) throw new Error(`hard_link_forbidden:${relativePath}`);

    const bytes = await readFile(fullPath);
    const after = await lstat(fullPath);
    if (after.isSymbolicLink()) throw new Error(`symbolic_link_forbidden:${relativePath}`);
    if (
      before.ino === after.ino
      && before.size === after.size
      && before.size === bytes.byteLength
      && before.mtimeMs === after.mtimeMs
    ) {
      const verifyBytes = await readFile(fullPath);
      if (sha256(bytes) === sha256(verifyBytes)) {
        return {
          relativePath,
          bytes,
          executable: underSkills && (before.mode & 0o100) !== 0,
        };
      }
    }
  }
  throw new Error(`source_changed_concurrently:${relativePath}`);
}

async function collectTree(rootDir: string, currentRel: string, underSkills: boolean, out: CapturedFile[]): Promise<void> {
  const fullDir = join(rootDir, currentRel);
  const dirStat = await lstat(fullDir);
  if (dirStat.isSymbolicLink()) throw new Error(`symbolic_link_forbidden:${currentRel}`);
  if (!dirStat.isDirectory()) throw new Error(`unsupported_entry:${currentRel}`);

  const entries = (await readdir(fullDir)).sort();
  for (const name of entries) {
    if (name === '.DS_Store' || FORBIDDEN_NAMES.has(name) || name.endsWith('.lock')) continue;
    const relPath = join(currentRel, name);
    const fullPath = join(rootDir, relPath);
    const info = await lstat(fullPath);
    if (info.isSymbolicLink()) throw new Error(`symbolic_link_forbidden:${relPath}`);
    if (info.isDirectory()) {
      await collectTree(rootDir, relPath, underSkills, out);
    } else if (info.isFile()) {
      out.push(await readStableFileSnapshot(fullPath, relPath, underSkills));
    } else {
      throw new Error(`unsupported_entry:${relPath}`);
    }
  }
}

async function captureWhitelistedSource(sourceHome: string): Promise<CapturedFile[]> {
  const sourceStat = await lstat(sourceHome).catch(error => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  });
  if (!sourceStat) return [];
  if (sourceStat.isSymbolicLink()) throw new Error('symbolic_link_forbidden:.');
  if (!sourceStat.isDirectory()) throw new Error('invalid_source_home');

  const files: CapturedFile[] = [];
  const topEntries = (await readdir(sourceHome)).sort();
  for (const name of topEntries) {
    if (WHITELIST_FILES.has(name)) {
      const fullPath = join(sourceHome, name);
      const info = await lstat(fullPath);
      if (info.isSymbolicLink()) throw new Error(`symbolic_link_forbidden:${name}`);
      if (info.isFile()) {
        files.push(await readStableFileSnapshot(fullPath, name, false));
      }
    } else if (WHITELIST_DIRECTORIES.has(name)) {
      await collectTree(sourceHome, name, name === 'skills', files);
    }
  }
  return files;
}

/**
 * One-way snapshot from `sourceHome` (`~/.wivyn`) into `targetHome` (`~/.wivyn-nightly`), holding Nightly's exclusive
 * `engine.lock` and `home.lock` across staging and swap, with rollback on failure and zero bytes written to `sourceHome`.
 */
export async function seedChannelHome(options: {
  sourceHome?: string;
  sourceDataDirectory?: string;
  blank?: boolean;
  /** Test hook after a database snapshot; the source writer remains live. */
  afterMindExport?: (name: typeof MIND_DATABASES[number]) => Promise<void> | void;
  targetHome?: string;
  targetDataDirectory?: string;
  userHome?: string;
  /** Test hook invoked right before final swap of the given top-level entry. */
  beforeSwap?: (entryName: string) => Promise<void> | void;
} = {}): Promise<SeedResult> {
  const rawUserHome = options.userHome ?? homedir();
  const canonicalUserHome = await resolveCanonicalPath(rawUserHome);
  const stableDefaults = defaultChannelPaths('stable', { userHome: canonicalUserHome });
  const nightlyDefaults = defaultChannelPaths('nightly', { userHome: canonicalUserHome });
  const rawSourceHome = resolve(options.sourceHome ?? stableDefaults.home);

  const [sourceHome, sourceDataDirectory, targetHome, targetDataDirectory, canonicalStableHome, canonicalStableData] = await Promise.all([
    resolveCanonicalPath(rawSourceHome),
    resolveCanonicalPath(options.sourceDataDirectory ?? stableDefaults.dataDirectory),
    resolveCanonicalPath(options.targetHome ?? nightlyDefaults.home),
    resolveCanonicalPath(options.targetDataDirectory ?? nightlyDefaults.dataDirectory),
    resolveCanonicalPath(stableDefaults.home),
    resolveCanonicalPath(stableDefaults.dataDirectory),
  ]);

  if (
    pathsOverlap(sourceDataDirectory, targetHome)
    || pathsOverlap(sourceDataDirectory, targetDataDirectory)
    || pathsOverlap(sourceDataDirectory, sourceHome)
    || pathsOverlap(sourceHome, targetHome)
    || pathsOverlap(sourceHome, targetDataDirectory)
    || pathsOverlap(targetHome, targetDataDirectory)
    || pathsOverlap(targetHome, canonicalStableHome)
    || pathsOverlap(targetHome, canonicalStableData)
    || pathsOverlap(targetDataDirectory, canonicalStableHome)
    || pathsOverlap(targetDataDirectory, canonicalStableData)
  ) {
    throw new Error('channel_path_conflict');
  }

  await mkdir(targetDataDirectory, { recursive: true, mode: 0o700 });
  await mkdir(targetHome, { recursive: true, mode: 0o700 });
  await chmod(targetHome, 0o700);

  const releaseData = await lockDataDirectory(targetDataDirectory);
  let releaseHome: (() => Promise<void>) | undefined;
  try {
    releaseHome = await lockHomeDirectory(targetHome);
  } catch (error) {
    await releaseData();
    throw error;
  }

  const runId = randomUUID();
  const stagingRoot = join(targetHome, `.seed-staging-${runId}`);
  const backupRoot = join(targetHome, `.seed-backup-${runId}`);

  let mindStaging: string | undefined;
  try {
    const captured = await captureWhitelistedSource(sourceHome);
    const mind = await stageMindSeed(sourceDataDirectory, targetDataDirectory, options.blank, options.afterMindExport);
    mindStaging = mind.staging;
    let mindBackup: string;
    let rewrittenMcpServers: string[] = [];
    let externalMcpServers: string[] = [];

    await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
    // Always ensure `skills` exists with mode 0700 in the target home, matching fresh home initialization.
    await mkdir(join(stagingRoot, 'skills'), { recursive: true, mode: 0o700 });

    const copiedFiles: string[] = [];
    for (const file of captured) {
      let bytes = file.bytes;
      if (file.relativePath === 'mcp.json') {
        const mcpResult = inspectAndRewriteMcpConfig(bytes, [sourceHome, rawSourceHome], targetHome, canonicalUserHome);
        bytes = mcpResult.bytes;
        rewrittenMcpServers = mcpResult.rewrittenServers;
        externalMcpServers = mcpResult.externalServers;
      }
      const dest = join(stagingRoot, file.relativePath);
      await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
      const mode = file.executable ? 0o700 : 0o600;
      await writeFile(dest, bytes, { mode });
      await chmod(dest, mode);
      copiedFiles.push(file.relativePath);
    }

    const managedTopLevel = [...WHITELIST_FILES, ...WHITELIST_DIRECTORIES].sort();
    const stagedEntries = new Set(await readdir(stagingRoot));
    await mkdir(backupRoot, { recursive: true, mode: 0o700 });

    const movedToBackup: string[] = [];
    const installedFromStaging: string[] = [];
    try {
      for (const name of managedTopLevel) {
        const currentPath = join(targetHome, name);
        const exists = await lstat(currentPath).then(() => true, () => false);
        if (exists) {
          await rename(currentPath, join(backupRoot, name));
          movedToBackup.push(name);
        }
      }
      for (const name of managedTopLevel) {
        if (!stagedEntries.has(name)) continue;
        await options.beforeSwap?.(name);
        await rename(join(stagingRoot, name), join(targetHome, name));
        installedFromStaging.push(name);
      }
      mindBackup = await installMindSeed(mind.staging, targetDataDirectory);
    } catch (swapError) {
      for (const name of installedFromStaging.reverse()) {
        await rm(join(targetHome, name), { recursive: true, force: true }).catch(() => {});
      }
      for (const name of movedToBackup.reverse()) {
        await rename(join(backupRoot, name), join(targetHome, name)).catch(() => {});
      }
      throw swapError;
    }

    await rm(backupRoot, { recursive: true, force: true }).catch(() => {});
    await rm(stagingRoot, { recursive: true, force: true }).catch(() => {});

    return {
      sourceHome,
      sourceDataDirectory,
      mindManifest: mind.manifest,
      mindBackup,
      targetHome,
      targetDataDirectory,
      copiedFiles,
      rewrittenMcpServers,
      externalMcpServers,
    };
  } finally {
    if (mindStaging) await rm(mindStaging, { recursive: true, force: true });
    await rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
    await rm(backupRoot, { recursive: true, force: true }).catch(() => {});
    await releaseHome();
    await releaseData();
  }
}
