import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { systemNow } from '../../runtime/clock.js';
import { createSerialQueue } from '../../runtime/serial-queue.js';
import { LayerFSClient, type LayerFSBinaries, resolveLayerFSBinaries } from './layerfs.js';
import { isTextBuffer, threeWayMerge } from './merge.js';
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
  initPromise: Promise<LayerFSClient>;
  readonly claimedPaths: Map<string, ClaimedPathEntry>;
  readonly serializeApply: <T>(operation: () => Promise<T>) => Promise<T>;
  activeLeases: number;
  closed: boolean;
};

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

function formatUnmergeableConflict(
  edit: WorkspaceFileEdit,
  previousOwner: string,
  branchLabel: string,
): string {
  if (edit.action === 'delete') {
    return `- ${edit.relPath} (conflict with "${previousOwner}"): "${branchLabel}" attempted to delete file.`;
  }
  if (!isTextBuffer(edit.content)) {
    return `- ${edit.relPath} (binary conflict with "${previousOwner}"): "${branchLabel}" wrote ${edit.content.length} bytes.`;
  }
  const preview = edit.content.toString('utf8').slice(0, 2000);
  const truncated = edit.content.length > 2000 ? '\n...(truncated)' : '';
  return `- ${edit.relPath} (conflict with "${previousOwner}"):\n\`\`\`\n${preview}${truncated}\n\`\`\``;
}

