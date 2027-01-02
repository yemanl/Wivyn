import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { ToolExecutionApi } from '@earendil-works/pi-durable';
import type { ModuleTool } from '../../runtime/module.js';

const STREAM_HASH_THRESHOLD_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_CONVERSATIONS = 256;
const DEFAULT_MAX_PATHS_PER_CONVERSATION = 512;

export type FileReadSnapshot = {
  readonly mtimeMs: number;
  readonly size: number;
  readonly sha256: string;
};

async function hashFileStream(filePath: string): Promise<string> {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', rejectHash);
    stream.on('end', () => resolveHash(hash.digest('hex')));
  });
}

/**
 * Captures the current disk snapshot (`mtimeMs`, `size`, `sha256`) of a regular file,
 * or returns `null` when the file is absent or not a regular file.
 */
export async function captureFileSnapshot(canonicalPath: string): Promise<FileReadSnapshot | null> {
  const info = await stat(canonicalPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  });
  if (!info || !info.isFile()) return null;

  try {
    const sha256 =
      info.size > STREAM_HASH_THRESHOLD_BYTES
        ? await hashFileStream(canonicalPath)
        : createHash('sha256').update(await readFile(canonicalPath)).digest('hex');
    return { mtimeMs: info.mtimeMs, size: info.size, sha256 };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') return null;
    throw error;
  }
}

async function canonicalizeExistingOrParent(absPath: string): Promise<string> {
  const direct = await realpath(absPath).catch(() => null);
  if (direct) return direct;

  let parent = dirname(absPath);
  const tail: string[] = [basename(absPath)];
  while (true) {
    const resolvedParent = await realpath(parent).catch(() => null);
    if (resolvedParent) {
      return join(resolvedParent, ...tail.reverse());
    }
    const nextParent = dirname(parent);
    if (nextParent === parent) return absPath;
    tail.push(basename(parent));
    parent = nextParent;
  }
}

/**
 * Resolves a tool path argument using the active execution environment (honoring `~`, `file://`,
 * and `cwd`) and canonicalizes symlinks so equivalent spellings share one tracker key.
 */
export async function resolveCanonicalToolPath(
  rawPath: string,
  api: ToolExecutionApi,
  context: Parameters<ModuleTool['execute']>[2],
): Promise<string> {
  let absPath: string | undefined;
  if (api.env) {
    const resolved = await api.env.absolutePath(rawPath, context).catch(() => null);
    if (resolved?.ok) absPath = resolved.value;
  }
  if (!absPath) {
    absPath = resolve(api.env?.cwd ?? homedir(), rawPath);
  }
  return canonicalizeExistingOrParent(absPath);
}

/**
 * Bounded per-conversation file read/write snapshot tracker with per-path serialization.
 * Each conversation (root or sibling subagent) maintains its own view of files it has read or written
 * so external modifications or sibling writes trigger a stale-read conflict before overwriting.
 */
export class FileConcurrencyTracker {
  private readonly maxConversations: number;
  private readonly maxPathsPerConversation: number;
  private readonly snapshots = new Map<string, Map<string, FileReadSnapshot>>();
  private readonly pathQueues = new Map<string, Promise<void>>();

  constructor(options: { maxConversations?: number; maxPathsPerConversation?: number } = {}) {
    this.maxConversations = options.maxConversations ?? DEFAULT_MAX_CONVERSATIONS;
    this.maxPathsPerConversation = options.maxPathsPerConversation ?? DEFAULT_MAX_PATHS_PER_CONVERSATION;
  }

  get(conversationId: string, canonicalPath: string): FileReadSnapshot | undefined {
    const perConv = this.snapshots.get(conversationId);
    if (!perConv) return undefined;
    // Refresh conversation recency for LRU eviction.
    this.snapshots.delete(conversationId);
    this.snapshots.set(conversationId, perConv);
    return perConv.get(canonicalPath);
  }

