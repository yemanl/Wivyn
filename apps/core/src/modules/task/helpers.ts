import { applyProjectEdit } from '../../runtime/file-observe.js';
import type { MailboxMessageKind, MailboxMessageRecord, SubagentRecord, WorkspaceReport } from './ledger-schema.js';
import { taskNameOf } from './paths.js';
import {
  remapHostPathToWorkspace,
  type WorkspaceApplyResult,
  type WorkspaceFileEdit,
} from './workspace.js';

export const MAX_REPORT_CHARS = 4_000;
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
 * Renders a single inter-agent message in provider-agnostic plain text (`Message Type / Task name /
 * Sender / Payload`) while callers attach structured internal provenance separately (ADR-0041 / Risk 5).
 */
export function renderInterAgentPlainText(params: {
  readonly kind: MailboxMessageKind;
  readonly taskName: string;
  readonly senderPath: string;
  readonly payload: string;
  readonly maxChars?: number | undefined;
}): string {
  const maxChars = params.maxChars ?? MAX_REPORT_CHARS;
  const header = [
    `Message Type: ${params.kind}`,
    `Task name: ${params.taskName}`,
    `Sender: ${params.senderPath}`,
    'Payload:',
  ].join('\n');
  const body = params.payload.trim() || '(empty)';
  const full = `${header}\n${body}`;
  if (full.length <= maxChars) return full;
  const available = Math.max(16, maxChars - header.length - 4);
  return `${header}\n${body.slice(0, available).trimEnd()}...`;
}

/** Formats the completion/error body for a child turn's `FINAL_ANSWER` mailbox payload. */
export function buildFinalAnswerPayload(params: {
  readonly status: 'completed' | 'errored';
  readonly answer?: string | null | undefined;
  readonly error?: string | null | undefined;
  readonly workspaceReport?: WorkspaceReport | null | undefined;
}): string {
  if (params.status === 'errored') {
    return `Status: errored\nError: ${params.error?.trim() || 'The subagent stopped without an answer.'}`;
  }
  const prose = params.answer?.trim() || 'The subagent finished without an answer.';
  const notes = params.workspaceReport ? formatWorkspaceNotes(params.workspaceReport) : [];
  if (notes.length === 0) return prose;
  return `${prose}\n\n${notes.join('\n\n')}`;
}

/**
 * Renders one or more coalesced mailbox messages into a single bounded plain-text payload
 * for delivery into a parent or child conversation.
 */
export function renderCoalescedMailboxMessages(
  messages: readonly MailboxMessageRecord[],
  maxChars = MAX_REPORT_CHARS,
): string {
  if (messages.length === 0) return '';
  if (messages.length === 1) {
    const msg = messages[0]!;
    const taskName =
      msg.senderPath === '/root' ? taskNameOf(msg.recipientPath) : taskNameOf(msg.senderPath);
    return renderInterAgentPlainText({
      kind: msg.kind,
      taskName,
      senderPath: msg.senderPath,
      payload: msg.body,
      maxChars,
    });
  }

  const perItemBudget = Math.max(300, Math.floor((maxChars - 120) / messages.length));
  const blocks = messages.map(msg => {
    const taskName =
      msg.senderPath === '/root' ? taskNameOf(msg.recipientPath) : taskNameOf(msg.senderPath);
    return renderInterAgentPlainText({
      kind: msg.kind,
      taskName,
      senderPath: msg.senderPath,
      payload: msg.body,
      maxChars: perItemBudget,
    });
  });
  const combined = blocks.join('\n\n---\n\n');
  if (combined.length <= maxChars) return combined;
  return `${combined.slice(0, maxChars - 3).trimEnd()}...`;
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
    notes.push(`[LayerFS merged cleanly]: ${applied.mergedFiles.join(', ')}`);
  }
  if (applied.conflictFiles?.length) {
    const details = applied.conflictDetails?.length
      ? `\n${applied.conflictDetails.join('\n')}`
      : `: ${applied.conflictFiles.join(', ')}`;
    notes.push(`[LayerFS conflicts — NOT written to host, please resolve manually]${details}`);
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
