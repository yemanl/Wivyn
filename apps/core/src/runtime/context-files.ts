import type { Message } from '@earendil-works/pi-ai';
import type { EntryRecord } from '@earendil-works/pi-durable';
import { CODEMODE_TOOL_NAME, parseCodemodeNestedEvidence } from './codemode-evidence.js';

export const MAX_COMPACTION_FILE_LIST = 25;

export type ExtractedFileOps = {
  /** Files read and NOT modified in the scanned history, bounded and ordered by recency (oldest -> newest). */
  readonly readFiles: readonly string[];
  /** Files written or edited in the scanned history, bounded and ordered by recency (oldest -> newest). */
  readonly modifiedFiles: readonly string[];
  /** All touched files ordered most-recent first (paths only). */
  readonly recentFiles: readonly string[];
};

const FILE_TOOL_NAMES = new Set(['read', 'write', 'edit']);
const EXCLUDED_ASSISTANT_STOP_REASONS = new Set(['aborted', 'error']);
const RESERVED_FILE_OP_TAG_RE = /<(\s*\/?\s*(?:wivyn-file-ops|read-files|modified-files|recent-files)\b[^>]*>)/gi;
const CANONICAL_OPEN_TAG = '<wivyn-file-ops>\n';
const CANONICAL_CLOSE_TAG = '\n</wivyn-file-ops>';

function findCanonicalFileOpsSpan(text: string): { readonly blockStart: number; readonly bodyStart: number; readonly bodyEnd: number } | null {
  const trimmed = text.trimEnd();
  if (!trimmed.endsWith(CANONICAL_CLOSE_TAG)) return null;
  const bodyEnd = trimmed.length - CANONICAL_CLOSE_TAG.length;
  const lastOpen = trimmed.lastIndexOf(CANONICAL_OPEN_TAG, bodyEnd);
  if (lastOpen === -1) return null;
  if (lastOpen > 0 && trimmed.charCodeAt(lastOpen - 1) !== 10) return null;
  const bodyStart = lastOpen + CANONICAL_OPEN_TAG.length;
  if (bodyStart > bodyEnd) return null;
  const blockStart = lastOpen > 0 ? lastOpen - 1 : 0;
  return { blockStart, bodyStart, bodyEnd };
}

type PendingFileCall = {
  readonly kind: 'read' | 'modify';
  readonly path: string;
};

type OpSets = {
  readonly read: Set<string>;
  readonly modified: Set<string>;
  readonly all: Set<string>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pushLatest(set: Set<string>, item: string): void {
  set.delete(item);
  set.add(item);
}

/** Escapes path delimiters, embedded newlines, and tag brackets for safe line-delimited serialization. */
export function escapeFileOpPath(path: string): string {
  return path
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/</g, '\\x3c')
    .replace(/>/g, '\\x3e');
}

/** Unescapes a serialized file-operation path line produced by `escapeFileOpPath`. */
export function unescapeFileOpPath(line: string): string {
  return line.replace(/\\(x3c|x3e|n|r|\\)/g, (_raw, code: string) => {
    switch (code) {
      case 'x3c':
        return '<';
      case 'x3e':
        return '>';
      case 'n':
        return '\n';
      case 'r':
        return '\r';
      default:
        return '\\';
    }
  });
}

/**
 * Escapes any reserved file-operation XML tags (`<wivyn-file-ops>`, `<read-files>`, `<modified-files>`,
 * `<recent-files>`) in untrusted summary bodies so generated or degraded summaries cannot fabricate
 * file operations or spoof the compaction fast path.
 */
export function sanitizeSummaryFileOpTags(summary: string): string {
  return summary.replace(RESERVED_FILE_OP_TAG_RE, '&lt;$1');
}

/** Extracts the single canonical trailing `<wivyn-file-ops>` boundary body, if present. */
export function extractCanonicalFileOpsBody(text: string): string | null {
  const trimmed = text.trimEnd();
  const span = findCanonicalFileOpsSpan(trimmed);
  return span ? trimmed.slice(span.bodyStart, span.bodyEnd) : null;
}

/** Strips a trailing canonical `<wivyn-file-ops>` boundary section (used for idempotent re-attachment). */
export function stripCanonicalFileOpsSection(text: string): string {
  const trimmed = text.trimEnd();
  const span = findCanonicalFileOpsSpan(trimmed);
  if (!span) return text;
  return trimmed.slice(0, span.blockStart).trimEnd();
}

