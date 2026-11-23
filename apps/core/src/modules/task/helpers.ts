import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { TaskDetailsSchema, type TaskKind } from '@wivyn/protocol';
import {
  remapHostPathToWorkspace,
  type WorkspaceApplyResult,
  type WorkspaceFileEdit,
} from './workspace.js';

export type ChildOutcome = {
  conversationId: string;
  kind: TaskKind;
  description: string;
  changedFiles?: string[];
  mergedFiles?: string[];
  conflictFiles?: string[];
  stagedBranch?: string;
  text?: string;
  suffixReport?: string;
  error?: string;
};

export async function applyEditsDirectly(
  projectCwd: string,
  edits: readonly WorkspaceFileEdit[],
): Promise<void> {
  for (const edit of edits) {
    const target = join(projectCwd, edit.relPath);
    if (edit.action === 'delete') {
      await rm(target, { force: true });
      continue;
    }
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, edit.content, { mode: edit.mode || 0o644 });
    if (edit.mode) await chmod(target, edit.mode).catch(() => {});
  }
}

export function buildTaskDetailsPayload(isBatch: boolean, childStates: readonly ChildOutcome[]) {
  if (!isBatch) {
    const single = childStates[0]!;
    return TaskDetailsSchema.parse({
      conversationId: single.conversationId,
      kind: single.kind,
      ...(single.changedFiles?.length ? { changedFiles: single.changedFiles } : {}),
      ...(single.mergedFiles?.length ? { mergedFiles: single.mergedFiles } : {}),
      ...(single.conflictFiles?.length ? { conflictFiles: single.conflictFiles } : {}),
      ...(single.stagedBranch ? { stagedBranch: single.stagedBranch } : {}),
    });
  }
  const allChanged = [...new Set(childStates.flatMap(c => c.changedFiles ?? []))];
  const allMerged = [...new Set(childStates.flatMap(c => c.mergedFiles ?? []))];
  const allConflicts = [...new Set(childStates.flatMap(c => c.conflictFiles ?? []))];
  return TaskDetailsSchema.parse({
    ...(childStates[0] ? { conversationId: childStates[0].conversationId } : {}),
    ...(allChanged.length ? { changedFiles: allChanged } : {}),
    ...(allMerged.length ? { mergedFiles: allMerged } : {}),
    ...(allConflicts.length ? { conflictFiles: allConflicts } : {}),
    tasks: childStates.map(c => ({
      conversationId: c.conversationId,
      kind: c.kind,
      description: c.description,
      ...(c.changedFiles?.length ? { changedFiles: c.changedFiles } : {}),
      ...(c.mergedFiles?.length ? { mergedFiles: c.mergedFiles } : {}),
      ...(c.conflictFiles?.length ? { conflictFiles: c.conflictFiles } : {}),
      ...(c.stagedBranch ? { stagedBranch: c.stagedBranch } : {}),
      ...(c.error ? { error: c.error } : {}),
    })),
  });
}

export function formatWorkspaceNotes(applied: WorkspaceApplyResult): string[] {
  const notes: string[] = [];
  if (applied.stagedBranch) {
    notes.push(
      `[LayerFS dry_run — staged on branch \`${applied.stagedBranch}\`, NOT written to host]\n` +
        `${applied.stagedPreview ?? ''}\n` +
        `To apply: task({ action: "apply", branch: "${applied.stagedBranch}" }) | To discard: task({ action: "discard", branch: "${applied.stagedBranch}" })`,
    );
  }
  if (applied.mergedFiles.length) {
    notes.push(`[LayerFS 3-way auto-merged cleanly]: ${applied.mergedFiles.join(', ')}`);
  }
  if (applied.conflictFiles.length) {
    notes.push(
      `[LayerFS merge conflicts — NOT written to host, please resolve manually]\n${applied.conflictDetails.join('\n')}`,
    );
  }
  return notes;
}

export function remapSubagentToolArgs(
  args: unknown,
  mount: { projectCwd: string; mountPath: string } | undefined,
): unknown {
  if (!mount || !args || typeof args !== 'object' || Array.isArray(args)) return args;
  const obj = args as Record<string, unknown>;
  const remapped: Record<string, unknown> = { ...obj };
  let changed = false;
  for (const key of ['path', 'cwd'] as const) {
    if (typeof obj[key] === 'string') {
      const next = remapHostPathToWorkspace(obj[key], mount.projectCwd, mount.mountPath);
      if (next !== obj[key]) {
        remapped[key] = next;
        changed = true;
      }
    }
  }
  return changed ? remapped : args;
}
