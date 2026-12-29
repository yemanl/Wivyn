import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { applyProjectEdit } from '../../runtime/file-observe.js';
import { systemNow } from '../../runtime/clock.js';
import { createSerialQueue } from '../../runtime/serial-queue.js';
import { LayerFSClient, type LayerFSBinaries, resolveLayerFSBinaries } from './layerfs.js';
import { type BaselineSnapshot, captureDirectoryBaselines, reconcileEditsAgainstHost, snapshotFromBuffer } from './reconciliation.js';
export * from './reconciliation.js';
import {
  buildStagedPreview,
  collectFilesRecursively,
  diffProjectManifests,
  isIgnoredWorkspacePath,
  type ProjectManifest,
  scanProjectManifest,
  stageForImport,
  type WorkspaceFileEdit,
} from './stage-sync.js';

export { isIgnoredWorkspacePath, remapHostPathToWorkspace, type WorkspaceFileEdit } from './stage-sync.js';

// Keep LayerFS identifiers single-character so macOS loopback NFS mount paths stay well under MNAMELEN (~90-100 bytes).
const LAYERFS_STORE_NAME = 'w';
const LAYERFS_PROJECT_REF = `${LAYERFS_STORE_NAME}/p`;
const LAYERFS_SANDBOX_NAME = 's';
const MAX_INCREMENTAL_SYNC_FILES = 80;
export type WorkspaceApplyResult = {
  changedFiles: string[];
  mergedFiles: string[];
  conflictFiles: string[];
  conflictDetails: string[];
  stagedBranch?: string;
  stagedPreview?: string;
};

export type StagedBranchPayload = {
  readonly branch: string;
  readonly description: string;
  readonly projectCwd: string;
  readonly edits: readonly WorkspaceFileEdit[];
  readonly baselines: ReadonlyMap<string, BaselineSnapshot>;
};

export type WorkspaceLease = {
  readonly branch: string;
  readonly homeDir?: string | undefined;
  readonly workspaceHandle: string;
  readonly mountPath: string;
  readonly projectCwd: string;
  readonly warmStart: boolean;
  readonly syncedFiles: number;
  finalize(
    applyCleanEdits: (
      edits: readonly WorkspaceFileEdit[],
      options?: { alreadyLocked?: boolean },
    ) => Promise<void>,
    options?: {
      dryRun?: boolean;
      label?: string;
      stagedBranchId?: string;
      onStage?: (payload: StagedBranchPayload) => void;
    },
  ): Promise<WorkspaceApplyResult>;
  /** Discards unaccepted edits since the last clean checkpoint without destroying finalized history. */
  resetToCheckpoint?(): Promise<{ workspaceHandle: string; mountPath: string }>;
  release(): Promise<void>;
};

type PathLockRunner = <T>(
  projectCwd: string,
  relPaths: readonly string[],
  operation: () => Promise<T>,
) => Promise<T>;

type StoreGeneration = {
  readonly normProjectCwd: string;
  readonly storeRoot: string;
  readonly homeDir: string;
  readonly stageDir: string;
  readonly manifestPath: string;
  readonly client: LayerFSClient;
  activeLeases: number;
  retired: boolean;
};

type TurnSession = {
  readonly turnKey: string;
  readonly projectCwd: string;
  store: StoreGeneration | null;
  warmStart: boolean;
  syncedFiles: number;
  initPromise: Promise<{ store: StoreGeneration; warmStart: boolean; syncedFiles: number }>;
  readonly serializeApply: <T>(operation: () => Promise<T>) => Promise<T>;
  activeLeases: number;
  closed: boolean;
};

function isNotFoundLayerFSError(error: unknown, resource: 'workspace' | 'branch' = 'workspace'): boolean {
  const code = (error as { code?: string })?.code;
  return resource === 'workspace'
    ? code === 'WorkspaceNotFound' || code === 'WORKSPACE_NOT_FOUND'
    : code === 'BranchNotFound' || code === 'BRANCH_NOT_FOUND';
}