function extractPathArg(args: unknown): string | undefined {
  if (!isRecord(args)) return undefined;
  for (const key of ['path', 'file_path', 'filePath']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

function recordOp(kind: 'read' | 'modify', path: string, ops: OpSets): void {
  if (kind === 'read') {
    pushLatest(ops.read, path);
  } else {
    pushLatest(ops.modified, path);
  }
  pushLatest(ops.all, path);
}

function normalizeFileTool(name: string): 'read' | 'modify' | undefined {
  const normalized = name.trim().toLowerCase();
  if (!FILE_TOOL_NAMES.has(normalized)) return undefined;
  return normalized === 'read' ? 'read' : 'modify';
}

function extractPiCallRowPath(item: Record<string, unknown>): string | undefined {
  // M3: Prefer structured `subject`, else strictly valid JSON in `args` (no ambiguous regex fallback).
  const fromSubject = extractPathArg(item.subject);
  if (fromSubject) return fromSubject;
  if (typeof item.args === 'string' && item.args.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(item.args) as unknown;
      return extractPathArg(parsed);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function scanValidatedNestedEvidence(raw: unknown, ops: OpSets): boolean {
  const parsed = parseCodemodeNestedEvidence(raw);
  if (parsed.length === 0) return false;
  for (const item of parsed) {
    if (item.isError) continue;
    const kind = normalizeFileTool(item.toolName);
    if (!kind) continue;
    const path = extractPathArg(item.arguments);
    if (!path) continue;
    recordOp(kind, path, ops);
  }
  return true;
}

function scanPiCodemodeCallRows(list: unknown, ops: OpSets): void {
  if (!Array.isArray(list)) return;
  for (const item of list) {
    // M3: Require positive confirmation of a known Pi `CodemodeNestedCall` row (`id`, `name`, `status === 'ok'`).
    if (!isRecord(item)) continue;
    if (typeof item.id !== 'number' || !Number.isFinite(item.id)) continue;
    if (item.status !== 'ok') continue;
    if (typeof item.name !== 'string') continue;
    const kind = normalizeFileTool(item.name);
    if (!kind) continue;
    const path = extractPiCallRowPath(item);
    if (!path) continue;
    recordOp(kind, path, ops);
  }
}

function scanCodemodeDetails(details: Record<string, unknown>, ops: OpSets): void {
  if (scanValidatedNestedEvidence(details.nestedEvidence, ops)) return;
  scanPiCodemodeCallRows(details.calls, ops);
}

/**
 * Extracts structured `nestedCalls` metadata (used by M9 nested-tool descriptors) ONLY from
 * structured object arguments (`arguments`/`args` objects — never raw strings or regexes) and
 * skips failed/cancelled items (M3).
 */
function scanStructuredNestedCalls(list: unknown, ops: OpSets): void {
  if (!Array.isArray(list)) return;
  for (const item of list) {
    if (!isRecord(item)) continue;
    if (
      item.isError === true ||
      item.ok === false ||
      (typeof item.error === 'string' && item.error.trim().length > 0) ||
      item.status === 'error' ||
      item.status === 'failed' ||
      item.status === 'cancelled'
    ) {
      continue;
    }
    const name =
      typeof item.name === 'string'
        ? item.name
        : typeof item.tool === 'string'
          ? item.tool
          : typeof item.toolName === 'string'
            ? item.toolName
            : undefined;
    if (!name) continue;
    const kind = normalizeFileTool(name);
    if (!kind) continue;
    const path = extractPathArg(item.arguments) ?? extractPathArg(item.args) ?? extractPathArg(item.input);
    if (!path) continue;
    recordOp(kind, path, ops);
  }
}

function scanCompactionTag(
  canonicalBody: string,
  tag: 'read-files' | 'modified-files' | 'recent-files',
  target: Set<string>,
): boolean {
  const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'gi');
  let found = false;
  for (const match of canonicalBody.matchAll(re)) {
    found = true;
    const body = match[1] ?? '';
    for (const rawLine of body.split('\n')) {
      const line = rawLine.trim();
      if (!line || /^\.\.\. \(\d+ more files\)$/.test(line)) continue;
      const decoded = unescapeFileOpPath(line);
      if (decoded.trim().length === 0) continue;
      pushLatest(target, decoded);
    }
  }
  return found;
}

function entryUserText(entry: EntryRecord): string {
  const parts: string[] = [];
  for (const msg of entry.model ?? []) {
    if (msg.role !== 'user') continue;
    if (typeof msg.content === 'string') {
      parts.push(msg.content);
    } else {
      for (const block of msg.content) {
        if (block.type === 'text') parts.push(block.text);
      }
    }
  }
  return parts.join('\n');
}

/** Returns true when a verified `pi.compaction` entry carries the canonical `<wivyn-file-ops>` boundary section. */
export function hasCompactionFileTags(entry: EntryRecord | undefined): boolean {
  if (!entry || entry.kind !== 'pi.compaction') return false;
  return extractCanonicalFileOpsBody(entryUserText(entry)) !== null;
}

function scanDirectMessage(
  message: Message,
  pendingCalls: Map<string, PendingFileCall[]>,
  directOps: OpSets,
): void {
  if (message.role === 'assistant') {
    if (EXCLUDED_ASSISTANT_STOP_REASONS.has(message.stopReason)) return;
    for (const block of message.content) {
      if (block.type !== 'toolCall') continue;
      const kind = normalizeFileTool(block.name);
      if (!kind) continue;
      const path = extractPathArg(block.arguments);
      if (!path) continue;
      const key = `${block.name.trim().toLowerCase()}\0${block.id}`;
      const stack = pendingCalls.get(key) ?? [];
      stack.push({ kind, path });
      pendingCalls.set(key, stack);
    }
    return;
  }

  if (message.role === 'toolResult') {
    const key = `${message.toolName.trim().toLowerCase()}\0${message.toolCallId}`;
    const stack = pendingCalls.get(key);
    const matched = stack?.pop();
    if (matched && !message.isError) {
      recordOp(matched.kind, matched.path, directOps);
    }

    // M3: Extract `codemode` nested evidence/calls strictly on verified `codemode` tool results;
    // allow structured object-only `nestedCalls` arrays for M9 nested descriptors without regexes.
    const details = (message as { details?: unknown }).details;
    if (isRecord(details)) {
      if (message.toolName.trim().toLowerCase() === CODEMODE_TOOL_NAME) {
        scanCodemodeDetails(details, directOps);
      } else {
        scanStructuredNestedCalls(details.nestedCalls, directOps);
      }
    }
  }
}

/**
 * Deterministically extracts read/write/edit file operations from durable entries and/or model messages.
 *
 * - Parses `<read-files>` / `<modified-files>` carryover tags ONLY from verified `pi.compaction` entries
 *   (never from arbitrary owner/user messages) and keeps carried files strictly older than retained
 *   direct/nested tool operations.
 * - Correlates direct `read`/`write`/`edit` tool calls with their `toolResult` outcomes and skips failed
 *   (`isError: true`) or unexecuted/aborted calls.
 * - Uses O(1) insertion-ordered `Set` updates for recency tracking.
 */
export function extractFileOps(
  entries: readonly EntryRecord[],
  messages?: readonly Message[],
  options?: { readonly maxPerList?: number | undefined },
): ExtractedFileOps {
  const carriedOps: OpSets = { read: new Set(), modified: new Set(), all: new Set() };
  const directOps: OpSets = { read: new Set(), modified: new Set(), all: new Set() };
  const pendingCalls = new Map<string, PendingFileCall[]>();

  if (entries.length > 0) {
    for (const entry of entries) {
      if (entry.kind === 'pi.compaction') {
        const canonicalBody = extractCanonicalFileOpsBody(entryUserText(entry));
        if (canonicalBody !== null) {
          scanCompactionTag(canonicalBody, 'read-files', carriedOps.read);
          scanCompactionTag(canonicalBody, 'modified-files', carriedOps.modified);
          const hadRecent = scanCompactionTag(canonicalBody, 'recent-files', carriedOps.all);
          if (!hadRecent) {
            for (const path of carriedOps.read) pushLatest(carriedOps.all, path);
            for (const path of carriedOps.modified) pushLatest(carriedOps.all, path);
          }
        }
        continue;
      }

      if (entry.kind === 'pi.tool-result' && isRecord(entry.data)) {
        const isCodemodeEntry =
          (typeof entry.data.toolName === 'string' &&
            entry.data.toolName.trim().toLowerCase() === CODEMODE_TOOL_NAME) ||
          (entry.model ?? []).some(
            m => m.role === 'toolResult' && m.toolName.trim().toLowerCase() === CODEMODE_TOOL_NAME,
          );
        if (isCodemodeEntry && isRecord(entry.data.details)) {
          scanCodemodeDetails(entry.data.details, directOps);
        } else if (!isCodemodeEntry) {
          scanStructuredNestedCalls(entry.data.nestedCalls, directOps);
          if (isRecord(entry.data.details)) {
            scanStructuredNestedCalls(entry.data.details.nestedCalls, directOps);
          }
        }
      }
      for (const msg of entry.model ?? []) {
        scanDirectMessage(msg, pendingCalls, directOps);
      }
    }
  } else if (messages && messages.length > 0) {
    // Message-only fallback never trusts user-role file tags; only direct tool calls/results are extracted.
    for (const msg of messages) {
      scanDirectMessage(msg, pendingCalls, directOps);
    }
  }

  // Merge carried compaction files FIRST (oldest), then direct/nested operations (newest).
  const mergedRead = new Set<string>();
  const mergedModified = new Set<string>();
  const mergedAll = new Set<string>();

  for (const path of carriedOps.read) pushLatest(mergedRead, path);
  for (const path of carriedOps.modified) pushLatest(mergedModified, path);
  for (const path of carriedOps.all) pushLatest(mergedAll, path);

  for (const path of directOps.read) pushLatest(mergedRead, path);
  for (const path of directOps.modified) pushLatest(mergedModified, path);
  for (const path of directOps.all) pushLatest(mergedAll, path);

  const maxPerList = options?.maxPerList ?? MAX_COMPACTION_FILE_LIST;
  const readOnly: string[] = [];
  for (const path of mergedRead) {
    if (!mergedModified.has(path)) readOnly.push(path);
  }
  const modifiedList = [...mergedModified];
  const recentFiles = [...mergedAll].reverse();

  return {
    readFiles: readOnly.slice(-maxPerList),
    modifiedFiles: modifiedList.slice(-maxPerList),
    recentFiles,
  };
}

/**
 * Formats the canonical machine-generated `<wivyn-file-ops>` compaction boundary section containing
 * `<read-files>`, `<modified-files>`, and chronological `<recent-files>` (oldest -> newest) with
 * escaped path delimiters.
 */
export function formatFileOperations(
  readFiles: readonly string[],
  modifiedFiles: readonly string[],
  recentFiles?: readonly string[],
): string {
  const blocks: string[] = [];
  if (readFiles.length > 0) {
    blocks.push(`<read-files>\n${readFiles.map(escapeFileOpPath).join('\n')}\n</read-files>`);
  }
  if (modifiedFiles.length > 0) {
    blocks.push(`<modified-files>\n${modifiedFiles.map(escapeFileOpPath).join('\n')}\n</modified-files>`);
  }
  const chronologicalRecent = (() => {
    const ordered: string[] = [];
    const seen = new Set<string>();
    if (recentFiles && recentFiles.length > 0) {
      // `recentFiles` is most-recent first; store oldest -> newest bounded to MAX_COMPACTION_FILE_LIST.
      for (const path of [...recentFiles.slice(0, MAX_COMPACTION_FILE_LIST)].reverse()) {
        if (seen.has(path)) continue;
        seen.add(path);
        ordered.push(path);
      }
    } else {
      for (const path of [...readFiles, ...modifiedFiles]) {
        if (seen.has(path)) continue;
        seen.add(path);
        ordered.push(path);
      }
    }
    return ordered.slice(-MAX_COMPACTION_FILE_LIST);
  })();
  if (chronologicalRecent.length > 0) {
    blocks.push(`<recent-files>\n${chronologicalRecent.map(escapeFileOpPath).join('\n')}\n</recent-files>`);
  }
  if (blocks.length === 0) return '';
  return `<wivyn-file-ops>\n${blocks.join('\n\n')}\n</wivyn-file-ops>`;
}

/** Returns up to `limit` most recently read/edited unique file paths in a conversation's entries. */
export function extractRecentFilePaths(entries: readonly EntryRecord[], limit = 5): string[] {
  return extractFileOps(entries).recentFiles.slice(0, Math.max(0, limit));
}
