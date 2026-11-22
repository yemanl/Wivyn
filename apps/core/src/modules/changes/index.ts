import { chmod, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import {
  CHANGES_LIMITS,
  changes as contract,
  serve,
  TASK_TOOL,
  TurnChangesDiffSchema,
  TurnChangesSummarySchema,
  type TurnChangesSummary,
  type TurnFileDiff,
} from '@wivyn/protocol';
import {
  BACKGROUND_CONTEXT as context,
  defineDoc,
  defineModule,
  effectOf,
  type ModuleTool,
} from '../../runtime/module.js';
import { openBlobStore, sha256Hex, type BlobStore } from './blobs.js';
import { generateNumberedDiff, isBinaryBuffer } from './diff.js';
import {
  countLineChanges,
  displayRelativePath,
  inspectFileState,
  resolveObservedTargetPath,
  statesEqual,
  type ObservedFileState,
} from './observe.js';

export type { ObservedFileState } from './observe.js';
export type { BlobStore } from './blobs.js';

export type TurnFileRecord = {
  path: string;
  displayPath: string;
  baseline: ObservedFileState;
  postState: ObservedFileState;
  viaSubagent: boolean;
  addedLines: number;
  removedLines: number;
};

export type TurnChangeRecord = {
  requestId: string;
  files: TurnFileRecord[];
  hasUnknownEffects: boolean;
  turnBlobBytes: number;
};

const MAX_KEPT_TURNS = 200;

const TurnChangesDoc = defineDoc<{ turns: TurnChangeRecord[] }>({
  kind: 'wivyn.turn-changes-v2',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'current',
  initial: () => ({ turns: [] }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

export type SubagentFileEdit =
  | { relPath: string; action: 'write'; content: Buffer; mode: number }
  | { relPath: string; action: 'delete' };

export type ChangesApi = {
  /** Recorded turn change entries for `conversationId`, filtered to turns present in its ledger. */
  turns(conversationId: string): Promise<TurnChangeRecord[]>;
  /** Reads an immutable baseline blob by SHA-256. */
  readBlob(hash: string): Promise<Buffer | null>;
  /** Underlying bounded blob store for inspection/testing. */
  blobs(): BlobStore;
  /** Acquires ordered per-path mutexes so controlled writes and `rewind.apply` never interleave on the same file. */
  withPathLocks<T>(paths: readonly string[], operation: () => Promise<T>): Promise<T>;
  /** Applies isolated subagent file edits to the host project and records them in the parent turn's ledger. */
  applySubagentChanges(opts: {
    rootConversationId: string;
    rootRequestId: string;
    projectCwd: string;
    edits: readonly SubagentFileEdit[];
  }): Promise<void>;
  /** Collects unreferenced blobs across all conversations. */
  gcBlobs(): Promise<number>;
};

declare module '../../runtime/module.js' {
  interface ModuleApis { changes: ChangesApi }
}

function summarizeTurn(turn: TurnChangeRecord): TurnChangesSummary {
  const effectiveFiles = turn.files
    .filter(f => !statesEqual(f.baseline, f.postState))
    .slice(0, CHANGES_LIMITS.filesPerTurn)
    .map(f => {
      const action: 'created' | 'modified' | 'deleted' =
        f.baseline.kind === 'absent'
          ? 'created'
          : f.postState.kind === 'absent'
            ? 'deleted'
            : 'modified';
      const incompleteBaseline =
        f.baseline.kind === 'untrackable'
        || (f.baseline.kind === 'file' && f.baseline.blobHash === null);
      return {
        path: f.path,
        displayPath: f.displayPath,
        action,
        addedLines: f.addedLines,
        removedLines: f.removedLines,
        viaSubagent: f.viaSubagent,
        incompleteBaseline,
      };
    });
  return TurnChangesSummarySchema.parse({
    requestId: turn.requestId,
    files: effectiveFiles,
    hasUnknownEffects: turn.hasUnknownEffects,
  });
}

export function changesModule(options: { maxFileBytes?: number; maxTurnBytes?: number; maxTotalBytes?: number } = {}) {
  return defineModule(ctx => {
    const conversations = () => ctx.use('conversations');
    const blobs = openBlobStore(() => ctx.directory, options);

    // Ordered canonical-path lock table preventing cross-conversation write / rewind interleaving.
    const pathQueues = new Map<string, Promise<void>>();

    async function withPathLocks<T>(rawPaths: readonly string[], operation: () => Promise<T>): Promise<T> {
      const ordered = [...new Set(rawPaths)].sort();
      if (!ordered.length) return operation();

      const releases: (() => void)[] = [];
      for (const pathKey of ordered) {
        const prev = pathQueues.get(pathKey) ?? Promise.resolve();
        let releaseCurrent!: () => void;
        const current = new Promise<void>(resolveLock => { releaseCurrent = resolveLock; });
        const chained = prev.then(() => current);
        pathQueues.set(pathKey, chained);
        await prev;
        releases.push(() => {
          releaseCurrent();
          if (pathQueues.get(pathKey) === chained) {
            pathQueues.delete(pathKey);
          }
        });
      }

      try {
        return await operation();
      } finally {
        for (const release of releases.reverse()) release();
      }
    }

    let docWriteQueue = Promise.resolve();
    function serializeDocWrite<T>(fn: () => Promise<T>): Promise<T> {
      const next = docWriteQueue.then(fn);
      docWriteQueue = next.then(() => {}, () => {});
      return next;
    }

    async function referencedBlobHashes(): Promise<Set<string>> {
      const refs = new Set<string>();
      const listed = await conversations().workspaces();
      for (const conv of listed) {
        const handle = await conversations().resolve(conv.conversationId).catch(() => null);
        if (!handle) continue;
        const doc = await ctx.harness().snapshot(TurnChangesDoc, handle.id, context);
        for (const turn of doc?.turns ?? []) {
          for (const file of turn.files) {
            if (file.baseline.kind === 'file' && file.baseline.blobHash) {
              refs.add(file.baseline.blobHash);
            }
            if (file.postState.kind === 'file' && file.postState.blobHash) {
              refs.add(file.postState.blobHash);
            }
          }
        }
      }
      return refs;
    }

    async function gcBlobs(): Promise<number> {
      const refs = await referencedBlobHashes();
      return blobs.collectGarbage(refs);
    }

    async function markUnknownInActiveTurn(nativeConversationId: Parameters<ReturnType<typeof conversations>['activeTurnOf']>[0]) {
      const turn = await conversations().activeTurnOf(nativeConversationId);
      if (!turn?.rootRequestId) return;
      const rootHandle = await conversations().resolve(turn.rootConversationId).catch(() => null);
      if (!rootHandle) return;
      const requestId = turn.rootRequestId;

      await serializeDocWrite(() =>
        rootHandle.commit(async tx => {
          const doc = await tx.doc(TurnChangesDoc, rootHandle.id);
          let entry = doc.turns.find(t => t.requestId === requestId);
          if (!entry) {
            entry = { requestId, files: [], hasUnknownEffects: true, turnBlobBytes: 0 };
            doc.turns.push(entry);
          } else {
            entry.hasUnknownEffects = true;
          }
          if (doc.turns.length > MAX_KEPT_TURNS) {
            doc.turns.splice(0, doc.turns.length - MAX_KEPT_TURNS);
          }
        }, context),
      );
    }

    function wrapFilesTool(tool: ModuleTool): ModuleTool {
      return {
        ...tool,
        async execute(args, call, callCtx) {
          const argObj = (args ?? {}) as { path?: unknown };
          const rawPath = typeof argObj.path === 'string' ? argObj.path : null;
          if (!rawPath) {
            return tool.execute(args, call, callCtx);
          }

          const turn = await conversations().activeTurnOf(call.conversationId);
          if (!turn?.rootRequestId) {
            return tool.execute(args, call, callCtx);
          }

          const baseCwd = call.env?.cwd ?? homedir();
          if (turn.childConversationId && ctx.has('task') && ctx.use('task').isIsolatedWorkspace(baseCwd)) {
            return tool.execute(args, call, callCtx);
          }
          const resolvedTarget = await resolveObservedTargetPath(rawPath, baseCwd);
          const targetPath = resolvedTarget.path;

          return withPathLocks([targetPath], async () => {
            const rootHandle = await conversations().resolve(turn.rootConversationId);
            const rootList = await conversations().workspaces();
            const projectCwd = rootList.find(c => c.conversationId === turn.rootConversationId)?.project?.cwd ?? null;
            const requestId = turn.rootRequestId!;
            const bgRunning = ctx.has('processes') ? ctx.use('processes').hasRunning(turn.rootConversationId) : false;

            const existingDoc = await ctx.harness().snapshot(TurnChangesDoc, rootHandle.id, context);
            const existingTurn = existingDoc?.turns.find(t => t.requestId === requestId);
            const existingFile = existingTurn?.files.find(f => f.path === targetPath);
            const turnUsedBytes = existingTurn?.turnBlobBytes ?? 0;

            // Capture baseline ONLY before the first controlled touch of `targetPath` in this root turn!
            let capturedBaseline: ObservedFileState | undefined;
            let addedBlobBytes = 0;
            let baselineBytes: Buffer | undefined;

            if (!existingFile) {
              if (resolvedTarget.forbiddenReason) {
                capturedBaseline = { kind: 'untrackable', reason: resolvedTarget.forbiddenReason };
              } else {
                const inspected = await inspectFileState(targetPath, blobs, { storeBlob: true, turnUsedBytes });
                capturedBaseline = inspected.state;
                addedBlobBytes = inspected.addedBlobBytes;
                baselineBytes = inspected.bytes;
              }
            } else if (existingFile.baseline.kind === 'file' && existingFile.baseline.blobHash) {
              baselineBytes = (await blobs.get(existingFile.baseline.blobHash)) ?? undefined;
            }

            // Commit baseline BEFORE executing the tool so even an interrupted/crashed write has its baseline recorded!
            if (capturedBaseline) {
              await serializeDocWrite(() =>
                rootHandle.commit(async tx => {
                  const doc = await tx.doc(TurnChangesDoc, rootHandle.id);
                  let turnEntry = doc.turns.find(t => t.requestId === requestId);
                  if (!turnEntry) {
                    doc.turns.push({ requestId, files: [], hasUnknownEffects: bgRunning, turnBlobBytes: 0 });
                    turnEntry = doc.turns.at(-1)!;
                  } else if (bgRunning) {
                    turnEntry.hasUnknownEffects = true;
                  }
                  if (!turnEntry.files.some(f => f.path === targetPath)) {
                    turnEntry.turnBlobBytes += addedBlobBytes;
                    turnEntry.files.push({
                      path: targetPath,
                      displayPath: displayRelativePath(targetPath, projectCwd),
                      baseline: structuredClone(capturedBaseline!),
                      postState: structuredClone(capturedBaseline!),
                      viaSubagent: Boolean(turn.childConversationId),
                      addedLines: 0,
                      removedLines: 0,
                    });
                  }
                  if (doc.turns.length > MAX_KEPT_TURNS) {
                    doc.turns.splice(0, doc.turns.length - MAX_KEPT_TURNS);
                  }
                }, context),
              );
            }

            try {
              return await tool.execute(args, call, callCtx);
            } finally {
              // Always record actual post-state on disk after the tool settles (success or error).
              const currentDoc = await ctx.harness().snapshot(TurnChangesDoc, rootHandle.id, context);
              const postTurnUsedBytes = currentDoc?.turns.find(t => t.requestId === requestId)?.turnBlobBytes ?? (turnUsedBytes + addedBlobBytes);
              const postInspected = resolvedTarget.forbiddenReason
                ? { state: { kind: 'untrackable', reason: resolvedTarget.forbiddenReason } as ObservedFileState, bytes: undefined, addedBlobBytes: 0 }
                : await inspectFileState(targetPath, blobs, { storeBlob: true, turnUsedBytes: postTurnUsedBytes });
              const lineDelta = countLineChanges(baselineBytes, postInspected.bytes);

              let evicted = false;
              await serializeDocWrite(() =>
                rootHandle.commit(async tx => {
                  const doc = await tx.doc(TurnChangesDoc, rootHandle.id);
                  const turnEntry = doc.turns.find(t => t.requestId === requestId);
                  const fileEntry = turnEntry?.files.find(f => f.path === targetPath);
                  if (turnEntry && fileEntry) {
                    turnEntry.turnBlobBytes += postInspected.addedBlobBytes;
                    fileEntry.postState = postInspected.state;
                    fileEntry.addedLines = lineDelta.addedLines;
                    fileEntry.removedLines = lineDelta.removedLines;
                    if (turn.childConversationId) fileEntry.viaSubagent = true;
                  }
                  if (doc.turns.length > MAX_KEPT_TURNS) {
                    doc.turns.splice(0, doc.turns.length - MAX_KEPT_TURNS);
                    evicted = true;
                  }
                }, context),
              );
              if (evicted) await gcBlobs().catch(() => {});
              ctx.emit('changed', { conversationId: turn.rootConversationId, requestId });
            }
          });
        },
      };
    }

    async function applySubagentChanges(opts: {
      rootConversationId: string;
      rootRequestId: string;
      projectCwd: string;
      edits: readonly SubagentFileEdit[];
    }): Promise<void> {
      if (!opts.edits.length) return;
      const resolved = await Promise.all(
        opts.edits.map(async edit => ({
          edit,
          target: await resolveObservedTargetPath(edit.relPath, opts.projectCwd),
        })),
      );

      await withPathLocks(resolved.map(r => r.target.path), async () => {
        const rootHandle = await conversations().resolve(opts.rootConversationId);
        const bgRunning = ctx.has('processes') ? ctx.use('processes').hasRunning(opts.rootConversationId) : false;

        const existingDoc = await ctx.harness().snapshot(TurnChangesDoc, rootHandle.id, context);
        const existingTurn = existingDoc?.turns.find(t => t.requestId === opts.rootRequestId);
        let turnUsedBytes = existingTurn?.turnBlobBytes ?? 0;

        const prepared: {
          edit: SubagentFileEdit;
          targetPath: string;
          forbiddenReason: string | null;
          capturedBaseline?: ObservedFileState | undefined;
          addedBlobBytes: number;
          baselineBytes?: Buffer | undefined;
        }[] = [];

        for (const { edit, target } of resolved) {
          const existingFile = existingTurn?.files.find(f => f.path === target.path);
          if (!existingFile) {
            if (target.forbiddenReason) {
              prepared.push({
                edit,
                targetPath: target.path,
                forbiddenReason: target.forbiddenReason,
                capturedBaseline: { kind: 'untrackable', reason: target.forbiddenReason },
                addedBlobBytes: 0,
              });
            } else {
              const inspected = await inspectFileState(target.path, blobs, { storeBlob: true, turnUsedBytes });
              turnUsedBytes += inspected.addedBlobBytes;
              prepared.push({
                edit,
                targetPath: target.path,
                forbiddenReason: null,
                capturedBaseline: inspected.state,
                addedBlobBytes: inspected.addedBlobBytes,
                baselineBytes: inspected.bytes,
              });
            }
          } else {
            const baselineBytes = existingFile.baseline.kind === 'file' && existingFile.baseline.blobHash
              ? (await blobs.get(existingFile.baseline.blobHash)) ?? undefined
              : undefined;
            prepared.push({
              edit,
              targetPath: target.path,
              forbiddenReason: target.forbiddenReason ?? null,
              addedBlobBytes: 0,
              baselineBytes,
            });
          }
        }

        // Record baselines before applying host writes so partial failures remain rewindable.
        await serializeDocWrite(() =>
          rootHandle.commit(async tx => {
            const doc = await tx.doc(TurnChangesDoc, rootHandle.id);
            let turnEntry = doc.turns.find(t => t.requestId === opts.rootRequestId);
            if (!turnEntry) {
              doc.turns.push({ requestId: opts.rootRequestId, files: [], hasUnknownEffects: bgRunning, turnBlobBytes: 0 });
              turnEntry = doc.turns.at(-1)!;
            } else if (bgRunning) {
              turnEntry.hasUnknownEffects = true;
            }
            for (const item of prepared) {
              if (item.capturedBaseline && !turnEntry.files.some(f => f.path === item.targetPath)) {
                turnEntry.turnBlobBytes += item.addedBlobBytes;
                turnEntry.files.push({
                  path: item.targetPath,
                  displayPath: displayRelativePath(item.targetPath, opts.projectCwd),
                  baseline: structuredClone(item.capturedBaseline),
                  postState: structuredClone(item.capturedBaseline),
                  viaSubagent: true,
                  addedLines: 0,
                  removedLines: 0,
                });
              }
            }
            if (doc.turns.length > MAX_KEPT_TURNS) {
              doc.turns.splice(0, doc.turns.length - MAX_KEPT_TURNS);
            }
          }, context),
        );

        for (const item of prepared) {
          if (item.edit.action === 'delete') {
            await rm(item.targetPath, { force: true });
          } else {
            await mkdir(dirname(item.targetPath), { recursive: true });
            await writeFile(item.targetPath, item.edit.content, { mode: item.edit.mode || 0o644 });
            if (item.edit.mode) {
              await chmod(item.targetPath, item.edit.mode).catch(() => {});
            }
          }
        }

        const postStates: {
          targetPath: string;
          postState: ObservedFileState;
          lineDelta: { addedLines: number; removedLines: number };
          addedBlobBytes: number;
        }[] = [];
        for (const item of prepared) {
          const postInspected = item.forbiddenReason
            ? { state: { kind: 'untrackable', reason: item.forbiddenReason } as ObservedFileState, bytes: undefined, addedBlobBytes: 0 }
            : await inspectFileState(item.targetPath, blobs, { storeBlob: true, turnUsedBytes });
          turnUsedBytes += postInspected.addedBlobBytes;
          postStates.push({
            targetPath: item.targetPath,
            postState: postInspected.state,
            lineDelta: countLineChanges(item.baselineBytes, postInspected.bytes),
            addedBlobBytes: postInspected.addedBlobBytes,
          });
        }

        let evicted = false;
        await serializeDocWrite(() =>
          rootHandle.commit(async tx => {
            const doc = await tx.doc(TurnChangesDoc, rootHandle.id);
            const turnEntry = doc.turns.find(t => t.requestId === opts.rootRequestId);
            if (!turnEntry) return;
            for (const item of postStates) {
              const fileEntry = turnEntry.files.find(f => f.path === item.targetPath);
              if (fileEntry) {
                turnEntry.turnBlobBytes += item.addedBlobBytes;
                fileEntry.postState = item.postState;
                fileEntry.addedLines = item.lineDelta.addedLines;
                fileEntry.removedLines = item.lineDelta.removedLines;
                fileEntry.viaSubagent = true;
              }
            }
            if (doc.turns.length > MAX_KEPT_TURNS) {
              doc.turns.splice(0, doc.turns.length - MAX_KEPT_TURNS);
              evicted = true;
            }
          }, context),
        );
        if (evicted) await gcBlobs().catch(() => {});
        ctx.emit('changed', { conversationId: opts.rootConversationId, requestId: opts.rootRequestId });
      });
    }

    async function turnsForConversation(conversationId: string): Promise<TurnChangeRecord[]> {
      const handle = await conversations().resolve(conversationId);
      const validIds = new Set(await conversations().requestIds(conversationId));
      const doc = await ctx.harness().snapshot(TurnChangesDoc, handle.id, context);
      return (doc?.turns ?? []).filter(t => validIds.has(t.requestId));
    }

    async function readLiveFileIfHashMatches(filePath: string, expectedSha256: string): Promise<Buffer | null> {
      const info = await lstat(filePath).catch(() => null);
      if (!info || info.isSymbolicLink() || !info.isFile() || info.size > blobs.maxFileBytes) {
        return null;
      }
      const bytes = await readFile(filePath).catch(() => null);
      if (!bytes || bytes.byteLength > blobs.maxFileBytes) return null;
      return sha256Hex(bytes) === expectedSha256 ? bytes : null;
    }

    async function buildTurnFileDiff(file: TurnFileRecord): Promise<TurnFileDiff> {
      const action: 'created' | 'modified' | 'deleted' =
        file.baseline.kind === 'absent'
          ? 'created'
          : file.postState.kind === 'absent'
            ? 'deleted'
            : 'modified';
      const base = {
        path: file.path,
        displayPath: file.displayPath,
        action,
        addedLines: file.addedLines,
        removedLines: file.removedLines,
        viaSubagent: file.viaSubagent,
      };

      if (file.baseline.kind === 'untrackable' || file.postState.kind === 'untrackable') {
        return { ...base, status: 'untrackable', diff: null, truncated: false };
      }

      if (
        (file.baseline.kind === 'file' && file.baseline.size > blobs.maxFileBytes)
        || (file.postState.kind === 'file' && file.postState.size > blobs.maxFileBytes)
      ) {
        return { ...base, status: 'too_large', diff: null, truncated: false };
      }

      let beforeBytes: Buffer | null = null;
      if (file.baseline.kind === 'file') {
        beforeBytes = file.baseline.blobHash
          ? await blobs.get(file.baseline.blobHash)
          : await blobs.get(file.baseline.sha256);
        if (!beforeBytes) {
          return { ...base, status: 'unavailable', diff: null, truncated: false };
        }
      }

      let afterBytes: Buffer | null = null;
      if (file.postState.kind === 'file') {
        afterBytes =
          (file.postState.blobHash ? await blobs.get(file.postState.blobHash) : null)
          ?? (await blobs.get(file.postState.sha256))
          ?? (await readLiveFileIfHashMatches(file.path, file.postState.sha256));
        if (!afterBytes) {
          return { ...base, status: 'unavailable', diff: null, truncated: false };
        }
      }

      if ((beforeBytes && isBinaryBuffer(beforeBytes)) || (afterBytes && isBinaryBuffer(afterBytes))) {
        return { ...base, status: 'binary', diff: null, truncated: false };
      }

      const { diff, truncated } = generateNumberedDiff(
        beforeBytes === null ? null : beforeBytes.toString('utf8'),
        afterBytes === null ? null : afterBytes.toString('utf8'),
      );
      return { ...base, status: 'ok', diff, truncated };
    }

    return {
      name: 'changes',
      description: 'Per-turn file baselines, post-states and bounded content-addressed blobs for safe rewind.',
      wraps: [
        { effect: 'files', wrap: wrapFilesTool },
        {
          all: true,
          wrap: (tool: ModuleTool): ModuleTool => {
            if (effectOf(tool) !== 'unknown' || tool.name === TASK_TOOL) return tool;
            return {
              ...tool,
              async execute(args, call, callCtx) {
                if (ctx.has('task') && ctx.use('task').isIsolatedWorkspace(call.env?.cwd)) {
                  return tool.execute(args, call, callCtx);
                }
                await markUnknownInActiveTurn(call.conversationId);
                return tool.execute(args, call, callCtx);
              },
            };
          },
        },
      ],
      api: {
        turns: turnsForConversation,
        readBlob: hash => blobs.get(hash),
        blobs: () => blobs,
        withPathLocks,
        applySubagentChanges,
        gcBlobs,
      } satisfies ChangesApi,
      methods: serve(contract, {
        async list({ conversationId }) {
          const turns = await turnsForConversation(conversationId);
          return {
            conversationId,
            turns: turns
              .map(summarizeTurn)
              .filter(t => t.files.length > 0 || t.hasUnknownEffects),
          };
        },
        async diff({ conversationId, requestId }) {
          const turns = await turnsForConversation(conversationId);
          const turn = turns.find(t => t.requestId === requestId);
          if (!turn) {
            return TurnChangesDiffSchema.parse({
              conversationId,
              requestId,
              hasUnknownEffects: false,
              files: [],
            });
          }
          const effectiveFiles = turn.files
            .filter(f => !statesEqual(f.baseline, f.postState))
            .slice(0, CHANGES_LIMITS.filesPerTurn);
          const files = await Promise.all(effectiveFiles.map(buildTurnFileDiff));
          return TurnChangesDiffSchema.parse({
            conversationId,
            requestId,
            hasUnknownEffects: turn.hasUnknownEffects,
            files,
          });
        },
      }),
    };
  });
}

export default changesModule();
