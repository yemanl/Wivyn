import { applyProjectEdit } from '../../runtime/file-observe.js';
import type { AgentRole } from '@wivyn/protocol';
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

/**
 * Deterministically renders a bounded (<= 4,000 char) background task report payload.
 * Reserve branch identity and file counts when detailed workspace notes exceed the limit.
 */
export function renderSubagentReportMessage(params: {
  readonly id: string;
  readonly status: 'completed' | 'errored';
  readonly role: AgentRole;
  readonly nickname: string | null;
  readonly description: string;
  readonly answer?: string | null | undefined;
  readonly error?: string | null | undefined;
  readonly workspaceReport?: WorkspaceReport | null | undefined;
}): string {
  const reportStatus = params.status === 'completed' ? 'finished' : 'failed';
  const label = params.nickname ? `${params.nickname} · ${params.description}` : params.description;
  const header = `[Subagent ${reportStatus} · ${params.id} · ${label.slice(0, 400)}]`;
  const meta = `Source: background task report (not from the owner)\nRole: ${params.role}`;
  const prefix = `${header}\n${meta}\n\n`;

  if (params.status === 'errored') {
    const body = `Error: ${params.error?.trim() || 'The subagent stopped without an answer.'}`;
    const full = `${prefix}${body}`.trim();
    if (full.length <= MAX_REPORT_CHARS) return full;
    return `${full.slice(0, MAX_REPORT_CHARS - 3).trimEnd()}...`;
  }

  const prose = params.answer?.trim() || 'The subagent finished without an answer.';
  const notes = params.workspaceReport ? formatWorkspaceNotes(params.workspaceReport) : [];
  const notesBlock = notes.length > 0 ? `\n\n${notes.join('\n\n')}` : '';
  const full = `${prefix}${prose}${notesBlock}`.trim();
  if (full.length <= MAX_REPORT_CHARS) return full;

  const ws = params.workspaceReport;
  const summary = ws ? [
    ws.stagedBranch ? 'Staged branch: ' + ws.stagedBranch : '',
    'Changed: ' + (ws.changedFiles?.length ?? 0) + ', merged: ' + (ws.mergedFiles?.length ?? 0) + ', conflicts: ' + (ws.conflictFiles?.length ?? 0),
    ws.conflictFiles?.join(', ').slice(0, 400),
    ws.conflictDetails?.join('\n').slice(0, 700),
    ws.stagedPreview?.slice(0, 800),
  ].filter(Boolean).join('\n') : '';
  const suffix = summary ? '\n\n' + summary : '';
  const limit = MAX_REPORT_CHARS - prefix.length - suffix.length;
  return prefix + (prose.length > limit ? prose.slice(0, limit - 3) + '...' : prose) + suffix;
}

/** Deterministic report rendered strictly from persisted row fields, capped at 4,000 characters. */
export function renderSubagentReport(row: SubagentRecord): string {
  return renderSubagentReportMessage({
    id: row.id,
    status: row.status === 'completed' ? 'completed' : 'errored',
    role: row.role,
    nickname: row.nickname,
    description: row.description,
    answer: row.lastAgentMessage ?? row.resultSummary,
    error: row.error,
    workspaceReport: row.workspaceReport,
  });
}

export async function applyEditsDirectly(
  projectCwd: string,
  edits: readonly WorkspaceFileEdit[],
): Promise<void> {
  for (const edit of edits) {
    await applyProjectEdit(projectCwd, edit);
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
