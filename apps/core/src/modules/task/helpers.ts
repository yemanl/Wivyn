import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, relative, resolve } from 'node:path';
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

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function canonicalExistingPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

function isWithinDir(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith('/') && rel !== '..');
}

function collectHostProjectAliases(projectCwd: string): string[] {
  const raw = new Set<string>();
  const resolved = resolve(projectCwd).replace(/\/+$/, '');
  const real = canonicalExistingPath(resolved).replace(/\/+$/, '');
  for (const base of [resolved, real]) {
    if (!base || base === '/') continue;
    raw.add(base);
    if (base.startsWith('/private/')) {
      raw.add(base.slice('/private'.length));
    } else if (/^\/(?:tmp|var|etc)(?:\/|$)/.test(base)) {
      raw.add(`/private${base}`);
    }
  }
  const home = resolve(homedir()).replace(/\/+$/, '');
  const homeReal = canonicalExistingPath(home).replace(/\/+$/, '');
  for (const base of [...raw]) {
    for (const h of [home, homeReal]) {
      if (h && h !== '/' && base.startsWith(`${h}/`)) {
        const suffix = base.slice(h.length + 1);
        raw.add(`~/${suffix}`);
        raw.add(`$HOME/${suffix}`);
        raw.add(`\${HOME}/${suffix}`);
      }
    }
  }
  // Include file:// URL forms and shell-escaped space variants.
  for (const base of [...raw]) {
    if (base.startsWith('/')) {
      raw.add(`file://${base}`);
    }
    if (base.includes(' ')) {
      raw.add(base.replace(/ /g, '\\ '));
    }
  }
  // Sort longest first so more specific forms (/private/tmp/proj) match before shorter ones (/tmp/proj).
  return [...raw].sort((a, b) => b.length - a.length);
}

const PATH_BOUNDARY_AFTER = `(?=$|[\\/\\s"'\`;|&<>(),:}])`;
const PATH_BOUNDARY_BEFORE = `(?:^|[\\s"'\`;|&<>=(,:])`;

/**
 * Rewrites host project path references inside a dry-run shell command to `mountPath` and rejects
 * shell patterns that attempt to escape the isolated workspace into the host project (H6).
 */
export function rewriteAndGuardDryRunShellCommand(
  command: string,
  mount: { readonly projectCwd: string; readonly mountPath: string },
): { readonly ok: true; readonly command: string } | { readonly ok: false; readonly error: string } {
  const normMount = resolve(mount.mountPath).replace(/\/+$/, '');
  const normProject = resolve(mount.projectCwd).replace(/\/+$/, '');
  const realProject = canonicalExistingPath(normProject).replace(/\/+$/, '');
  const aliases = collectHostProjectAliases(normProject);

  // Protect occurrences that already reference `mountPath` from being touched if paths overlap.
  const mountPlaceholder = '\0__WIVYN_DRY_RUN_MOUNT__\0';
  let rewritten = normMount ? command.split(normMount).join(mountPlaceholder) : command;

  for (const alias of aliases) {
    if (!alias || alias === normMount) continue;
    const isFileUrl = alias.startsWith('file://');
    const replacement = isFileUrl ? `file://${normMount}` : normMount;
    const pattern = new RegExp(`(${PATH_BOUNDARY_BEFORE})${escapeRegExp(alias)}${PATH_BOUNDARY_AFTER}`, 'g');
    rewritten = rewritten.replace(pattern, `$1${replacement}`);
  }

  rewritten = normMount ? rewritten.split(mountPlaceholder).join(normMount) : rewritten;

  // Reject residual host project parent traversal or indirect escape patterns that could bypass path rewrite.
  const projectBase = basename(normProject);
  const projectParent = dirname(normProject).replace(/\/+$/, '');
  const realParent = dirname(realProject).replace(/\/+$/, '');
  const parentCandidates = new Set(
    [projectParent, realParent].filter(p => p && p !== '/'),
  );
  const withoutMount = normMount ? rewritten.split(normMount).join('') : rewritten;
  const baseBoundaryRe = projectBase
    ? new RegExp(`(?:^|[\\s"'\`;|&<>=(,:/])${escapeRegExp(projectBase)}(?=$|[\\s"'\`;|&<>(),:/])`)
    : undefined;
  for (const parentDir of parentCandidates) {
    // Reject commands that explicitly reference the project's immediate parent directory alongside the project basename
    // (e.g. `cd /parent && echo x > proj/file` or `python -c 'os.path.join("/parent", "proj")'`).
    const parentBoundaryRe = new RegExp(
      `${PATH_BOUNDARY_BEFORE}${escapeRegExp(parentDir)}${PATH_BOUNDARY_AFTER}`,
    );
    if (parentBoundaryRe.test(withoutMount) && baseBoundaryRe?.test(withoutMount)) {
      return {
        ok: false,
        error:
          'Dry-run isolation refused command: direct reference to the host project parent directory is not permitted in `mode: "dry_run"`. Use relative paths inside the isolated workspace.',
      };
    }
  }

  // Final sanity check: if the literal host project path still appears outside `mountPath`, fail closed.
  const withoutMountFinal = normMount ? rewritten.split(normMount).join('') : rewritten;
  for (const checkPath of [normProject, realProject]) {
    if (checkPath && checkPath !== '/' && withoutMountFinal.includes(checkPath)) {
      return {
        ok: false,
        error:
          'Dry-run isolation refused command: host project path could not be safely redirected to the isolated LayerFS workspace.',
      };
    }
  }

  return { ok: true, command: rewritten };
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

/**
 * Full dry-run isolation guard for ALL tools (direct and Code Mode nested calls):
 * - Remaps `path` and `cwd` into the isolated LayerFS mount.
 * - For `bash` and `process_start`, rejects escaping `cwd` and rewrites/guards host project paths in `command`.
 */
export function isolateDryRunToolArgs(
  toolName: string,
  args: unknown,
  mount: { projectCwd: string; mountPath: string } | undefined,
): { readonly ok: true; readonly args: unknown } | { readonly ok: false; readonly error: string } {
  if (!mount) return { ok: true, args };
  const baseRemapped = remapSubagentToolArgs(args, mount);
  if (!baseRemapped || typeof baseRemapped !== 'object' || Array.isArray(baseRemapped)) {
    return { ok: true, args: baseRemapped };
  }
  const obj = baseRemapped as Record<string, unknown>;

  if (toolName === 'bash' || toolName === 'process_start') {
    const normMount = resolve(mount.mountPath);
    const realMount = canonicalExistingPath(normMount);
    if (typeof obj.cwd === 'string' && obj.cwd.trim()) {
      const resolvedCwd = resolve(normMount, obj.cwd.trim());
      const realCwd = canonicalExistingPath(resolvedCwd);
      if (!isWithinDir(normMount, resolvedCwd) && !isWithinDir(realMount, realCwd)) {
        return {
          ok: false,
          error:
            `Dry-run isolation refused \`${toolName}\`: \`cwd\` ("${obj.cwd}") escapes the isolated LayerFS workspace.`,
        };
      }
    }
    if (typeof obj.command === 'string') {
      const guarded = rewriteAndGuardDryRunShellCommand(obj.command, mount);
      if (!guarded.ok) return guarded;
      if (guarded.command !== obj.command) {
        return { ok: true, args: { ...obj, command: guarded.command } };
      }
    }
  }

  return { ok: true, args: baseRemapped };
}
