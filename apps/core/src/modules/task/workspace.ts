import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, realpath, rm, unlink } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { LayerFSClient, resolveLayerFSBinaries, type LayerFSBinaries } from './layerfs.js';

const execFileAsync = promisify(execFile);

const STORE_NAME = 'w';
const PROJECT_REF = `${STORE_NAME}/p`;
const SANDBOX_NAME = 'sb';

export type WorkspaceFileEdit =
  | { relPath: string; action: 'write'; content: Buffer; mode: number }
  | { relPath: string; action: 'delete' };

export type WorkspaceApplyResult = {
  changedFiles: string[];
  conflictFiles: string[];
  conflictDetails: string[];
};

export type WorkspaceLease = {
  readonly branch: string;
  readonly workspaceHandle: string;
  readonly mountPath: string;
  readonly projectCwd: string;
  finalize(applyCleanEdits: (edits: readonly WorkspaceFileEdit[]) => Promise<void>): Promise<WorkspaceApplyResult>;
  release(): Promise<void>;
};

type TurnSession = {
  readonly turnKey: string;
  readonly projectCwd: string;
  readonly rootDir: string;
  readonly homeDir: string;
  readonly stageDir: string;
  client: LayerFSClient | null;
  readonly initPromise: Promise<LayerFSClient>;
  readonly claimedPaths: Map<string, string>;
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

export class TurnWorkspaceManager {
  private readonly getDataDirectory: () => string;
  private cachedBaseRoot: string | null = null;
  private readonly sessions = new Map<string, TurnSession>();
  private readonly activeMountRoots = new Set<string>();
  private binariesPromise: Promise<LayerFSBinaries> | null = null;

  constructor(getDataDirectory: () => string) {
    this.getDataDirectory = getDataDirectory;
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

  /** Returns whether `cwd` lies inside an active LayerFS subagent mount managed by this core instance. */
  isManagedMountPath(cwd: string | null | undefined): boolean {
    if (!cwd) return false;
    for (const root of this.activeMountRoots) {
      if (cwd === root || cwd.startsWith(root + sep)) return true;
    }
    return false;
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

  private async getOrCreateSession(turnKey: string, projectCwd: string): Promise<{ session: TurnSession; client: LayerFSClient }> {
    const existing = this.sessions.get(turnKey);
    if (existing && !existing.closed) {
      const client = await existing.initPromise;
      return { session: existing, client };
    }

    // Register session synchronously before any `await` so concurrent subagents in the same turn share one snapshot.
    const id = randomBytes(4).toString('hex');
    const rootDir = join(this.baseRoot, id);
    const homeDir = join(rootDir, 'h');
    const stageDir = join(rootDir, 's');

    const initPromise = (async (): Promise<LayerFSClient> => {
      const binaries = await this.getBinaries();
      const client = new LayerFSClient(homeDir, binaries);
      await mkdir(this.baseRoot, { recursive: true, mode: 0o700 });
      await mkdir(rootDir, { recursive: true, mode: 0o700 });
      await mkdir(homeDir, { recursive: true, mode: 0o700 });
      await stageForImport(projectCwd, stageDir);
      await client.initHome();
      await client.createStore(STORE_NAME);
      await client.initProject(PROJECT_REF, stageDir);
      await client.createSandbox(PROJECT_REF, SANDBOX_NAME);
      // Staging copy is no longer needed once imported into the SQLite Store.
      await rm(stageDir, { recursive: true, force: true }).catch(() => {});
      return client;
    })();

    const session: TurnSession = {
      turnKey,
      projectCwd,
      rootDir,
      homeDir,
      stageDir,
      client: null,
      initPromise,
      claimedPaths: new Map(),
      applyChain: Promise.resolve(),
      activeLeases: 0,
      closed: false,
    };
    this.sessions.set(turnKey, session);

    try {
      const client = await initPromise;
      session.client = client;
      return { session, client };
    } catch (error) {
      session.closed = true;
      this.sessions.delete(turnKey);
      await rm(rootDir, { recursive: true, force: true }).catch(() => {});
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
        await this.destroySession(session);
      }
      throw error;
    }

    const release = async (): Promise<void> => {
      if (released) return;
      released = true;
      this.activeMountRoots.delete(mountPath);
      this.activeMountRoots.delete(resolvedMount);
      await client.unmountWorkspace(workspaceHandle, true).catch(() => {});
      session.activeLeases -= 1;
      if (session.activeLeases <= 0) {
        await this.destroySession(session);
      }
    };

    const finalize = async (
      applyCleanEdits: (edits: readonly WorkspaceFileEdit[]) => Promise<void>,
    ): Promise<WorkspaceApplyResult> => {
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

        // Persist workspace snapshot on its branch for traceability before host write-back.
        if (rawEdits.size > 0) {
          await client.commitWorkspace(workspaceHandle, `subagent ${opts.branch}`).catch(() => {});
        }

        const cleanEdits: WorkspaceFileEdit[] = [];
        const conflictFiles: string[] = [];
        const conflictDetails: string[] = [];

        for (const edit of [...rawEdits.values()].sort((a, b) => a.relPath.localeCompare(b.relPath))) {
          const previousOwner = session.claimedPaths.get(edit.relPath);
          if (previousOwner && previousOwner !== opts.branch) {
            conflictFiles.push(edit.relPath);
            if (edit.action === 'delete') {
              conflictDetails.push(`- ${edit.relPath} (conflict with ${previousOwner}): subagent attempted to delete file.`);
            } else {
              const preview = edit.content.toString('utf8').slice(0, 2000);
              conflictDetails.push(
                `- ${edit.relPath} (conflict with ${previousOwner}):\n\`\`\`\n${preview}${edit.content.length > 2000 ? '\n...(truncated)' : ''}\n\`\`\``,
              );
            }
          } else {
            cleanEdits.push(edit);
          }
        }

        if (cleanEdits.length > 0) {
          await applyCleanEdits(cleanEdits);
          for (const edit of cleanEdits) {
            session.claimedPaths.set(edit.relPath, opts.branch);
          }
        }

        return {
          changedFiles: cleanEdits.map(e => e.relPath),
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
      finalize,
      release,
    };
  }

  private async destroySession(session: TurnSession): Promise<void> {
    if (session.closed) return;
    session.closed = true;
    this.sessions.delete(session.turnKey);
    await session.client?.removeSandbox(SANDBOX_NAME, true).catch(() => {});
    await rm(session.rootDir, { recursive: true, force: true }).catch(() => {});
  }

  async cleanupAll(): Promise<void> {
    const all = [...this.sessions.values()];
    this.activeMountRoots.clear();
    await Promise.all(all.map(session => this.destroySession(session)));
    if (this.cachedBaseRoot) {
      await rm(this.cachedBaseRoot, { recursive: true, force: true }).catch(() => {});
    }
  }
}
