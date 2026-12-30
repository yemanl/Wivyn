import { ToolTask, type ConversationId, type Tx } from '@earendil-works/pi-durable';
import { applyProjectEdit, projectTarget } from '../../runtime/file-observe.js';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { CHANGES_LIMITS, changes as contract, serve, SUBAGENT_TOOLS, TurnChangesSummarySchema, type TurnChangesSummary } from '@wivyn/protocol';
import { CODEMODE_TOOL_NAME } from '../../runtime/codemode-evidence.js';
import {
  BACKGROUND_CONTEXT as context,
  defineDoc,
  defineModule,
  effectOf,
  hook,
  type ModuleTool,
} from '../../runtime/module.js';
import { openBlobStore, type BlobStore } from './blobs.js';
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
  // Additional observed paths are evidence only. They have no rewind baseline.
  shellPaths?: string[];
  shellFailures?: Array<{ taskId: string; observedChanges: string[]; fileStates: Array<{ path: string; fingerprint: string }> }>;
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
  trimFork(tx: Tx, nativeId: ConversationId, inherited: ReadonlySet<string>): Promise<void>;
  /** Recorded turn change entries for `conversationId`, filtered to turns present in its ledger. */
  turns(conversationId: string): Promise<TurnChangeRecord[]>;
  /** Reads an immutable baseline blob by SHA-256. */
  readBlob(hash: string): Promise<Buffer | null>;
  /** Underlying bounded blob store for inspection/testing. */
  blobs(): BlobStore;
  /** Acquires ordered per-path mutexes so controlled writes and `rewind.apply` never interleave on the same file. */
  withPathLocks<T>(paths: readonly string[], operation: () => Promise<T>): Promise<T>;
  /** Resolves project-relative paths canonically and executes `operation` under the matching per-path locks. */
  withProjectPathLocks<T>(
    projectCwd: string,
    relPaths: readonly string[],
    operation: () => Promise<T>,
  ): Promise<T>;
  /** Applies isolated subagent file edits to the host project and records them in the parent turn's ledger. */
  applySubagentChanges(opts: {
    rootConversationId: string;
    rootRequestId: string;
    projectCwd: string;
    edits: readonly SubagentFileEdit[];
    /** Set when the caller already holds `withProjectPathLocks` for all `edits`. */
    alreadyLocked?: boolean | undefined;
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
          }
        }
      }
      return refs;
    }

    async function gcBlobs(): Promise<number> {
      const refs = await referencedBlobHashes();
      return blobs.collectGarbage(refs);
    }

    async function markUnknownInActiveTurn(
      nativeConversationId: Parameters<ReturnType<typeof conversations>['activeTurnOf']>[0],
      targets: string[],
    ) {
      const turn = await conversations().activeTurnOf(nativeConversationId);
      let rootConversationId = turn?.rootConversationId;
      let requestId = turn?.rootRequestId;
      if (!requestId && ctx.has('task')) {
        const sharedOrigin = await ctx.use('task').sharedChildOrigin(nativeConversationId);
        if (sharedOrigin) {
          rootConversationId = sharedOrigin.rootConversationId;
          requestId = sharedOrigin.rootRequestId;
        }
      }
      if (!rootConversationId || !requestId) return;
      const rootHandle = await conversations().resolve(rootConversationId).catch(() => null);
      if (!rootHandle) return;

      const paths = await serializeDocWrite(() =>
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
          if (targets.length) entry.shellPaths = [...new Set([...(entry.shellPaths ?? []), ...targets])];
          return [...entry.files.map(file => file.path), ...(entry.shellPaths ?? [])];
        }, context),
      );
      return { paths, rootHandle, requestId };
    }

    // Observe tracked files around shell commands, including read-looking commands
    // with redirections. Never register a shell write as rewindable.
    function shellTargets(command: string, cwd?: string) {
      const names = [...command.matchAll(/>{1,2}\s*["']?([\w./-]+)/g)].map(match => match[1]!);
      for (const match of command.matchAll(/\btee\s+(?:-[a-zA-Z]+\s+)*["']?([\w./-]+)/g)) {
        if (match[1]) names.push(match[1]);
      }
      const inPlace = /\bsed\s+-i(?:\s+''|\s+""|\S*)?\s+.*\s+["']?([\w./-]+)["']?/.exec(command)?.[1];
      if (inPlace) names.push(inPlace);
      const normCwd = cwd ? resolve(cwd).replace(/\/+$/, '') : undefined;
      return names.filter(name => {
        if (name.includes('..')) return false;
        if (!name.startsWith('/')) return true;
        return Boolean(normCwd && (name === normCwd || name.startsWith(`${normCwd}/`)));
      });
    }

    async function shellSnapshot(targets: string[], cwd: string) {
      const states = new Map<string, string>();
      for (const raw of new Set(targets)) {
        let path = resolve(cwd, raw);
        try {
          const target = await resolveObservedTargetPath(raw, cwd);
          path = target.path;
          if (target.forbiddenReason) {
            states.set(path, target.forbiddenReason);
            continue;
          }
          const { state } = await inspectFileState(path, blobs, { storeBlob: false });
          states.set(path, state.kind === 'file' ? state.mode + ':' + state.sha256 :
            state.kind === 'untrackable' ? state.reason : state.kind);
        } catch {
          states.set(path, 'unreadable');
        }
      }
      return states;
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
              const postInspected = resolvedTarget.forbiddenReason
                ? { state: { kind: 'untrackable', reason: resolvedTarget.forbiddenReason } as ObservedFileState, bytes: undefined }
                : await inspectFileState(targetPath, blobs, { storeBlob: false });
              const lineDelta = countLineChanges(baselineBytes, postInspected.bytes);

              let evicted = false;
              await serializeDocWrite(() =>
                rootHandle.commit(async tx => {
                  const doc = await tx.doc(TurnChangesDoc, rootHandle.id);
                  const turnEntry = doc.turns.find(t => t.requestId === requestId);
                  const fileEntry = turnEntry?.files.find(f => f.path === targetPath);
                  if (fileEntry) {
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

    async function withProjectPathLocks<T>(
      projectCwd: string,
      relPaths: readonly string[],
      operation: () => Promise<T>,
    ): Promise<T> {
      const resolved = await Promise.all(
        relPaths.map(relPath => resolveObservedTargetPath(relPath, projectCwd)),
      );
      return withPathLocks(
        resolved.map(r => r.path),
        operation,
      );
    }

    async function applySubagentChanges(opts: {
      rootConversationId: string;
      rootRequestId: string;
      projectCwd: string;
      edits: readonly SubagentFileEdit[];
      alreadyLocked?: boolean | undefined;
    }): Promise<void> {
      if (!opts.edits.length) return;
      const resolved = await Promise.all(
        opts.edits.map(async edit => ({
          edit,
          target: await resolveObservedTargetPath(edit.relPath, opts.projectCwd),
        })),
      );

      const execute = async () => {
        const rootHandle = await conversations().resolve(opts.rootConversationId);
        const bgRunning = ctx.has('processes') ? ctx.use('processes').hasRunning(opts.rootConversationId) : false;

        const existingDoc = await ctx.harness().snapshot(TurnChangesDoc, rootHandle.id, context);
        const existingTurn = existingDoc?.turns.find(t => t.requestId === opts.rootRequestId);
        let turnUsedBytes = existingTurn?.turnBlobBytes ?? 0;

        const prepared: {
          edit: SubagentFileEdit;
          targetPath: string;
          capturedBaseline?: ObservedFileState | undefined;
          addedBlobBytes: number;
          baselineBytes?: Buffer | undefined;
        }[] = [];

        for (const { edit, target } of resolved) {
          if (target.forbiddenReason) throw new Error('Unsafe workspace path: ' + edit.relPath);
          await projectTarget(opts.projectCwd, edit.relPath, target.path);
          const existingFile = existingTurn?.files.find(f => f.path === target.path);
          if (!existingFile) {
            const inspected = await inspectFileState(target.path, blobs, { storeBlob: true, turnUsedBytes });
            if (inspected.state.kind === 'untrackable') throw new Error('Unsafe workspace file: ' + edit.relPath);
            turnUsedBytes += inspected.addedBlobBytes;
            prepared.push({
              edit,
              targetPath: target.path,
              capturedBaseline: inspected.state,
              addedBlobBytes: inspected.addedBlobBytes,
              baselineBytes: inspected.bytes,
            });
          } else {
            const baselineBytes = existingFile.baseline.kind === 'file' && existingFile.baseline.blobHash
              ? (await blobs.get(existingFile.baseline.blobHash)) ?? undefined
              : undefined;
            prepared.push({
              edit,
              targetPath: target.path,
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
          await applyProjectEdit(opts.projectCwd, item.edit, item.targetPath);
        }

        const postStates = await Promise.all(
          prepared.map(async item => {
            const postInspected = await inspectFileState(item.targetPath, blobs, { storeBlob: false });
            return {
              targetPath: item.targetPath,
              postState: postInspected.state,
              lineDelta: countLineChanges(item.baselineBytes, postInspected.bytes),
            };
          }),
        );

        let evicted = false;
        await serializeDocWrite(() =>
          rootHandle.commit(async tx => {
            const doc = await tx.doc(TurnChangesDoc, rootHandle.id);
            const turnEntry = doc.turns.find(t => t.requestId === opts.rootRequestId);
            if (!turnEntry) return;
            for (const item of postStates) {
              const fileEntry = turnEntry.files.find(f => f.path === item.targetPath);
              if (fileEntry) {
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
      };
      if (opts.alreadyLocked) {
        await execute();
      } else {
        await withPathLocks(
          resolved.map(r => r.target.path),
          execute,
        );
      }
    }

    async function turnsForConversation(conversationId: string): Promise<TurnChangeRecord[]> {
      const handle = await conversations().resolve(conversationId);
      const validIds = new Set(await conversations().requestIds(conversationId));
      const doc = await ctx.harness().snapshot(TurnChangesDoc, handle.id, context);
      return (doc?.turns ?? []).filter(t => validIds.has(t.requestId));
    }

    return {
      name: 'changes',
      description: 'Per-turn file baselines, post-states and bounded content-addressed blobs for safe rewind.',
      hooks: [hook(ToolTask, {
        afterTool(call, result, api) {
          if (call.parent || call.name !== 'bash' || !result.isError) return undefined;
          const details = result.details && typeof result.details === 'object' ? result.details : {};
          return { ...result, details: { ...details, shellTaskId: String(api.taskId) } };
        },
      })],
      wraps: [
        { effect: 'files', wrap: wrapFilesTool },
        {
          all: true,
          wrap: (tool: ModuleTool): ModuleTool => {
            if (
              effectOf(tool) !== 'unknown' ||
              (SUBAGENT_TOOLS as readonly string[]).includes(tool.name) ||
              tool.name === CODEMODE_TOOL_NAME
            ) {
              return tool;
            }
            return {
              ...tool,
              async execute(args, call, callCtx) {
                if (ctx.has('task') && ctx.use('task').isIsolatedWorkspace(call.env?.cwd)) {
                  return tool.execute(args, call, callCtx);
                }
                const command = tool.name === 'bash' ? (args as { command: string }).command : '';
                const turn = await markUnknownInActiveTurn(
                  call.conversationId,
                  shellTargets(command, call.env?.cwd),
                );
                // Command parsing only discovers extra file details. Every shared
                // shell invocation invalidates older checks, including indirect scripts.
                const execute = async () => {
                  const finish = command && ctx.has('task')
                    ? ctx.use('task').beginSharedShellObservation(call.conversationId, tool.name)
                    : undefined;
                  try {
                    return await tool.execute(args, call, callCtx);
                  } finally {
                    await finish?.();
                  }
                };
                if (!turn?.paths.length || !command) return execute();
                const snapshot = () => shellSnapshot(turn.paths, call.env?.cwd ?? homedir());
                const before = await snapshot();
                const observe = async () => {
                  const after = await snapshot();
                  const observedChanges = [...before].filter(([path, state]) =>
                    state !== after.get(path) || state === 'unreadable' || after.get(path) === 'unreadable').map(([path]) => path);
                  const fileStates = [...after].map(([path, fingerprint]) => ({ path, fingerprint }));
                  return { observedChanges, fileStates };
                };
                let result: Awaited<ReturnType<typeof tool.execute>>;
                try {
                  result = await execute();
                } catch (error) {
                  // Pi constructs its own result on throw. Save observations separately
                  // so replay can join them by task ID without changing error semantics.
                  try {
                    const observation = await observe();
                    await serializeDocWrite(() => turn.rootHandle.commit(async tx => {
                      const doc = await tx.doc(TurnChangesDoc, turn.rootHandle.id);
                      const row = doc.turns.find(item => item.requestId === turn.requestId);
                      if (row) row.shellFailures = [...(row.shellFailures ?? []), { taskId: String(call.taskId), ...observation }];
                    }, context));
                    if (observation.observedChanges.length > 0 && ctx.has('task')) {
                      await ctx
                        .use('task')
                        .recordSharedShellObservation(call.conversationId, observation.observedChanges, tool.name)
                        .catch(() => {});
                    }
                  } catch {
                    // Never mask the original tool error if observation persistence fails.
                  }
                  throw error;
                }
                if ('kind' in result) return result;
                const observation = await observe();
                if (observation.observedChanges.length > 0 && ctx.has('task')) {
                  await ctx
                    .use('task')
                    .recordSharedShellObservation(call.conversationId, observation.observedChanges, tool.name)
                    .catch(() => {});
                }
                return {
                  ...result,
                  details: { ...(typeof result.details === 'object' ? result.details : {}), ...observation },
                };
              },
            };
          },
        },
      ],
      api: {
        async trimFork(tx, nativeId, inherited) {
          const doc = await tx.doc(TurnChangesDoc, nativeId);
          doc.turns = doc.turns.filter(turn => inherited.has(turn.requestId));
        },
        turns: turnsForConversation,
        readBlob: hash => blobs.get(hash),
        blobs: () => blobs,
        withPathLocks,
        withProjectPathLocks,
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
      }),
    };
  });
}

export default changesModule();
