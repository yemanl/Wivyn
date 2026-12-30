import { applyProjectEdit } from '../../runtime/file-observe.js';
import type { MailboxMessageKind, MailboxMessageRecord, SubagentRecord, WorkspaceReport } from './ledger-schema.js';
import { taskNameOf } from './paths.js';
import {
  remapHostPathToWorkspace,
  type WorkspaceApplyResult,
  type WorkspaceFileEdit,
} from './workspace.js';

export const MAX_REPORT_CHARS = 4_000;
export const MAX_MAILBOX_BATCH_CHARS = 12_000;
const MAX_SUMMARY_CHARS = 3_500;
const MESSAGE_SEPARATOR = '\n\n---\n\n';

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
 * Preserves full accepted instructions (never truncates unless `maxChars` is explicitly passed).
 */
export function renderInterAgentPlainText(params: {
  readonly kind: MailboxMessageKind;
  readonly taskName: string;
  readonly senderPath: string;
  readonly payload: string;
  readonly maxChars?: number | undefined;
}): string {
  const header = [
    `Message Type: ${params.kind}`,
    `Task name: ${params.taskName}`,
    `Sender: ${params.senderPath}`,
    'Payload:',
  ].join('\n');
  const body = params.payload.trim() || '(empty)';
  const full = `${header}\n${body}`;
  if (params.maxChars === undefined || full.length <= params.maxChars) return full;
  const available = Math.max(16, params.maxChars - header.length - 4);
  return `${header}\n${body.slice(0, available).trimEnd()}...`;
}

/** Formats the completion/error body for a child turn's `FINAL_ANSWER` mailbox payload, preserving structured branch/conflict/error metadata. */
export function buildFinalAnswerPayload(params: {
  readonly status: 'completed' | 'errored';
  readonly answer?: string | null | undefined;
  readonly error?: string | null | undefined;
  readonly workspaceReport?: WorkspaceReport | null | undefined;
}): string {
  if (params.status === 'errored') {
    const errText = params.error?.trim() || 'The subagent stopped without an answer.';
    return `Status: errored\nError: ${errText}`;
  }
  const rawProse = params.answer?.trim() || 'The subagent finished without an answer.';
  const notes = params.workspaceReport ? formatWorkspaceNotes(params.workspaceReport) : [];
  if (notes.length === 0) {
    if (rawProse.length <= MAX_REPORT_CHARS) return rawProse;
    return `${rawProse.slice(0, MAX_REPORT_CHARS - 3).trimEnd()}...`;
  }
  const notesText = notes.join('\n\n');
  // Preserve structured LayerFS branch/conflict notes in full; bound prose so total fits cleanly.
  const proseBudget = Math.max(400, MAX_REPORT_CHARS - notesText.length - 120);
  const prose =
    rawProse.length <= proseBudget ? rawProse : `${rawProse.slice(0, proseBudget - 3).trimEnd()}...`;
  return `${prose}\n\n${notesText}`;
}

export function renderSingleMailboxMessage(msg: MailboxMessageRecord): string {
  const taskName =
    msg.senderPath === '/root' ? taskNameOf(msg.recipientPath) : taskNameOf(msg.senderPath);
  return renderInterAgentPlainText({
    kind: msg.kind,
    taskName,
    senderPath: msg.senderPath,
    payload: msg.body,
  });
}

/**
 * Partitions mailbox messages into one or more complete, independently acknowledgeable delivery
 * batches so no accepted instruction, trailing message, or structured branch/error note is silently
 * truncated or dropped (M4).
 */
export function partitionMailboxMessagesForDelivery(
  messages: readonly MailboxMessageRecord[],
  maxBatchChars = MAX_MAILBOX_BATCH_CHARS,
): Array<{ readonly messages: MailboxMessageRecord[]; readonly rendered: string }> {
  if (messages.length === 0) return [];
  const chunks: Array<{ messages: MailboxMessageRecord[]; rendered: string }> = [];
  let currentMessages: MailboxMessageRecord[] = [];
  let currentRendered = '';

  for (const msg of messages) {
    const block = renderSingleMailboxMessage(msg);
    if (currentMessages.length === 0) {
      currentMessages = [msg];
      currentRendered = block;
      continue;
    }
    const candidate = `${currentRendered}${MESSAGE_SEPARATOR}${block}`;
    if (candidate.length <= maxBatchChars) {
      currentMessages.push(msg);
      currentRendered = candidate;
    } else {
      chunks.push({ messages: currentMessages, rendered: currentRendered });
      currentMessages = [msg];
      currentRendered = block;
    }
  }
  if (currentMessages.length > 0) {
    chunks.push({ messages: currentMessages, rendered: currentRendered });
  }
  return chunks;
}

/**
 * Renders one or more coalesced mailbox messages into a single plain-text payload without silently
 * dropping trailing messages or truncating accepted instructions.
 */
export function renderCoalescedMailboxMessages(messages: readonly MailboxMessageRecord[]): string {
  if (messages.length === 0) return '';
  return messages.map(renderSingleMailboxMessage).join(MESSAGE_SEPARATOR);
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

export function isolateDryRunToolArgs(
  toolName: string,
  args: unknown,
  mount: { projectCwd: string; mountPath: string } | undefined,
): { readonly ok: true; readonly args: unknown } | { readonly ok: false; readonly error: string } {
  if (!mount) return { ok: true, args };
  // LayerFS mounts redirect file tools but do not sandbox a process or its descendants.
  if (toolName === 'bash' || toolName === 'process_start') {
    return {
      ok: false,
      error: `Dry-run isolation refused ${toolName}. LayerFS cannot confine shell processes. Use file tools inside the staged workspace.`,
    };
  }
  return { ok: true, args: remapSubagentToolArgs(args, mount) };
}
