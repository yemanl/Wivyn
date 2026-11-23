import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { systemNow } from '../../runtime/clock.js';
import { LayerFSClient, resolveLayerFSBinaries, type LayerFSBinaries } from './layerfs.js';
import { isTextBuffer, threeWayMerge } from './merge.js';

const execFileAsync = promisify(execFile);

const STORE_NAME = 'w';
const PROJECT_REF = `${STORE_NAME}/p`;
const SANDBOX_NAME = 's';
const MAX_INCREMENTAL_SYNC_FILES = 80;

export type WorkspaceFileEdit =
  | { relPath: string; action: 'write'; content: Buffer; mode: number }
  | { relPath: string; action: 'delete' };

export type WorkspaceApplyResult = {
  changedFiles: string[];
  mergedFiles: string[];
  conflictFiles: string[];
  conflictDetails: string[];
  stagedBranch?: string;
  stagedPreview?: string;
};

export type StagedBranchRecord = {
  readonly branch: string;
  readonly description: string;
  readonly projectCwd: string;
  readonly edits: readonly WorkspaceFileEdit[];
  readonly createdAt: number;
};

export type WorkspaceLease = {
  readonly branch: string;
  readonly workspaceHandle: string;
  readonly mountPath: string;
  readonly projectCwd: string;
  readonly warmStart: boolean;
  readonly syncedFiles: number;
  finalize(
    applyCleanEdits: (edits: readonly WorkspaceFileEdit[]) => Promise<void>,
    options?: { dryRun?: boolean; label?: string },
  ): Promise<WorkspaceApplyResult>;
  release(): Promise<void>;
};

type ManifestEntry = [size: number, mtimeMs: number, mode: number];
type ProjectManifest = Record<string, ManifestEntry>;

type ClaimedPathEntry = {
  owner: string;
  baseContent: Buffer | null;
  currentContent: Buffer | null;
  mode: number;
};

type TurnSession = {
  readonly turnKey: string;
  readonly projectCwd: string;
  storeRoot: string;
  homeDir: string;
  client: LayerFSClient | null;
  warmStart: boolean;
  syncedFiles: number;
  readonly initPromise: Promise<LayerFSClient>;
  readonly claimedPaths: Map<string, ClaimedPathEntry>;
  applyChain: Promise<void>;
  activeLeases: number;
  closed: boolean;
};

/**
 * Rewrites an absolute path inside `projectCwd` to its corresponding path inside `mountPath`
 * so subagents given host paths by a parent prompt stay strictly inside their LayerFS workspace.
 */
export function remapHostPathToWorkspace(rawPath: string, projectCwd: string, mountPath: string): string {
  if (!rawPath || !rawPath.startsWith('/')) return rawPath;
  const normRaw = rawPath.replace(/^\/private(?=\/(?:tmp|var|etc)\/)/, '');
  const normProj = projectCwd.replace(/^\/private(?=\/(?:tmp|var|etc)\/)/, '').replace(/\/+$/, '');
  if (normRaw === normProj) return mountPath;
  if (normRaw.startsWith(normProj + '/')) {
    return join(mountPath, normRaw.slice(normProj.length + 1));
  }
  return rawPath;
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
async function stageForImport(sourceDir: string, stageDir: string): Promise<void> {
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

async function collectFilesRecursively(dir: string, rootDir: string, out: string[]): Promise<void> {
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
async function scanProjectManifest(projectCwd: string): Promise<ProjectManifest> {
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
        manifest[rel] = [info.size, Math.trunc(info.mtimeMs), info.mode & 0o777];
      }
    }
  }

  await walk(projectCwd);
  return manifest;
}