async function collectWorkspaceEdits(
  client: LayerFSClient,
  workspaceHandle: string,
  mountPath: string,
): Promise<WorkspaceFileEdit[]> {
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

    const info = await lstat(absWs);
    if (info.isDirectory()) {
      const nested: string[] = [];
      await collectFilesRecursively(absWs, mountPath, nested);
      for (const nestedRel of nested) {
        if (isIgnoredWorkspacePath(nestedRel)) continue;
        const nestedAbs = join(mountPath, nestedRel);
        const nestedStat = await lstat(nestedAbs);
        if (!nestedStat?.isFile()) continue;
        const content = await readFile(nestedAbs);
        rawEdits.set(nestedRel, {
          relPath: nestedRel,
          action: 'write',
          content,
          mode: nestedStat.mode & 0o777,
        });
      }
    } else if (info.isFile()) {
      const content = await readFile(absWs);
      rawEdits.set(relPath, { relPath, action: 'write', content, mode: info.mode & 0o777 });
    }
  }

  return [...rawEdits.values()].sort((a, b) => a.relPath.localeCompare(b.relPath));
}

function createLocalPathLocks(): PathLockRunner {
  const queues = new Map<string, Promise<void>>();
  return async <T>(
    projectCwd: string,
    relPaths: readonly string[],
    operation: () => Promise<T>,
  ): Promise<T> => {
    const ordered = [...new Set(relPaths.map(rel => resolve(projectCwd, rel)))].sort();
    if (ordered.length === 0) return operation();
    const releases: Array<() => void> = [];
    for (const key of ordered) {
      const prev = queues.get(key) ?? Promise.resolve();
      let release!: () => void;
      const gate = new Promise<void>(r => {
        release = r;
      });
      const current = prev.then(() => gate);
      queues.set(key, current);
      await prev;
      releases.push(() => {
        release();
        if (queues.get(key) === current) queues.delete(key);
      });
    }
    try {
      return await operation();
    } finally {
      for (const release of releases.reverse()) release();
    }
  };
}

export class TurnWorkspaceManager {
  private readonly getDataDirectory: () => string;
  private readonly now: () => number;
  private readonly withProjectPathLocks: PathLockRunner;
  private cachedBaseRoot: string | null = null;
  private readonly sessions = new Map<string, TurnSession>();
  private readonly projectInitQueues = new Map<string, ReturnType<typeof createSerialQueue>>();
  private readonly currentStores = new Map<string, StoreGeneration>();
  private readonly retiredStores = new Set<StoreGeneration>();
  private readonly activeMountRoots = new Set<string>();
  private generationCounter = 0;
  private binariesPromise: Promise<LayerFSBinaries> | null = null;

  constructor(
    getDataDirectory: () => string,
    now: () => number = systemNow,
    withProjectPathLocks?: PathLockRunner,
  ) {
    this.getDataDirectory = getDataDirectory;
    this.now = now;
    this.withProjectPathLocks = withProjectPathLocks ?? createLocalPathLocks();
  }

  private get baseRoot(): string {
    if (!this.cachedBaseRoot) {
      const tag = createHash('sha256').update(this.getDataDirectory()).digest('hex').slice(0, 8);
      this.cachedBaseRoot = join('/tmp', 'wivyn-lfs', tag);
    }
    return this.cachedBaseRoot;
  }

  private projectStorePaths(normProjectCwd: string, generation?: number) {
    const hash = createHash('sha256').update(normProjectCwd).digest('hex').slice(0, 6);
    // Keep path short for macOS MNAMELEN: `s-<6hex>` for initial generation, `g<6hex>-<n>` for subsequent generations.
    const dirName = generation && generation > 0 ? `g${hash}-${generation}` : `s-${hash}`;
    const storeRoot = join(this.baseRoot, dirName);
    return {
      storeRoot,
      homeDir: join(storeRoot, 'h'),
      stageDir: join(storeRoot, 'stg'),
      manifestPath: join(storeRoot, 'manifest.json'),
    };
  }

