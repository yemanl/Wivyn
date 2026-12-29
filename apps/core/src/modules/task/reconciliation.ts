import { createHash } from 'node:crypto';
import { readProjectFile } from '../../runtime/file-observe.js';
import { isTextBuffer, threeWayMerge } from './merge.js';
import { collectFilesRecursively, isIgnoredWorkspacePath, type WorkspaceFileEdit } from './stage-sync.js';

const MAX_INLINE_BASELINE_BYTES = 2 * 1024 * 1024; // 2 MiB per file inline; larger files store sha256 + size

export type BaselineSnapshot =
  | { readonly kind: 'absent' }
  | { readonly kind: 'file'; readonly mode?: number | undefined; readonly content: Buffer }
  | {
      readonly kind: 'large';
      readonly mode?: number | undefined;
      readonly sha256: string;
      readonly size: number;
    };

export type SerializedWorkspaceFileEdit =
  | {
      readonly relPath: string;
      readonly action: 'write';
      readonly contentBase64: string;
      readonly mode: number;
    }
  | { readonly relPath: string; readonly action: 'delete' };

export type SerializedBaselineSnapshot =
  | { readonly kind: 'absent' }
  | { readonly kind: 'file'; readonly mode?: number | undefined; readonly contentBase64: string }
  | {
      readonly kind: 'large';
      readonly mode?: number | undefined;
      readonly sha256: string;
      readonly size: number;
    };

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

export function snapshotFromBuffer(buf: Buffer | null, mode?: number): BaselineSnapshot {
  if (buf === null) return { kind: 'absent' };
  if (buf.length <= MAX_INLINE_BASELINE_BYTES) {
    return { kind: 'file', mode, content: Buffer.from(buf) };
  }
  return { kind: 'large', mode, sha256: sha256Hex(buf), size: buf.length };
}

export function serializeEdits(edits: readonly WorkspaceFileEdit[]): SerializedWorkspaceFileEdit[] {
  return edits.map(edit =>
    edit.action === 'delete'
      ? { relPath: edit.relPath, action: 'delete' }
      : {
          relPath: edit.relPath,
          action: 'write',
          contentBase64: edit.content.toString('base64'),
          mode: edit.mode,
        },
  );
}

export function deserializeEdits(raw: readonly SerializedWorkspaceFileEdit[]): WorkspaceFileEdit[] {
  return raw.map(item =>
    item.action === 'delete'
      ? { relPath: item.relPath, action: 'delete' }
      : {
          relPath: item.relPath,
          action: 'write',
          content: Buffer.from(item.contentBase64, 'base64'),
          mode: item.mode,
        },
  );
}

export function serializeBaselines(
  baselines: ReadonlyMap<string, BaselineSnapshot>,
  relPaths?: readonly string[],
): Record<string, SerializedBaselineSnapshot> {
  const out: Record<string, SerializedBaselineSnapshot> = Object.create(null);
  const keys = relPaths ?? [...baselines.keys()];
  for (const relPath of keys) {
    const snap = baselines.get(relPath) ?? { kind: 'absent' };
    if (snap.kind === 'absent') {
      out[relPath] = { kind: 'absent' };
    } else if (snap.kind === 'file') {
      out[relPath] = { kind: 'file', mode: snap.mode, contentBase64: snap.content.toString('base64') };
    } else {
      out[relPath] = { kind: 'large', mode: snap.mode, sha256: snap.sha256, size: snap.size };
    }
  }
  return out;
}

export function deserializeBaselines(
  raw: Record<string, SerializedBaselineSnapshot>,
): Map<string, BaselineSnapshot> {
  const map = new Map<string, BaselineSnapshot>();
  for (const [relPath, item] of Object.entries(raw)) {
    if (item.kind === 'absent') {
      map.set(relPath, { kind: 'absent' });
    } else if (item.kind === 'file') {
      map.set(relPath, { kind: 'file', mode: item.mode, content: Buffer.from(item.contentBase64, 'base64') });
    } else {
      map.set(relPath, { kind: 'large', mode: item.mode, sha256: item.sha256, size: item.size });
    }
  }
  return map;
}

/** Captures the regular-file baseline of a directory (e.g. a newly mounted workspace) before edits begin. */
export async function captureDirectoryBaselines(rootDir: string): Promise<Map<string, BaselineSnapshot>> {
  const relFiles: string[] = [];
  await collectFilesRecursively(rootDir, rootDir, relFiles);
  const baselines = new Map<string, BaselineSnapshot>();
  for (const relPath of relFiles) {
    if (isIgnoredWorkspacePath(relPath)) continue;
    const file = await readProjectFile(rootDir, relPath);
    if (file) baselines.set(relPath, snapshotFromBuffer(file.content, file.mode));
  }
  return baselines;
}

function formatHostConflict(edit: WorkspaceFileEdit, reason: string, branchLabel: string): string {
  if (edit.action === 'delete') {
    return `- ${edit.relPath} (${reason}): "${branchLabel}" attempted to delete file.`;
  }
  if (!isTextBuffer(edit.content)) {
    return `- ${edit.relPath} (${reason}): "${branchLabel}" wrote ${edit.content.length} bytes.`;
  }
  const preview = edit.content.toString('utf8').slice(0, 2000);
  const truncated = edit.content.length > 2000 ? '\n...(truncated)' : '';
  return `- ${edit.relPath} (${reason}):\n\`\`\`\n${preview}${truncated}\n\`\`\``;
}

function hostMatchesBaseline(hostBuf: Buffer | null, base: BaselineSnapshot): boolean {
  if (base.kind === 'absent') return hostBuf === null;
  if (hostBuf === null) return false;
  if (base.kind === 'file') return hostBuf.equals(base.content);
  return hostBuf.length === base.size && sha256Hex(hostBuf) === base.sha256;
}