function buildStagedPreview(edits: readonly WorkspaceFileEdit[]): string {
  if (edits.length === 0) return '(no file changes)';
  const lines: string[] = [];
  let budget = 3200;
  for (const edit of edits) {
    if (edit.action === 'delete') {
      lines.push(`- [delete] ${edit.relPath}`);
      continue;
    }
    const header = `- [write] ${edit.relPath} (${edit.content.length} bytes)`;
    lines.push(header);
    if (budget > 0 && isTextBuffer(edit.content)) {
      const snippet = edit.content.toString('utf8').slice(0, Math.min(800, budget));
      lines.push('```\n' + snippet + (edit.content.length > snippet.length ? '\n...(truncated)' : '') + '\n```');
      budget -= snippet.length;
    }
  }
  return lines.join('\n');
}

export class TurnWorkspaceManager {
  private readonly getDataDirectory: () => string;
  private readonly now: () => number;
  private cachedBaseRoot: string | null = null;
  private readonly sessions = new Map<string, TurnSession>();
  private readonly projectInitChains = new Map<string, Promise<void>>();
  private readonly activeMountRoots = new Set<string>();
  private readonly stagedBranches = new Map<string, StagedBranchRecord>();
  private binariesPromise: Promise<LayerFSBinaries> | null = null;

  constructor(getDataDirectory: () => string, now: () => number = systemNow) {
    this.getDataDirectory = getDataDirectory;
    this.now = now;
  }

  private get baseRoot(): string {
    if (!this.cachedBaseRoot) {
      // Keep LAYERFS_HOME short under `/tmp/wivyn-lfs/<tag>/` so macOS loopback NFS mount paths
      // stay well below the kernel MNAMELEN limit (~90-100 bytes).
      const tag = createHash('sha256').update(this.getDataDirectory()).digest('hex').slice(0, 8);
      this.cachedBaseRoot = join('/tmp', 'wivyn-lfs', tag);
    }
    return this.cachedBaseRoot;
  }

  private projectStorePaths(normProjectCwd: string): { storeRoot: string; homeDir: string; stageDir: string; manifestPath: string } {
    const hash = createHash('sha256').update(normProjectCwd).digest('hex').slice(0, 6);
    const storeRoot = join(this.baseRoot, `s-${hash}`);
    return {
      storeRoot,
      homeDir: join(storeRoot, 'h'),
      stageDir: join(storeRoot, 'stg'),
      manifestPath: join(storeRoot, 'manifest.json'),
    };
  }

  /** Returns whether `cwd` lies inside an active LayerFS subagent mount managed by this core instance. */
  isManagedMountPath(cwd: string | null | undefined): boolean {
    if (!cwd) return false;
    for (const root of this.activeMountRoots) {
      if (cwd === root || cwd.startsWith(root + sep)) return true;
    }
    return false;
  }

  /** Lists currently staged (`dry_run`) speculative branches awaiting `apply` or `discard`. */
  listStagedBranches(): StagedBranchRecord[] {
    return [...this.stagedBranches.values()];
  }

  /** Applies a previously staged `dry_run` branch onto the host project and removes it from staging. */
  async applyStagedBranch(
    branch: string,
    applyCleanEdits: (projectCwd: string, edits: readonly WorkspaceFileEdit[]) => Promise<void>,
  ): Promise<{ projectCwd: string; description: string; changedFiles: string[] }> {
    const record = this.stagedBranches.get(branch);
    if (!record) {
      throw new Error(`No staged LayerFS branch "${branch}" was found (it may have already been applied, discarded, or expired).`);
    }
    if (record.edits.length > 0) {
      await applyCleanEdits(record.projectCwd, record.edits);
    }
    this.stagedBranches.delete(branch);
    return {
      projectCwd: record.projectCwd,
      description: record.description,
      changedFiles: record.edits.map(e => e.relPath),
    };
  }

  /** Discards a staged `dry_run` branch without touching the host project. */
  discardStagedBranch(branch: string): { description: string; discardedFiles: number } {
    const record = this.stagedBranches.get(branch);
    if (!record) {
      throw new Error(`No staged LayerFS branch "${branch}" was found.`);
    }
    this.stagedBranches.delete(branch);
    return { description: record.description, discardedFiles: record.edits.length };
  }