  record(conversationId: string, canonicalPath: string, snapshot: FileReadSnapshot): void {
    let perConv = this.snapshots.get(conversationId);
    if (!perConv) {
      if (this.snapshots.size >= this.maxConversations) {
        const oldestConv = this.snapshots.keys().next().value;
        if (oldestConv !== undefined) this.snapshots.delete(oldestConv);
      }
      perConv = new Map();
      this.snapshots.set(conversationId, perConv);
    } else {
      this.snapshots.delete(conversationId);
      this.snapshots.set(conversationId, perConv);
    }

    if (perConv.has(canonicalPath)) {
      perConv.delete(canonicalPath);
    } else if (perConv.size >= this.maxPathsPerConversation) {
      const oldestPath = perConv.keys().next().value;
      if (oldestPath !== undefined) perConv.delete(oldestPath);
    }
    perConv.set(canonicalPath, snapshot);
  }

  delete(conversationId: string, canonicalPath: string): void {
    const perConv = this.snapshots.get(conversationId);
    if (!perConv) return;
    perConv.delete(canonicalPath);
    if (perConv.size === 0) this.snapshots.delete(conversationId);
  }

  async withPathLock<T>(canonicalPath: string, operation: () => Promise<T>): Promise<T> {
    return this.withPathLocks([canonicalPath], operation);
  }

  /** Acquires sorted per-path mutexes across all target files so multi-file operations never deadlock. */
  async withPathLocks<T>(canonicalPaths: readonly string[], operation: () => Promise<T>): Promise<T> {
    const ordered = [...new Set(canonicalPaths)].sort();
    if (ordered.length === 0) return operation();

    const releases: Array<() => void> = [];
    for (const pathKey of ordered) {
      const prev = this.pathQueues.get(pathKey);
      let release!: () => void;
      const gate = new Promise<void>(resolveLock => {
        release = resolveLock;
      });
      const current = prev ? prev.then(() => gate) : gate;
      this.pathQueues.set(pathKey, current);
      if (prev) await prev;
      releases.push(() => {
        release();
        if (this.pathQueues.get(pathKey) === current) {
          this.pathQueues.delete(pathKey);
        }
      });
    }

    try {
      return await operation();
    } finally {
      for (const release of releases.reverse()) release();
    }
  }
}

export type StaleReadConflict = {
  readonly isError: true;
  readonly output: Array<{ readonly type: 'text'; readonly text: string }>;
  readonly details: {
    readonly code: 'stale_read';
    readonly reason: 'deleted' | 'modified';
    readonly path: string;
  };
};

/**
 * Checks whether `canonicalPath` on disk still matches `convId`'s last recorded snapshot.
 * Returns a structured stale-read conflict error when the file was modified or deleted since
 * it was last read/written by this conversation, or `null` when safe to proceed.
 */
export async function checkStaleRead(
  tracker: FileConcurrencyTracker,
  convId: string,
  canonicalPath: string,
  displayPath: string,
  toolName: string,
): Promise<StaleReadConflict | null> {
  const recorded = tracker.get(convId, canonicalPath);
  if (!recorded) return null;

  const current = await captureFileSnapshot(canonicalPath).catch(() => null);
  if (!current) {
    return {
      isError: true,
      output: [
        {
          type: 'text',
          text:
            `Stale read conflict for "${displayPath}": the file was removed on disk since it was last read or written. ` +
            `Inspect the current state with \`read\` before calling \`${toolName}\` again.`,
        },
      ],
      details: {
        code: 'stale_read',
        reason: 'deleted',
        path: displayPath,
      },
    };
  }
  if (current.size !== recorded.size || current.sha256 !== recorded.sha256) {
    const detail = current.mtimeMs !== recorded.mtimeMs ? 'mtime and content changed' : 'content changed';
    return {
      isError: true,
      output: [
        {
          type: 'text',
          text:
            `Stale read conflict for "${displayPath}": the file on disk has been modified since it was last read or written ` +
            `(${detail}, likely by an external edit or another agent). ` +
            `Call \`read\` to inspect the latest contents before calling \`${toolName}\` again.`,
        },
      ],
      details: {
        code: 'stale_read',
        reason: 'modified',
        path: displayPath,
      },
    };
  }
  return null;
}

