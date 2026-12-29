import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { SubagentRecord, WorkspaceReport } from './ledger.js';
import {
  remapHostPathToWorkspace,
  type WorkspaceApplyResult,
  type WorkspaceFileEdit,
} from './workspace.js';

const MAX_REPORT_CHARS = 4_000;
const MAX_SUMMARY_CHARS = 3_500;

export function boundSummary(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_SUMMARY_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_SUMMARY_CHARS - 3).trimEnd()}...`;
}

export function reportStatusFor(status: SubagentRecord['status']): 'finished' | 'failed' {
  return status === 'completed' ? 'finished' : 'failed';
}

/** Deterministic report rendered strictly from persisted row fields, capped at 4,000 characters. */
export function renderSubagentReport(row: SubagentRecord): string {
  const reportStatus = reportStatusFor(row.status);
  const label = row.nickname ? `${row.nickname} · ${row.description}` : row.description;
  const header = `[Subagent ${reportStatus} · ${row.id} · ${label}]`;
  const meta = `Source: background task report (not from the owner)\nRole: ${row.role}`;
  const body =
    row.status === 'completed'
      ? row.resultSummary?.trim() || 'The subagent finished without an answer.'
      : `Error: ${row.error?.trim() || 'The subagent stopped without an answer.'}`;
  const full = `${header}\n${meta}\n\n${body}`.trim();
  if (full.length <= MAX_REPORT_CHARS) return full;
  return `${full.slice(0, MAX_REPORT_CHARS - 3).trimEnd()}...`;
}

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

export function formatWorkspaceNotes(applied: WorkspaceApplyResult | WorkspaceReport): string[] {
  const notes: string[] = [];
  if (applied.stagedBranch) {
    notes.push(
      `[LayerFS dry_run — staged on branch \`${applied.stagedBranch}\`, NOT written to host]\n` +
        `${applied.stagedPreview ?? ''}\n` +
        `To apply: agent_branch({ action: "apply", branch: "${applied.stagedBranch}" }) | ` +
        `To discard: agent_branch({ action: "discard", branch: "${applied.stagedBranch}" })`,
    );
  }
  if (applied.mergedFiles?.length) {
    notes.push(`[LayerFS 3-way auto-merged cleanly]: ${applied.mergedFiles.join(', ')}`);
  }
  if (applied.conflictFiles?.length) {
    const details = applied.conflictDetails?.length
      ? `\n${applied.conflictDetails.join('\n')}`
      : `: ${applied.conflictFiles.join(', ')}`;
    notes.push(`[LayerFS merge conflicts — NOT written to host, please resolve manually]${details}`);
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