  private getBinaries(): Promise<LayerFSBinaries> {
    if (!this.binariesPromise) {
      this.binariesPromise = resolveLayerFSBinaries().catch(err => {
        this.binariesPromise = null;
        throw err;
      });
    }
    return this.binariesPromise;
  }

  /**
   * Ensures a persistent project-level LayerFS Store exists and is up to date with `projectCwd`.
   * Warm starts with <= 80 changed files sync incrementally in milliseconds; otherwise rebuild cleanly.
   */
  private async ensureProjectStore(
    projectCwd: string,
  ): Promise<{ client: LayerFSClient; storeRoot: string; homeDir: string; warmStart: boolean; syncedFiles: number }> {
    const normProject = await realpath(projectCwd).catch(() => projectCwd);
    const { storeRoot, homeDir, stageDir, manifestPath } = this.projectStorePaths(normProject);

    const prevChain = this.projectInitChains.get(normProject) ?? Promise.resolve();
    let releaseLock!: () => void;
    const nextChain = new Promise<void>(resolve => { releaseLock = resolve; });
    this.projectInitChains.set(normProject, nextChain);
    await prevChain;

    try {
      const binaries = await this.getBinaries();
      const client = new LayerFSClient(homeDir, binaries);

      const currentManifest = await scanProjectManifest(normProject);
      let prevManifest: ProjectManifest | null = null;
      try {
        prevManifest = JSON.parse(await readFile(manifestPath, 'utf8')) as ProjectManifest;
      } catch {
        prevManifest = null;
      }

      const existingProject = prevManifest ? await client.getProject(PROJECT_REF) : null;
      if (prevManifest && existingProject) {
        const addedOrModified: Array<{ relPath: string; mode: number }> = [];
        const removed: string[] = [];

        for (const [rel, cur] of Object.entries(currentManifest)) {
          const old = prevManifest[rel];
          if (!old || old[0] !== cur[0] || old[1] !== cur[1] || old[2] !== cur[2]) {
            addedOrModified.push({ relPath: rel, mode: cur[2] });
          }
        }
        for (const rel of Object.keys(prevManifest)) {
          if (!(rel in currentManifest)) {
            removed.push(rel);
          }
        }

        const totalChanges = addedOrModified.length + removed.length;
        if (totalChanges === 0) {
          return { client, storeRoot, homeDir, warmStart: true, syncedFiles: 0 };
        }

        if (totalChanges <= MAX_INCREMENTAL_SYNC_FILES) {
          const syncBranch = `sync-${randomBytes(4).toString('hex')}`;
          try {
            await client.forkBranch(PROJECT_REF, syncBranch, 'main');
            for (const item of addedOrModified) {
              await client.writeFileFromHost(PROJECT_REF, syncBranch, item.relPath, join(normProject, item.relPath), item.mode);
            }
            for (const rel of removed) {
              await client.removeFile(PROJECT_REF, syncBranch, rel).catch(() => {});
            }
            await client.publishBranch(PROJECT_REF, syncBranch, true);
            await client.removeBranch(PROJECT_REF, syncBranch).catch(() => {});
            await writeFile(manifestPath, JSON.stringify(currentManifest), 'utf8');
            return { client, storeRoot, homeDir, warmStart: true, syncedFiles: totalChanges };
          } catch {
            // Fall through to clean cold rebuild if incremental sync fails for any reason.
            await client.removeBranch(PROJECT_REF, syncBranch).catch(() => {});
          }
        }
      }

      // Cold build (first use, >80 changed files, or self-healing rebuild).
      await client.removeSandbox(SANDBOX_NAME, true).catch(() => {});
      await rm(storeRoot, { recursive: true, force: true }).catch(() => {});
      await mkdir(this.baseRoot, { recursive: true, mode: 0o700 });
      await mkdir(storeRoot, { recursive: true, mode: 0o700 });
      await mkdir(homeDir, { recursive: true, mode: 0o700 });
      await stageForImport(normProject, stageDir);
      try {
        await client.initHome();
        await client.createStore(STORE_NAME);
        await client.initProject(PROJECT_REF, stageDir);
        await client.createSandbox(PROJECT_REF, SANDBOX_NAME);
      } finally {
        await rm(stageDir, { recursive: true, force: true }).catch(() => {});
      }
      await writeFile(manifestPath, JSON.stringify(currentManifest), 'utf8');
      return { client, storeRoot, homeDir, warmStart: false, syncedFiles: Object.keys(currentManifest).length };
    } finally {
      releaseLock();
      if (this.projectInitChains.get(normProject) === nextChain) {
        this.projectInitChains.delete(normProject);
      }
    }
  }