  isManagedMountPath(cwd: string | null | undefined): boolean {
    if (!cwd) return false;
    for (const root of this.activeMountRoots) {
      if (cwd === root || cwd.startsWith(root + sep)) return true;
    }
    return false;
  }

  /** Number of active leases currently pinned to a project's store generations (useful for tests & diagnostics). */
  liveLeaseCountForProject(projectCwd: string): number {
    let total = 0;
    for (const store of this.currentStores.values()) {
      if (store.normProjectCwd === projectCwd) total += store.activeLeases;
    }
    for (const store of this.retiredStores) {
      if (store.normProjectCwd === projectCwd) total += store.activeLeases;
    }
    return total;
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

  private async destroyRetiredStore(store: StoreGeneration): Promise<void> {
    if (!store.retired || store.activeLeases > 0) return;
    this.retiredStores.delete(store);
    await store.client.removeSandbox(LAYERFS_SANDBOX_NAME, true).catch(() => {});
    await rm(store.storeRoot, { recursive: true, force: true }).catch(() => {});
  }

  private async ensureProjectStore(projectCwd: string): Promise<{
    store: StoreGeneration;
    warmStart: boolean;
    syncedFiles: number;
  }> {
    const normProject = await realpath(projectCwd).catch(() => projectCwd);

    let serialize = this.projectInitQueues.get(normProject);
    if (!serialize) {
      serialize = createSerialQueue();
      this.projectInitQueues.set(normProject, serialize);
    }

    return serialize(async () => {
      const binaries = await this.getBinaries();
      const currentManifest = await scanProjectManifest(normProject);
      const existing = this.currentStores.get(normProject);
      const defaultPaths = this.projectStorePaths(normProject);

      const activeStore =
        existing ??
        ({
          normProjectCwd: normProject,
          ...defaultPaths,
          client: new LayerFSClient(defaultPaths.homeDir, binaries),
          activeLeases: 0,
          retired: false,
        } satisfies StoreGeneration);

      const prevManifest = await readFile(activeStore.manifestPath, 'utf8')
        .then(text => JSON.parse(text) as ProjectManifest)
        .catch(() => null);

      const existingProject = prevManifest ? await activeStore.client.getProject(LAYERFS_PROJECT_REF) : null;
      if (prevManifest && existingProject) {
        const { addedOrModified, removed } = diffProjectManifests(prevManifest, currentManifest);
        const totalChanges = addedOrModified.length + removed.length;
        if (totalChanges === 0) {
          this.currentStores.set(normProject, activeStore);
          return { store: activeStore, warmStart: true, syncedFiles: 0 };
        }
        if (totalChanges <= MAX_INCREMENTAL_SYNC_FILES) {
          const syncBranch = `sync-${randomBytes(4).toString('hex')}`;
          try {
            await activeStore.client.forkBranch(LAYERFS_PROJECT_REF, syncBranch, 'main');
            for (const item of addedOrModified) {
              await activeStore.client.writeFileFromHost(
                LAYERFS_PROJECT_REF,
                syncBranch,
                item.relPath,
                join(normProject, item.relPath),
                item.mode,
              );
            }
            for (const rel of removed) {
              await activeStore.client.removeFile(LAYERFS_PROJECT_REF, syncBranch, rel).catch(() => {});
            }
            await activeStore.client.publishBranch(LAYERFS_PROJECT_REF, syncBranch, true);
            await activeStore.client.removeBranch(LAYERFS_PROJECT_REF, syncBranch).catch(() => {});
            await writeFile(activeStore.manifestPath, JSON.stringify(currentManifest), 'utf8');
            this.currentStores.set(normProject, activeStore);
            return { store: activeStore, warmStart: true, syncedFiles: totalChanges };
          } catch {
            await activeStore.client.removeBranch(LAYERFS_PROJECT_REF, syncBranch).catch(() => {});
          }
        }
      }

      // H7: Cold rebuild. NEVER destroy a store that still has live leases!
      // Instead retire the busy store generation and allocate a fresh store generation.
      let targetPaths = {
        storeRoot: activeStore.storeRoot,
        homeDir: activeStore.homeDir,
        stageDir: activeStore.stageDir,
        manifestPath: activeStore.manifestPath,
      };
      let targetClient = activeStore.client;

      if (existing && existing.activeLeases > 0) {
        existing.retired = true;
        this.retiredStores.add(existing);
        this.generationCounter += 1;
        targetPaths = this.projectStorePaths(normProject, this.generationCounter);
        targetClient = new LayerFSClient(targetPaths.homeDir, binaries);
      } else {
        await targetClient.removeSandbox(LAYERFS_SANDBOX_NAME, true).catch(() => {});
        await rm(targetPaths.storeRoot, { recursive: true, force: true }).catch(() => {});
      }

      await mkdir(this.baseRoot, { recursive: true, mode: 0o700 });
      await mkdir(targetPaths.storeRoot, { recursive: true, mode: 0o700 });
      await mkdir(targetPaths.homeDir, { recursive: true, mode: 0o700 });
      await stageForImport(normProject, targetPaths.stageDir);
      try {
        await targetClient.initHome();
        await targetClient.createStore(LAYERFS_STORE_NAME);
        await targetClient.initProject(LAYERFS_PROJECT_REF, targetPaths.stageDir);
        await targetClient.createSandbox(LAYERFS_PROJECT_REF, LAYERFS_SANDBOX_NAME);
      } finally {
        await rm(targetPaths.stageDir, { recursive: true, force: true }).catch(() => {});
      }
      await writeFile(targetPaths.manifestPath, JSON.stringify(currentManifest), 'utf8');

      const nextStore: StoreGeneration = {
        normProjectCwd: normProject,
        ...targetPaths,
        client: targetClient,
        activeLeases: 0,
        retired: false,
      };
      this.currentStores.set(normProject, nextStore);
      return {
        store: nextStore,
        warmStart: false,
        syncedFiles: Object.keys(currentManifest).length,
      };
    });
  }

  private async getOrCreateSession(
    turnKey: string,
    projectCwd: string,
  ): Promise<{ session: TurnSession; store: StoreGeneration }> {
    const existing = this.sessions.get(turnKey);
    if (existing && !existing.closed) {
      const ready = await existing.initPromise;
      return { session: existing, store: ready.store };
    }

    const session: TurnSession = {
      turnKey,
      projectCwd,
      store: null,
      warmStart: false,
      syncedFiles: 0,
      initPromise: Promise.resolve(
        null as unknown as { store: StoreGeneration; warmStart: boolean; syncedFiles: number },
      ),
      serializeApply: createSerialQueue(),
      activeLeases: 0,
      closed: false,
    };

    session.initPromise = this.ensureProjectStore(projectCwd).then(ready => {
      session.store = ready.store;
      session.warmStart = ready.warmStart;
      session.syncedFiles = ready.syncedFiles;
      return ready;
    });
    this.sessions.set(turnKey, session);

    try {
      const ready = await session.initPromise;
      return { session, store: ready.store };
    } catch (error) {
      session.closed = true;
      this.sessions.delete(turnKey);
      throw error;
    }
  }

  async acquire(opts: { turnKey: string; projectCwd: string; branch: string }): Promise<WorkspaceLease> {
    const { session, store } = await this.getOrCreateSession(opts.turnKey, opts.projectCwd);
    const client = store.client;
    session.activeLeases += 1;
    store.activeLeases += 1;

    let currentHandle = '';
    let currentMountPath = '';
    let currentResolvedMount = '';
    let unmounted = false;
    let branchRemoved = false;
    let released = false;
    let checkpointBaselines = new Map<string, BaselineSnapshot>();

    try {
      await client.forkBranch(LAYERFS_PROJECT_REF, opts.branch, 'main');
      const mounted = await client.mountWorkspace(LAYERFS_SANDBOX_NAME, opts.branch);
      currentHandle = mounted.workspace;
      currentMountPath = mounted.path;
      currentResolvedMount = await realpath(currentMountPath).catch(() => currentMountPath);
      this.activeMountRoots.add(currentMountPath);
      this.activeMountRoots.add(currentResolvedMount);
      checkpointBaselines = await captureDirectoryBaselines(currentMountPath);
    } catch (error) {
      if (currentHandle) {
        await client.unmountWorkspace(currentHandle, true).catch(() => {});
      }
      await client.removeBranch(LAYERFS_PROJECT_REF, opts.branch).catch(() => {});
      if (currentMountPath) this.activeMountRoots.delete(currentMountPath);
      if (currentResolvedMount) this.activeMountRoots.delete(currentResolvedMount);
      store.activeLeases -= 1;
      session.activeLeases -= 1;
      if (store.retired && store.activeLeases <= 0) {
        void this.destroyRetiredStore(store);
      }
      if (session.activeLeases <= 0) this.closeSession(session);
      throw error;
    }

    const release = async (): Promise<void> => {
      if (released) return;
      if (!unmounted && currentHandle) {
        try {
          await client.unmountWorkspace(currentHandle, true);
          unmounted = true;
        } catch (error) {
          if (isNotFoundLayerFSError(error)) {
            unmounted = true;
          } else {
            throw error;
          }
        }
      }
      if (!branchRemoved) {
        try {
          await client.removeBranch(LAYERFS_PROJECT_REF, opts.branch);
          branchRemoved = true;
        } catch (error) {
          if (isNotFoundLayerFSError(error, 'branch')) {
            branchRemoved = true;
          } else {
            throw error;
          }
        }
      }
      released = true;
      this.activeMountRoots.delete(currentMountPath);
      this.activeMountRoots.delete(currentResolvedMount);
      store.activeLeases -= 1;
      session.activeLeases -= 1;
      if (store.retired && store.activeLeases <= 0) {
        await this.destroyRetiredStore(store);
      }
      if (session.activeLeases <= 0) this.closeSession(session);
    };

    const resetToCheckpoint = async (): Promise<{ workspaceHandle: string; mountPath: string }> => {
      if (released) {
        throw new Error(`Cannot reset released LayerFS lease "${opts.branch}".`);
      }
      // Unmount the dirty overlay with --discard and remount the clean committed branch tip.
      const prevMount = currentMountPath;
      const prevResolved = currentResolvedMount;
      try {
        await client.unmountWorkspace(currentHandle, true);
      } catch (error) {
        if (!isNotFoundLayerFSError(error)) throw error;
      }
      this.activeMountRoots.delete(prevMount);
      this.activeMountRoots.delete(prevResolved);

      const remounted = await client.mountWorkspace(LAYERFS_SANDBOX_NAME, opts.branch);
      currentHandle = remounted.workspace;
      currentMountPath = remounted.path;
      currentResolvedMount = await realpath(currentMountPath).catch(() => currentMountPath);
      this.activeMountRoots.add(currentMountPath);
      this.activeMountRoots.add(currentResolvedMount);
      unmounted = false;
      return { workspaceHandle: currentHandle, mountPath: currentMountPath };
    };

    const finalize = (
      applyCleanEdits: (
        edits: readonly WorkspaceFileEdit[],
        options?: { alreadyLocked?: boolean },
      ) => Promise<void>,
      options?: {
        dryRun?: boolean;
        label?: string;
        stagedBranchId?: string;
        onStage?: (payload: StagedBranchPayload) => void;
      },
    ): Promise<WorkspaceApplyResult> =>
      session.serializeApply(async () => {
        const branchLabel = options?.label?.trim() || opts.branch;
        const sortedEdits = await collectWorkspaceEdits(client, currentHandle, currentMountPath);

        if (options?.dryRun) {
          const stagedId = options.stagedBranchId ?? `${opts.branch}-${randomBytes(3).toString('hex')}`;
          const editBaselines = new Map<string, BaselineSnapshot>();
          for (const edit of sortedEdits) {
            editBaselines.set(edit.relPath, checkpointBaselines.get(edit.relPath) ?? { kind: 'absent' });
          }
          if (sortedEdits.length > 0) {
            await client.commitWorkspace(currentHandle, `dry_run ${branchLabel}`);
          }
          // Record the immutable staged branch BEFORE returning so repeated turns never overwrite prior branches.
          options.onStage?.({
            branch: stagedId,
            description: branchLabel,
            projectCwd: opts.projectCwd,
            edits: sortedEdits,
            baselines: editBaselines,
          });
          // Refresh baselines for staged files so a subsequent turn builds deltas cleanly without re-staging old edits.
          for (const edit of sortedEdits) {
            checkpointBaselines.set(
              edit.relPath,
              edit.action === 'write' ? snapshotFromBuffer(edit.content, edit.mode) : { kind: 'absent' },
            );
          }
          return {
            changedFiles: sortedEdits.map(e => e.relPath),
            mergedFiles: [],
            conflictFiles: [],
            conflictDetails: [],
            stagedBranch: stagedId,
            stagedPreview: buildStagedPreview(sortedEdits),
          };
        }

        if (sortedEdits.length === 0) {
          return {
            changedFiles: [],
            mergedFiles: [],
            conflictFiles: [],
            conflictDetails: [],
          };
        }

        // H6: Acquire the SAME canonical host path locks used for writes and rewind, read fresh host content,
        // perform 3-way reconciliation against actual fork/checkpoint baselines, and apply clean edits atomically.
        const reconciled = await this.withProjectPathLocks(
          opts.projectCwd,
          sortedEdits.map(e => e.relPath),
          async () => {
            const res = await reconcileEditsAgainstHost(
              sortedEdits,
              checkpointBaselines,
              opts.projectCwd,
              branchLabel,
            );
            // Sync any 3-way merged contents back into the worker's workspace mount so subsequent turns see merged state.
            for (const syncEdit of res.workspaceSyncEdits) {
              await applyProjectEdit(currentMountPath, syncEdit);
            }

            // Commit the workspace checkpoint so future turns only diff new edits and can safely roll back to this point.
            await client.commitWorkspace(currentHandle, `subagent ${branchLabel}`);

            if (res.cleanEdits.length > 0) {
              await applyCleanEdits(res.cleanEdits, { alreadyLocked: true });
            }
            return res;
          },
        );

        // Refresh fork/checkpoint baselines for every accepted/merged file.
        for (const [relPath, snap] of reconciled.nextBaselines) {
          checkpointBaselines.set(relPath, snap);
        }

        return {
          changedFiles: reconciled.cleanEdits.map(e => e.relPath),
          mergedFiles: reconciled.mergedFiles,
          conflictFiles: reconciled.conflictFiles,
          conflictDetails: reconciled.conflictDetails,
        };
      });

    return {
      branch: opts.branch,
      homeDir: store.homeDir,
      get workspaceHandle() {
        return currentHandle;
      },
      get mountPath() {
        return currentMountPath;
      },
      projectCwd: opts.projectCwd,
      warmStart: session.warmStart,
      syncedFiles: session.syncedFiles,
      finalize,
      resetToCheckpoint,
      release,
    };
  }

  /**
   * Applies edits from a persisted staged branch against fresh host content under canonical path locks
   * (H6 + H11). Does not mutate host files if all edits conflict.
   */
  async applyStagedEdits(params: {
    projectCwd: string;
    branchLabel: string;
    beforeApply?: (outcome: { changedFiles: string[]; mergedFiles: string[] }, edits: readonly WorkspaceFileEdit[]) => void;
    edits: readonly WorkspaceFileEdit[];
    baselines: ReadonlyMap<string, BaselineSnapshot>;
    applyCleanEdits: (
      edits: readonly WorkspaceFileEdit[],
      options?: { alreadyLocked?: boolean },
    ) => Promise<void>;
  }): Promise<WorkspaceApplyResult> {
    if (params.edits.length === 0) {
      params.beforeApply?.({ changedFiles: [], mergedFiles: [] }, []);
      return { changedFiles: [], mergedFiles: [], conflictFiles: [], conflictDetails: [] };
    }
    return this.withProjectPathLocks(
      params.projectCwd,
      params.edits.map(e => e.relPath),
      async () => {
        const res = await reconcileEditsAgainstHost(
          params.edits,
          params.baselines,
          params.projectCwd,
          params.branchLabel,
        );
        if (!res.conflictFiles.length) {
          params.beforeApply?.({ changedFiles: res.cleanEdits.map(edit => edit.relPath), mergedFiles: res.mergedFiles }, res.cleanEdits);
        }
        if (res.cleanEdits.length > 0 && res.conflictFiles.length === 0) {
          await params.applyCleanEdits(res.cleanEdits, { alreadyLocked: true });
        }
        return {
          changedFiles: res.conflictFiles.length === 0 ? res.cleanEdits.map(e => e.relPath) : [],
          mergedFiles: res.conflictFiles.length === 0 ? res.mergedFiles : [],
          conflictFiles: res.conflictFiles,
          conflictDetails: res.conflictDetails,
        };
      },
    );
  }

  /**
   * Cleans up a persisted LayerFS mount/branch after a Core crash/restart when no in-memory
   * `WorkspaceLease` object exists (H8 + H9). Confirms absence or throws on real cleanup failures.
   */
  async cleanupPersistedLease(info: {
    homeDir: string | null;
    workspaceHandle: string | null;
    branch: string | null;
    mountPath?: string | null;
  }): Promise<void> {
    if (!info.homeDir) {
      if (info.mountPath) {
        const mount = await lstat(info.mountPath).catch(error => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        if (!mount) return;
      }
      throw new Error('Missing LayerFS home for persisted workspace');
    }
    const home = await lstat(info.homeDir).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!home) return;
    if (!home.isDirectory()) throw new Error('Invalid LayerFS home');

    const binaries = await this.getBinaries();
    const client = new LayerFSClient(info.homeDir, binaries);

    if (info.workspaceHandle) {
      try {
        await client.unmountWorkspace(info.workspaceHandle, true);
      } catch (error) {
        if (!isNotFoundLayerFSError(error)) throw error;
      }
    }
    if (info.branch) {
      try {
        await client.removeBranch(LAYERFS_PROJECT_REF, info.branch);
      } catch (error) {
        if (!isNotFoundLayerFSError(error, 'branch')) throw error;
      }
    }
    if (info.mountPath) this.activeMountRoots.delete(info.mountPath);
  }

  private closeSession(session: TurnSession): void {
    if (session.closed) return;
    session.closed = true;
    this.sessions.delete(session.turnKey);
  }

  async cleanupAll(options?: { removePersistentStores?: boolean }): Promise<void> {
    const all = [...this.sessions.values()];
    this.activeMountRoots.clear();

    const seenHomes = new Set<string>();
    for (const session of all) {
      this.closeSession(session);
      if (session.store && !seenHomes.has(session.store.homeDir)) {
        seenHomes.add(session.store.homeDir);
        await session.store.client.removeSandbox(LAYERFS_SANDBOX_NAME, true).catch(() => {});
      }
    }
    for (const store of [...this.currentStores.values(), ...this.retiredStores]) {
      if (!seenHomes.has(store.homeDir)) {
        seenHomes.add(store.homeDir);
        await store.client.removeSandbox(LAYERFS_SANDBOX_NAME, true).catch(() => {});
      }
    }
    this.currentStores.clear();
    this.retiredStores.clear();

    if (options?.removePersistentStores && this.cachedBaseRoot) {
      await rm(this.cachedBaseRoot, { recursive: true, force: true }).catch(() => {});
    }
  }
}