function extractToolPath(args: unknown): string | undefined {
  if (!args || typeof args !== 'object') return undefined;
  const raw = (args as { path?: unknown }).path;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw : undefined;
}

/**
 * Wraps `read` to record the file's `(mtimeMs, size, sha256)` snapshot for the calling conversation.
 * Captures the snapshot before executing `read` so any concurrent write that lands between read and
 * a subsequent edit is conservatively caught rather than silently accepted.
 */
export function wrapReadWithSnapshot(tool: ModuleTool, tracker: FileConcurrencyTracker): ModuleTool {
  return {
    ...tool,
    async execute(args, api, context) {
      const rawPath = extractToolPath(args);
      if (!rawPath) return tool.execute(args, api, context);

      const convId = String(api.conversationId);
      const canonicalPath = await resolveCanonicalToolPath(rawPath, api, context).catch(() => null);
      const beforeSnap = canonicalPath ? await captureFileSnapshot(canonicalPath).catch(() => null) : null;

      let result: Awaited<ReturnType<ModuleTool['execute']>>;
      try {
        result = await tool.execute(args, api, context);
      } catch (error) {
        // Pi Durable's `read` throws on ENOENT; if the file disappeared externally and the caller
        // re-read to observe its absence, clear any stale entry so `write` can recreate it.
        if (canonicalPath && beforeSnap === null) {
          tracker.delete(convId, canonicalPath);
        }
        throw error;
      }
      if (result.kind === 'sleep' || result.kind === 'wait') return result;

      if (result.isError) {
        if (canonicalPath && beforeSnap === null) {
          tracker.delete(convId, canonicalPath);
        }
        return result;
      }

      if (canonicalPath) {
        const snap = beforeSnap ?? (await captureFileSnapshot(canonicalPath).catch(() => null));
        if (snap) {
          tracker.record(convId, canonicalPath, snap);
        }
      }
      return result;
    },
  };
}

/**
 * Wraps `write` and `edit` with optimistic concurrency (stale-read) checking against the calling
 * conversation's last recorded snapshot for the target file.
 * - New files and files not yet read by this conversation remain writable.
 * - Legitimate sequential writes/edits by the same conversation update its snapshot atomically.
 * - External modifications, sibling subagent writes, or deletions since the last read/write fail
 *   with a clear stale-read conflict error instructing the caller to re-read first.
 */
export function wrapFileWriteWithStaleCheck(tool: ModuleTool, tracker: FileConcurrencyTracker): ModuleTool {
  return {
    ...tool,
    async execute(args, api, context) {
      const rawPath = extractToolPath(args);
      if (!rawPath) return tool.execute(args, api, context);

      const convId = String(api.conversationId);
      const canonicalPath = await resolveCanonicalToolPath(rawPath, api, context).catch(() => null);
      if (!canonicalPath) return tool.execute(args, api, context);

      return tracker.withPathLock(canonicalPath, async () => {
        const conflict = await checkStaleRead(tracker, convId, canonicalPath, rawPath, tool.name);
        if (conflict) return conflict;

        const result = await tool.execute(args, api, context);
        if (result.kind === 'sleep' || result.kind === 'wait' || result.isError) return result;

        // Refresh this conversation's snapshot after its own successful write/edit so sequential
        // edits by the same agent succeed while other conversations' snapshots become stale.
        const postPath = await resolveCanonicalToolPath(rawPath, api, context).catch(() => canonicalPath);
        const afterSnap = await captureFileSnapshot(postPath).catch(() => null);
        if (afterSnap) {
          tracker.record(convId, postPath, afterSnap);
          if (postPath !== canonicalPath) {
            tracker.record(convId, canonicalPath, afterSnap);
          }
        }
        return result;
      });
    },
  };
}