  private async getOrCreateSession(turnKey: string, projectCwd: string): Promise<{ session: TurnSession; client: LayerFSClient }> {
    const existing = this.sessions.get(turnKey);
    if (existing && !existing.closed) {
      const client = await existing.initPromise;
      return { session: existing, client };
    }

    // Register session synchronously before any `await` so concurrent subagents in the same turn share one session.
    let sessionRef!: TurnSession;
    const initPromise = (async (): Promise<LayerFSClient> => {
      const ready = await this.ensureProjectStore(projectCwd);
      sessionRef.storeRoot = ready.storeRoot;
      sessionRef.homeDir = ready.homeDir;
      sessionRef.warmStart = ready.warmStart;
      sessionRef.syncedFiles = ready.syncedFiles;
      return ready.client;
    })();

    const session: TurnSession = {
      turnKey,
      projectCwd,
      storeRoot: '',
      homeDir: '',
      client: null,
      warmStart: false,
      syncedFiles: 0,
      initPromise,
      claimedPaths: new Map(),
      applyChain: Promise.resolve(),
      activeLeases: 0,
      closed: false,
    };
    sessionRef = session;
    this.sessions.set(turnKey, session);

    try {
      const client = await initPromise;
      session.client = client;
      return { session, client };
    } catch (error) {
      session.closed = true;
      this.sessions.delete(turnKey);
      throw error;
    }
  }