async function reconcileEditsWithClaims(
  sortedEdits: readonly WorkspaceFileEdit[],
  claimedPaths: ReadonlyMap<string, ClaimedPathEntry>,
  projectCwd: string,
  branchLabel: string,
): Promise<{
  cleanEdits: WorkspaceFileEdit[];
  mergedFiles: string[];
  conflictFiles: string[];
  conflictDetails: string[];
  pendingClaims: Map<string, ClaimedPathEntry>;
}> {
  const cleanEdits: WorkspaceFileEdit[] = [];
  const mergedFiles: string[] = [];
  const conflictFiles: string[] = [];
  const conflictDetails: string[] = [];
  const pendingClaims = new Map<string, ClaimedPathEntry>();

  for (const edit of sortedEdits) {
    const previous = claimedPaths.get(edit.relPath);
    if (!previous || previous.owner === branchLabel) {
      const baseContent = await readFile(join(projectCwd, edit.relPath)).catch(() => null);
      cleanEdits.push(edit);
      pendingClaims.set(edit.relPath, {
        owner: branchLabel,
        baseContent,
        currentContent: edit.action === 'write' ? edit.content : null,
        mode: edit.action === 'write' ? edit.mode : 0o644,
      });
      continue;
    }

    // Identical concurrent write/delete -> cleanly deduplicate without conflict.
    if (edit.action === 'write' && previous.currentContent && edit.content.equals(previous.currentContent)) {
      continue;
    }
    if (edit.action === 'delete' && previous.currentContent === null) {
      continue;
    }

    // Attempt line-level 3-way merge when base, current, and incoming are all text buffers.
    const canThreeWayMerge =
      edit.action === 'write' &&
      previous.baseContent !== null &&
      previous.currentContent !== null &&
      isTextBuffer(previous.baseContent) &&
      isTextBuffer(previous.currentContent) &&
      isTextBuffer(edit.content);

    if (canThreeWayMerge) {
      const mergeRes = threeWayMerge(
        previous.baseContent!.toString('utf8'),
        previous.currentContent!.toString('utf8'),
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

    conflictFiles.push(edit.relPath);
    conflictDetails.push(formatUnmergeableConflict(edit, previous.owner, branchLabel));
  }

  return { cleanEdits, mergedFiles, conflictFiles, conflictDetails, pendingClaims };
}

export class TurnWorkspaceManager {
  private readonly getDataDirectory: () => string;
  private readonly now: () => number;
  private cachedBaseRoot: string | null = null;
  private readonly sessions = new Map<string, TurnSession>();
  private readonly projectInitQueues = new Map<string, ReturnType<typeof createSerialQueue>>();
  private readonly activeMountRoots = new Set<string>();
  private readonly stagedBranches = new Map<string, StagedBranchRecord>();
  private binariesPromise: Promise<LayerFSBinaries> | null = null;

  constructor(getDataDirectory: () => string, now: () => number = systemNow) {
    this.getDataDirectory = getDataDirectory;
    this.now = now;
  }

  private get baseRoot(): string {
    if (!this.cachedBaseRoot) {
      const tag = createHash('sha256').update(this.getDataDirectory()).digest('hex').slice(0, 8);
      this.cachedBaseRoot = join('/tmp', 'wivyn-lfs', tag);
    }
    return this.cachedBaseRoot;
  }

  private projectStorePaths(normProjectCwd: string) {
    const hash = createHash('sha256').update(normProjectCwd).digest('hex').slice(0, 6);
    const storeRoot = join(this.baseRoot, `s-${hash}`);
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

  listStagedBranches(): readonly StagedBranchRecord[] {
    return [...this.stagedBranches.values()];
  }

  async applyStagedBranch(
    branch: string,
    applyCleanEdits: (projectCwd: string, edits: readonly WorkspaceFileEdit[]) => Promise<void>,
  ): Promise<{ projectCwd: string; description: string; changedFiles: string[] }> {
    const record = this.stagedBranches.get(branch);
    if (!record) {
      throw new Error(
        `No staged LayerFS branch "${branch}" was found (it may have already been applied, discarded, or expired).`,
      );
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

  discardStagedBranch(branch: string): { description: string; discardedFiles: number } {
    const record = this.stagedBranches.get(branch);
    if (!record) throw new Error(`No staged LayerFS branch "${branch}" was found.`);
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

  private async ensureProjectStore(projectCwd: string): Promise<{
    client: LayerFSClient;
    storeRoot: string;
    homeDir: string;
    warmStart: boolean;
    syncedFiles: number;
  }> {
    const normProject = await realpath(projectCwd).catch(() => projectCwd);
    const { storeRoot, homeDir, stageDir, manifestPath } = this.projectStorePaths(normProject);

    let serialize = this.projectInitQueues.get(normProject);
    if (!serialize) {
      serialize = createSerialQueue();
      this.projectInitQueues.set(normProject, serialize);
    }

    return serialize(async () => {
      const binaries = await this.getBinaries();
      const client = new LayerFSClient(homeDir, binaries);
      const currentManifest = await scanProjectManifest(normProject);
      const prevManifest = await readFile(manifestPath, 'utf8')
        .then(text => JSON.parse(text) as ProjectManifest)
        .catch(() => null);

      const existingProject = prevManifest ? await client.getProject(LAYERFS_PROJECT_REF) : null;
      if (prevManifest && existingProject) {
        const { addedOrModified, removed } = diffProjectManifests(prevManifest, currentManifest);
        const totalChanges = addedOrModified.length + removed.length;
        if (totalChanges === 0) {
          return { client, storeRoot, homeDir, warmStart: true, syncedFiles: 0 };
        }
        if (totalChanges <= MAX_INCREMENTAL_SYNC_FILES) {
          const syncBranch = `sync-${randomBytes(4).toString('hex')}`;
          try {
            await client.forkBranch(LAYERFS_PROJECT_REF, syncBranch, 'main');
            for (const item of addedOrModified) {
              await client.writeFileFromHost(
                LAYERFS_PROJECT_REF,
                syncBranch,
                item.relPath,
                join(normProject, item.relPath),
                item.mode,
              );
            }
            for (const rel of removed) {
              await client.removeFile(LAYERFS_PROJECT_REF, syncBranch, rel).catch(() => {});
            }
            await client.publishBranch(LAYERFS_PROJECT_REF, syncBranch, true);
            await client.removeBranch(LAYERFS_PROJECT_REF, syncBranch).catch(() => {});
            await writeFile(manifestPath, JSON.stringify(currentManifest), 'utf8');
            return { client, storeRoot, homeDir, warmStart: true, syncedFiles: totalChanges };
          } catch {
            await client.removeBranch(LAYERFS_PROJECT_REF, syncBranch).catch(() => {});
          }
        }
      }

      // Cold build (first use, >80 changed files, or self-healing rebuild).
      await client.removeSandbox(LAYERFS_SANDBOX_NAME, true).catch(() => {});
      await rm(storeRoot, { recursive: true, force: true }).catch(() => {});
      await mkdir(this.baseRoot, { recursive: true, mode: 0o700 });
      await mkdir(storeRoot, { recursive: true, mode: 0o700 });
      await mkdir(homeDir, { recursive: true, mode: 0o700 });
      await stageForImport(normProject, stageDir);
      try {
        await client.initHome();
        await client.createStore(LAYERFS_STORE_NAME);
        await client.initProject(LAYERFS_PROJECT_REF, stageDir);
        await client.createSandbox(LAYERFS_PROJECT_REF, LAYERFS_SANDBOX_NAME);
      } finally {
        await rm(stageDir, { recursive: true, force: true }).catch(() => {});
      }
      await writeFile(manifestPath, JSON.stringify(currentManifest), 'utf8');
      return { client, storeRoot, homeDir, warmStart: false, syncedFiles: Object.keys(currentManifest).length };
    });
  }

  private async getOrCreateSession(
    turnKey: string,
    projectCwd: string,
  ): Promise<{ session: TurnSession; client: LayerFSClient }> {
    const existing = this.sessions.get(turnKey);
    if (existing && !existing.closed) {
      const client = await existing.initPromise;
      return { session: existing, client };
    }

    const session: TurnSession = {
      turnKey,
      projectCwd,
      storeRoot: '',
      homeDir: '',
      client: null,
      warmStart: false,
      syncedFiles: 0,
      initPromise: Promise.resolve(null as unknown as LayerFSClient),
      claimedPaths: new Map(),
      serializeApply: createSerialQueue(),
      activeLeases: 0,
      closed: false,
    };

    session.initPromise = this.ensureProjectStore(projectCwd).then(ready => {
      session.storeRoot = ready.storeRoot;
      session.homeDir = ready.homeDir;
      session.warmStart = ready.warmStart;
      session.syncedFiles = ready.syncedFiles;
      session.client = ready.client;
      return ready.client;
    });
    this.sessions.set(turnKey, session);

    try {
      const client = await session.initPromise;
      return { session, client };
    } catch (error) {
      session.closed = true;
      this.sessions.delete(turnKey);
      throw error;
    }
  }

  async acquire(opts: { turnKey: string; projectCwd: string; branch: string }): Promise<WorkspaceLease> {
    const { session, client } = await this.getOrCreateSession(opts.turnKey, opts.projectCwd);
    session.activeLeases += 1;

    let workspaceHandle = '';
    let mountPath = '';
    let resolvedMount = '';
    let released = false;

    try {
      await client.forkBranch(LAYERFS_PROJECT_REF, opts.branch, 'main');
      const mounted = await client.mountWorkspace(LAYERFS_SANDBOX_NAME, opts.branch);
      workspaceHandle = mounted.workspace;
      mountPath = mounted.path;
      resolvedMount = await realpath(mountPath).catch(() => mountPath);
      this.activeMountRoots.add(mountPath);
      this.activeMountRoots.add(resolvedMount);
    } catch (error) {
      session.activeLeases -= 1;
      if (session.activeLeases <= 0) this.closeSession(session);
      throw error;
    }

    const release = async (): Promise<void> => {
      if (released) return;
      released = true;
      this.activeMountRoots.delete(mountPath);
      this.activeMountRoots.delete(resolvedMount);
      await client.unmountWorkspace(workspaceHandle, true).catch(() => {});
      await client.removeBranch(LAYERFS_PROJECT_REF, opts.branch).catch(() => {});
      session.activeLeases -= 1;
      if (session.activeLeases <= 0) this.closeSession(session);
    };

    const finalize = (
      applyCleanEdits: (edits: readonly WorkspaceFileEdit[]) => Promise<void>,
      options?: { dryRun?: boolean; label?: string },
    ): Promise<WorkspaceApplyResult> =>
      session.serializeApply(async () => {
        const branchLabel = options?.label?.trim() || opts.branch;
        const sortedEdits = await collectWorkspaceEdits(client, workspaceHandle, mountPath);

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

        if (sortedEdits.length > 0) {
          await client.commitWorkspace(workspaceHandle, `subagent ${branchLabel}`).catch(() => {});
        }

        const { cleanEdits, mergedFiles, conflictFiles, conflictDetails, pendingClaims } =
          await reconcileEditsWithClaims(sortedEdits, session.claimedPaths, opts.projectCwd, branchLabel);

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
      });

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
        await session.client.removeSandbox(LAYERFS_SANDBOX_NAME, true).catch(() => {});
      }
    }

    if (options?.removePersistentStores && this.cachedBaseRoot) {
      await rm(this.cachedBaseRoot, { recursive: true, force: true }).catch(() => {});
    }
  }
}
