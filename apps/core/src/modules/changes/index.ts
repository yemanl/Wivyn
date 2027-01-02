import { ToolTask, type ConversationId, type Tx } from '@earendil-works/pi-durable';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { CHANGES_LIMITS, changes as contract, serve, SUBAGENT_TOOLS, TurnChangesSummarySchema, type TurnChangesSummary } from '@wivyn/protocol';
import { extractFileToolPaths } from '../../runtime/apply-patch-paths.js';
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
  /** Collects unreferenced blobs across all conversations. */
  gcBlobs(): Promise<number>;
};

export type ReferencedBlobsContributor = () => Iterable<string> | Promise<Iterable<string>>;

declare module '../../runtime/module.js' {
  interface ModuleApis { changes: ChangesApi }
  interface ContributionPoints { 'changes.referencedBlobs': ReferencedBlobsContributor }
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
      const listed = await conversations().workspaces({ includeChildren: true });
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
      for (const collect of ctx.contributions('changes.referencedBlobs')) {
        for (const hash of await collect()) {
          refs.add(hash);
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
      const turn = await conversations().activeTurnOf(nativeConversationId, { workspace: true });
      let rootConversationId = turn?.rootConversationId;
      let requestId = turn?.rootRequestId;
      if (!requestId && turn?.rootConversationId !== turn?.childConversationId && ctx.has('task')) {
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
          const rawPaths = extractFileToolPaths(tool.name, args);
          if (rawPaths.length === 0) {
            return tool.execute(args, call, callCtx);
          }

          const turn = await conversations().activeTurnOf(call.conversationId, { workspace: true });
          if (!turn?.rootRequestId) {
            return tool.execute(args, call, callCtx);
          }

          const baseCwd = call.env?.cwd ?? homedir();
          const resolvedTargets = await Promise.all(
            rawPaths.map(rawPath => resolveObservedTargetPath(rawPath, baseCwd)),
          );
          const uniqueTargets = new Map<string, (typeof resolvedTargets)[number]>();
          for (const target of resolvedTargets) {
            if (!uniqueTargets.has(target.path)) uniqueTargets.set(target.path, target);
          }
          const targets = [...uniqueTargets.values()];
          const targetPaths = targets.map(t => t.path);

          return withPathLocks(targetPaths, async () => {
            const rootHandle = await conversations().resolve(turn.rootConversationId);
            const rootList = await conversations().workspaces({ includeChildren: true });
            const projectCwd = rootList.find(c => c.conversationId === turn.rootConversationId)?.project?.cwd ?? null;
            const requestId = turn.rootRequestId!;
            const bgRunning = ctx.has('processes') ? ctx.use('processes').hasRunning(turn.rootConversationId) : false;

            const existingDoc = await ctx.harness().snapshot(TurnChangesDoc, rootHandle.id, context);
            const existingTurn = existingDoc?.turns.find(t => t.requestId === requestId);
            let turnUsedBytes = existingTurn?.turnBlobBytes ?? 0;

            const newBaselines: Array<{ path: string; baseline: ObservedFileState; addedBlobBytes: number }> = [];
            const baselineBytesByPath = new Map<string, Buffer | undefined>();

            for (const resolvedTarget of targets) {
              const targetPath = resolvedTarget.path;
              const existingFile = existingTurn?.files.find(f => f.path === targetPath);

              if (!existingFile) {
                if (resolvedTarget.forbiddenReason) {
                  newBaselines.push({
                    path: targetPath,
                    baseline: { kind: 'untrackable', reason: resolvedTarget.forbiddenReason },
                    addedBlobBytes: 0,
                  });
                } else {
                  const inspected = await inspectFileState(targetPath, blobs, { storeBlob: true, turnUsedBytes });
                  turnUsedBytes += inspected.addedBlobBytes;
                  newBaselines.push({
                    path: targetPath,
                    baseline: inspected.state,
                    addedBlobBytes: inspected.addedBlobBytes,
                  });
                  baselineBytesByPath.set(targetPath, inspected.bytes);
                }
              } else if (existingFile.baseline.kind === 'file' && existingFile.baseline.blobHash) {
                baselineBytesByPath.set(
                  targetPath,
                  (await blobs.get(existingFile.baseline.blobHash)) ?? undefined,
                );
              }
            }

            // Commit baselines BEFORE executing the tool so even an interrupted/crashed write has its baselines recorded!
            if (newBaselines.length > 0) {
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
                  for (const item of newBaselines) {
                    if (!turnEntry.files.some(f => f.path === item.path)) {
                      turnEntry.turnBlobBytes += item.addedBlobBytes;
                      turnEntry.files.push({
                        path: item.path,
                        displayPath: displayRelativePath(item.path, projectCwd),
                        baseline: structuredClone(item.baseline),
                        postState: structuredClone(item.baseline),
                        viaSubagent: Boolean(turn.childConversationId),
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
            }

            try {
              return await tool.execute(args, call, callCtx);
            } finally {
              // Always record actual post-state on disk after the tool settles (success or error).
              const postResults = await Promise.all(
                targets.map(async resolvedTarget => {
                  const postInspected = resolvedTarget.forbiddenReason
                    ? {
                        state: { kind: 'untrackable', reason: resolvedTarget.forbiddenReason } as ObservedFileState,
                        bytes: undefined,
                      }
                    : await inspectFileState(resolvedTarget.path, blobs, { storeBlob: false });
                  const lineDelta = countLineChanges(
                    baselineBytesByPath.get(resolvedTarget.path),
                    postInspected.bytes,
                  );
                  return { path: resolvedTarget.path, state: postInspected.state, lineDelta };
                }),
              );

              let evicted = false;
              await serializeDocWrite(() =>
                rootHandle.commit(async tx => {
                  const doc = await tx.doc(TurnChangesDoc, rootHandle.id);
                  const turnEntry = doc.turns.find(t => t.requestId === requestId);
                  for (const post of postResults) {
                    const fileEntry = turnEntry?.files.find(f => f.path === post.path);
                    if (fileEntry) {
                      fileEntry.postState = post.state;
                      fileEntry.addedLines = post.lineDelta.addedLines;
                      fileEntry.removedLines = post.lineDelta.removedLines;
                      if (turn.childConversationId) fileEntry.viaSubagent = true;
                    }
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