  async acquire(opts: {
    turnKey: string;
    projectCwd: string;
    branch: string;
  }): Promise<WorkspaceLease> {
    const { session, client } = await this.getOrCreateSession(opts.turnKey, opts.projectCwd);
    session.activeLeases += 1;

    let workspaceHandle = '';
    let mountPath = '';
    let resolvedMount = '';
    let released = false;

    try {
      await client.forkBranch(PROJECT_REF, opts.branch, 'main');
      const mounted = await client.mountWorkspace(SANDBOX_NAME, opts.branch);
      workspaceHandle = mounted.workspace;
      mountPath = mounted.path;
      resolvedMount = await realpath(mountPath).catch(() => mountPath);
      this.activeMountRoots.add(mountPath);
      this.activeMountRoots.add(resolvedMount);
    } catch (error) {
      session.activeLeases -= 1;
      if (session.activeLeases <= 0) {
        this.closeSession(session);
      }
      throw error;
    }

    const release = async (): Promise<void> => {
      if (released) return;
      released = true;
      this.activeMountRoots.delete(mountPath);
      this.activeMountRoots.delete(resolvedMount);
      await client.unmountWorkspace(workspaceHandle, true).catch(() => {});
      await client.removeBranch(PROJECT_REF, opts.branch).catch(() => {});
      session.activeLeases -= 1;
      if (session.activeLeases <= 0) {
        this.closeSession(session);
      }
    };

    const finalize = async (
      applyCleanEdits: (edits: readonly WorkspaceFileEdit[]) => Promise<void>,
      options?: { dryRun?: boolean; label?: string },
    ): Promise<WorkspaceApplyResult> => {
      const branchLabel = options?.label?.trim() || opts.branch;

      const runApply = async (): Promise<WorkspaceApplyResult> => {
        const { changes } = await client.workspaceStatus(workspaceHandle);
        const rawEdits = new Map<string, WorkspaceFileEdit>();

        for (const item of changes) {
          const relPath = item.path.replace(/^\/+/, '');
          if (isIgnoredWorkspacePath(relPath)) continue;
          const absWs = join(mountPath, relPath);

          if (item.change === 'removed') {
            rawEdits.set(relPath, { relPath, action: 'delete' });
            continue;
          }

          const info = await lstat(absWs).catch(() => null);
          if (!info) continue;
          if (info.isDirectory()) {
            const nested: string[] = [];
            await collectFilesRecursively(absWs, mountPath, nested);
            for (const nestedRel of nested) {
              if (isIgnoredWorkspacePath(nestedRel)) continue;
              const nestedAbs = join(mountPath, nestedRel);
              const nestedStat = await lstat(nestedAbs).catch(() => null);
              if (!nestedStat?.isFile()) continue;
              const content = await readFile(nestedAbs);
              rawEdits.set(nestedRel, { relPath: nestedRel, action: 'write', content, mode: nestedStat.mode & 0o777 });
            }
          } else if (info.isFile()) {
            const content = await readFile(absWs);
            rawEdits.set(relPath, { relPath, action: 'write', content, mode: info.mode & 0o777 });
          }
        }

        const sortedEdits = [...rawEdits.values()].sort((a, b) => a.relPath.localeCompare(b.relPath));

        // Speculative `dry_run` mode: stage edits in memory without writing to host or claiming paths.
        if (options?.dryRun) {
          if (sortedEdits.length > 0) {
            await client.commitWorkspace(workspaceHandle, `dry_run ${branchLabel}`).catch(() => {});
          }
          this.stagedBranches.set(opts.branch, {
            branch: opts.branch,
            description: branchLabel,
            projectCwd: opts.projectCwd,
            edits: sortedEdits,
            createdAt: this.now(),
          });
          return {
            changedFiles: sortedEdits.map(e => e.relPath),
            mergedFiles: [],
            conflictFiles: [],
            conflictDetails: [],
            stagedBranch: opts.branch,
            stagedPreview: buildStagedPreview(sortedEdits),
          };
        }

        // Persist workspace snapshot on its branch for traceability before host write-back.
        if (sortedEdits.length > 0) {
          await client.commitWorkspace(workspaceHandle, `subagent ${branchLabel}`).catch(() => {});
        }

        const cleanEdits: WorkspaceFileEdit[] = [];
        const mergedFiles: string[] = [];
        const conflictFiles: string[] = [];
        const conflictDetails: string[] = [];
        const pendingClaims = new Map<string, ClaimedPathEntry>();

        for (const edit of sortedEdits) {
          const previous = session.claimedPaths.get(edit.relPath);
          if (previous && previous.owner !== branchLabel) {
            // Identical concurrent write -> cleanly deduplicate without conflict.
            if (edit.action === 'write' && previous.currentContent && edit.content.equals(previous.currentContent)) {
              continue;
            }
            if (edit.action === 'delete' && previous.currentContent === null) {
              continue;
            }

            // Attempt line-level 3-way merge when base, current, and incoming are all text buffers.
            if (
              edit.action === 'write'
              && previous.baseContent !== null
              && previous.currentContent !== null
              && isTextBuffer(previous.baseContent)
              && isTextBuffer(previous.currentContent)
              && isTextBuffer(edit.content)
            ) {
              const mergeRes = threeWayMerge(
                previous.baseContent.toString('utf8'),
                previous.currentContent.toString('utf8'),
                edit.content.toString('utf8'),
                previous.owner,
                branchLabel,
              );
              if (mergeRes.ok) {
                const mergedBuf = Buffer.from(mergeRes.merged, 'utf8');
                cleanEdits.push({ relPath: edit.relPath, action: 'write', content: mergedBuf, mode: edit.mode });
                mergedFiles.push(edit.relPath);
                pendingClaims.set(edit.relPath, {
                  owner: `${previous.owner}+${branchLabel}`,
                  baseContent: previous.baseContent,
                  currentContent: mergedBuf,
                  mode: edit.mode,
                });
                continue;
              }
              conflictFiles.push(edit.relPath);
              conflictDetails.push(
                `- ${edit.relPath} (3-way conflict between "${previous.owner}" and "${branchLabel}"):\n\`\`\`diff\n${mergeRes.conflictPreview}\n\`\`\``,
              );
              continue;
            }

            // Delete conflict, new-file collision, or binary conflict -> preserve host and surface clear details.
            conflictFiles.push(edit.relPath);
            if (edit.action === 'delete') {
              conflictDetails.push(`- ${edit.relPath} (conflict with "${previous.owner}"): "${branchLabel}" attempted to delete file.`);
            } else if (!isTextBuffer(edit.content)) {
              conflictDetails.push(`- ${edit.relPath} (binary conflict with "${previous.owner}"): "${branchLabel}" wrote ${edit.content.length} bytes.`);
            } else {
              const preview = edit.content.toString('utf8').slice(0, 2000);
              conflictDetails.push(
                `- ${edit.relPath} (conflict with "${previous.owner}"):\n\`\`\`\n${preview}${edit.content.length > 2000 ? '\n...(truncated)' : ''}\n\`\`\``,
              );
            }
          } else {
            // Capture host base snapshot before the first subagent modifies this path in the turn.
            const baseContent = await readFile(join(opts.projectCwd, edit.relPath)).catch(() => null);
            cleanEdits.push(edit);
            pendingClaims.set(edit.relPath, {
              owner: branchLabel,
              baseContent,
              currentContent: edit.action === 'write' ? edit.content : null,
              mode: edit.action === 'write' ? edit.mode : 0o644,
            });
          }
        }

        if (cleanEdits.length > 0) {
          await applyCleanEdits(cleanEdits);
          for (const [relPath, entry] of pendingClaims) {
            session.claimedPaths.set(relPath, entry);
          }
        }

        return {
          changedFiles: cleanEdits.map(e => e.relPath),
          mergedFiles,
          conflictFiles,
          conflictDetails,
        };
      };

      const prev = session.applyChain;
      let releaseChain!: () => void;
      session.applyChain = new Promise<void>(resolveChain => { releaseChain = resolveChain; });
      await prev;
      try {
        return await runApply();
      } finally {
        releaseChain();
      }
    };

    return {
      branch: opts.branch,
      workspaceHandle,
      mountPath,
      projectCwd: opts.projectCwd,
      warmStart: session.warmStart,
      syncedFiles: session.syncedFiles,
      finalize,
      release,
    };
  }

  private closeSession(session: TurnSession): void {
    if (session.closed) return;
    session.closed = true;
    this.sessions.delete(session.turnKey);
  }

  async cleanupAll(options?: { removePersistentStores?: boolean }): Promise<void> {
    const all = [...this.sessions.values()];
    this.activeMountRoots.clear();
    this.stagedBranches.clear();

    const seenHomes = new Set<string>();
    for (const session of all) {
      this.closeSession(session);
      if (session.client && !seenHomes.has(session.homeDir)) {
        seenHomes.add(session.homeDir);
        await session.client.removeSandbox(SANDBOX_NAME, true).catch(() => {});
      }
    }

    if (options?.removePersistentStores && this.cachedBaseRoot) {
      await rm(this.cachedBaseRoot, { recursive: true, force: true }).catch(() => {});
    }
  }
}