/**
 * Three-way reconciliation comparing each edit's actual fork/checkpoint baseline (`baselines`),
 * fresh host content on disk (`projectCwd`), and the incoming worker edit.
 *
 * Must be executed under canonical per-path locks covering `sortedEdits` so host writes and rewinds
 * cannot interleave between reading the host and applying `cleanEdits`.
 */
export async function reconcileEditsAgainstHost(
  sortedEdits: readonly WorkspaceFileEdit[],
  baselines: ReadonlyMap<string, BaselineSnapshot>,
  projectCwd: string,
  branchLabel: string,
): Promise<{
  cleanEdits: WorkspaceFileEdit[];
  mergedFiles: string[];
  conflictFiles: string[];
  conflictDetails: string[];
  nextBaselines: Map<string, BaselineSnapshot>;
  workspaceSyncEdits: WorkspaceFileEdit[];
}> {
  const cleanEdits: WorkspaceFileEdit[] = [];
  const mergedFiles: string[] = [];
  const conflictFiles: string[] = [];
  const conflictDetails: string[] = [];
  const nextBaselines = new Map<string, BaselineSnapshot>();
  const workspaceSyncEdits: WorkspaceFileEdit[] = [];

  for (const incoming of sortedEdits) {
    let edit = incoming;
    const base = baselines.get(edit.relPath) ?? { kind: 'absent' };
    const host = await readProjectFile(projectCwd, edit.relPath);
    const hostBuf = host?.content ?? null;
    if (host && base.kind !== 'absent' && host.mode !== base.mode) {
      if (
        (edit.action === 'delete' && base.mode !== undefined) ||
        (edit.action === 'write' &&
          base.mode !== undefined &&
          edit.mode !== base.mode &&
          edit.mode !== host.mode)
      ) {
        conflictFiles.push(edit.relPath);
        conflictDetails.push(formatHostConflict(edit, 'divergent permission changes', branchLabel));
        continue;
      }
      if (edit.action === 'write' && edit.mode !== host.mode) {
        edit = { ...edit, mode: host.mode };
      }
    }

    // Case 1: Host has NOT changed since the worker's fork/checkpoint baseline -> clean apply!
    if (hostMatchesBaseline(hostBuf, base)) {
      if (edit !== incoming) workspaceSyncEdits.push(edit);
      cleanEdits.push(edit);
      nextBaselines.set(
        edit.relPath,
        edit.action === 'write' ? snapshotFromBuffer(edit.content, edit.mode) : { kind: 'absent' },
      );
      continue;
    }

    // Case 2: Host already matches the incoming edit byte-for-byte -> clean no-op!
    if (edit.action === 'write' && hostBuf !== null && edit.content.equals(hostBuf)) {
      if (base.kind === 'absent' && host?.mode !== edit.mode) {
        conflictFiles.push(edit.relPath);
        conflictDetails.push(formatHostConflict(edit, 'divergent file creation modes', branchLabel));
        continue;
      }
      if (edit !== incoming) workspaceSyncEdits.push(edit);
      if (host?.mode !== edit.mode) cleanEdits.push(edit);
      nextBaselines.set(edit.relPath, snapshotFromBuffer(hostBuf, edit.mode));
      continue;
    }
    if (edit.action === 'delete' && hostBuf === null) {
      nextBaselines.set(edit.relPath, { kind: 'absent' });
      continue;
    }

    // Case 3: Host diverged from baseline -> attempt line-level 3-way merge when base, host, and incoming are text.
    const canThreeWayMerge =
      edit.action === 'write' &&
      base.kind === 'file' &&
      hostBuf !== null &&
      isTextBuffer(base.content) &&
      isTextBuffer(hostBuf) &&
      isTextBuffer(edit.content);

    if (canThreeWayMerge && edit.action === 'write') {
      const mergeRes = threeWayMerge(
        base.content.toString('utf8'),
        hostBuf.toString('utf8'),
        edit.content.toString('utf8'),
        'host',
        branchLabel,
      );
      if (mergeRes.ok) {
        const mergedBuf = Buffer.from(mergeRes.merged, 'utf8');
        const mergedEdit: WorkspaceFileEdit = {
          relPath: edit.relPath,
          action: 'write',
          content: mergedBuf,
          mode: edit.mode,
        };
        cleanEdits.push(mergedEdit);
        mergedFiles.push(edit.relPath);
        nextBaselines.set(edit.relPath, snapshotFromBuffer(mergedBuf, edit.mode));
        workspaceSyncEdits.push(mergedEdit);
        continue;
      }
      conflictFiles.push(edit.relPath);
      conflictDetails.push(
        `- ${edit.relPath} (3-way conflict with newer host changes vs "${branchLabel}"):\n\`\`\`diff\n${mergeRes.conflictPreview}\n\`\`\``,
      );
      continue;
    }

    // Case 4: Unmergeable divergence (delete vs modify, both created differently, binary conflict, or large file).
    const reason =
      base.kind === 'absent' && hostBuf !== null
        ? 'conflict: file was also created on host'
        : hostBuf === null
          ? 'conflict: file was deleted on host'
          : edit.action === 'delete'
            ? 'conflict: file was modified on host before delete'
            : 'binary/large conflict with newer host changes';
    conflictFiles.push(edit.relPath);
    conflictDetails.push(formatHostConflict(edit, reason, branchLabel));
  }

  return {
    cleanEdits,
    mergedFiles,
    conflictFiles,
    conflictDetails,
    nextBaselines,
    workspaceSyncEdits,
  };
}
