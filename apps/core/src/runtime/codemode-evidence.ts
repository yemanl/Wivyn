import { createHash } from 'node:crypto';
import type { NestedToolExecutionResult, ToolExecutionResult } from '@earendil-works/pi-durable';
import type { CodemodeNestedCall } from '@earendil-works/pi-durable/codemode';
import { parseCodemodeSource } from '@earendil-works/pi-codemode/source';
import { APPLY_PATCH_TOOL_NAME, extractPatchPaths } from './apply-patch-paths.js';
import { detectSecrets, isSecretKey } from './mind-secrets.js';
import { boundMetadataString } from './tool-output.js';

export const CODEMODE_TOOL_NAME = 'codemode';
export const DEFAULT_CODEMODE_TIMEOUT_MS = 60_000;
export const MAX_CODEMODE_TIMEOUT_MS = 300_000;
export const DEFAULT_CODEMODE_MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;
export const MAX_CODEMODE_OUTPUT_CHARS = 32_000;
export const MAX_NESTED_EVIDENCE_ITEMS = 200;
export const MAX_CALL_ARGS_PREVIEW_CHARS = 200;

const MAX_PATH_OR_CMD_CHARS = 1_024;
const MAX_ARG_CHARS = 500;
const MAX_OUTPUT_SNIPPET_CHARS = 300;
const MAX_OBSERVED_CHANGES = 100;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const CAPTURED_ARG_KEYS = [
  'path',
  'file_path',
  'filePath',
  'command',
  'pattern',
  'glob',
  'url',
  'query',
  'id',
  'connector',
  'tool',
] as const;

// Authoritative single-command verification check regex, shared with `evidence.ts` so pre-truncation
// evaluation in `codemode` matches M7 completion evidence identically (H4).
export const VERIFICATION_CHECK_PATTERN = new RegExp(
  '^(?:' +
    [
      /(?:pnpm|npm|yarn|bun) (?:run )?(?:test|typecheck|lint|build|check|verify)(?::[\w-]+)?/,
      /(?:cargo|go|swift|dotnet|mvn|gradle) (?:test|check|build|clippy|vet)/,
      /make (?:test|check|lint|build|verify)/,
      /(?:uv|poetry) run (?:pytest|ruff|mypy|pyright|python3? -m (?:pytest|unittest))/,
      /(?:vitest|jest|mocha|pytest|ava|tap|ctest|rspec|phpunit|tsc|eslint|biome|ruff|mypy|flake8|pyright)/,
      /python3? -m (?:pytest|unittest)/,
      /(?:node|bash|sh|python3?) (?:--test|--check|(?:[\w./-]*\/)?(?:[\w.-]*[.-])?(?:check|test|verify)(?:[.-][\w.-]+)?)/,
    ]
      .map(pattern => pattern.source)
      .join('|') +
    ')(?= |$)',
);

const NO_RUN_CHECK_OPTION_RE =
  /^(?:-[hV?]|-list|--(?:help|version|dry-run|collect-?only|co|listTests|list-tests|showConfig|show-config|print-config|show-files|show-settings|list|no-run|fixtures|markers|setup-plan|trace-config|listFilesOnly))(?:=|$)/;

export function normalizeShellCommand(command: string): string {
  let quote = '';
  let escaped = false;
  let space = false;
  let result = '';
  for (const ch of command.trim()) {
    if (!escaped && !quote && (ch === ' ' || ch === '\t')) {
      space = true;
      continue;
    }
    if (space) result += ' ';
    space = false;
    result += ch;
    if (escaped) escaped = false;
    else if (ch === '\\' && quote !== "'") escaped = true;
    else if (ch === quote) quote = '';
    else if (!quote && (ch === '"' || ch === "'")) quote = ch;
  }
  return result;
}

export function commandDigestOf(command: string): string {
  return createHash('sha256').update(normalizeShellCommand(command)).digest('hex');
}

export type PreTruncationCommandCheck = {
  /** False when the FULL command contains shell metacharacters, built-ins, or no-run flags. */
  readonly commandEligibleForCheck: boolean;
  /** True when the FULL command matches a known verification check command. */
  readonly commandMatchesKnownCheck: boolean;
  /** SHA-256 digest of the normalized full command (for exact matching even after truncation). */
  readonly commandDigest: string;
  /** True when the command exceeded MAX_PATH_OR_CMD_CHARS and was truncated for display. */
  readonly commandTruncated: boolean;
};

/**
 * Evaluates a FULL untruncated shell command for M7 verification eligibility BEFORE display truncation
 * so trailing shell constructs (e.g. `|| true`, `; ...`, `| ...`) or no-run flags can never be hidden
 * by truncation (H4).
 */
export function evaluateFullCommandForCheck(rawCommand: string): PreTruncationCommandCheck {
  const normalized = normalizeShellCommand(rawCommand);
  const commandDigest = createHash('sha256').update(normalized).digest('hex');
  const commandTruncated = rawCommand.length > MAX_PATH_OR_CMD_CHARS;

  if (!normalized) {
    return {
      commandEligibleForCheck: false,
      commandMatchesKnownCheck: false,
      commandDigest,
      commandTruncated,
    };
  }

  const ineligible =
    /[;&|`$<>\n()]/.test(rawCommand) ||
    /^(?:echo|printf|true|false|help|type|which)(?: |$)/.test(normalized) ||
    /^(?:(?:pnpm|npm|yarn|bun) (?:run |exec )?)?vitest list(?: |$)/.test(normalized) ||
    (normalized.startsWith('go test ') &&
      normalized.slice(8).split(' ').some(arg => /^--?c(?:=|$)/.test(arg.replace(/['"]/g, '')))) ||
    normalized.split(' ').some(arg => NO_RUN_CHECK_OPTION_RE.test(arg.replace(/['"]/g, '')));

  if (ineligible) {
    return {
      commandEligibleForCheck: false,
      commandMatchesKnownCheck: false,
      commandDigest,
      commandTruncated,
    };
  }

  return {
    commandEligibleForCheck: true,
    commandMatchesKnownCheck: VERIFICATION_CHECK_PATTERN.test(normalized),
    commandDigest,
    commandTruncated,
  };
}

export type CodemodeNestedProcessDetails = {
  readonly id?: string;
  readonly status?: string;
  readonly command?: string;
  readonly signal?: string;
};

export type CodemodeNestedFileState = {
  readonly path: string;
  readonly fingerprint: string;
};

export type CodemodeNestedEvidence = {
  /** Execution-specific unique identity (`<parentTaskId>:<nestedTaskId>`), used for deduplication (H2). */
  readonly executionId?: string;
  /** Parent `codemode` task ID (`String(parentTaskId)`), used for intra-script ordering isolation (H2). */
  readonly parentTaskId?: string;
  /** Nested tool task ID (`String(nestedTaskId)`). */
  readonly nestedTaskId?: string;
  /** Display nested call ID (`<parentCallId>/c<id>`). */
  readonly nestedCallId: string;
  readonly toolName: string;
  readonly arguments: Record<string, string>;
  readonly isError: boolean;
  readonly uncertainEffect?: boolean;
  readonly exitCode: number | null;
  readonly outputSnippet: string;
  readonly timestamp: number;
  readonly startSeq?: number;
  readonly endSeq?: number;
  /** True when exact start/completion ordering could not be recovered (conservatively stale in M7, H3). */
  readonly orderAmbiguous?: boolean;
  readonly observedChanges?: readonly string[];
  readonly observedChangesTruncated?: boolean;
  readonly fileStates?: readonly CodemodeNestedFileState[];
  readonly processDetails?: CodemodeNestedProcessDetails;
  readonly memoryError?: boolean;
  /** Pre-truncation verification classification metadata (H4). */
  readonly commandEligibleForCheck?: boolean;
  readonly commandMatchesKnownCheck?: boolean;
  readonly commandDigest?: string;
  readonly commandTruncated?: boolean;
};

export type CodemodeNestedEvidenceMeta = {
  readonly parentTaskId?: string;
  readonly totalCalls: number;
  readonly truncated: boolean;
  readonly omittedCount: number;
  readonly omittedEditCount: number;
  readonly hasEdit: boolean;
  readonly maxEditEndSeq?: number;
  readonly hasIncompleteEvidence: boolean;
  readonly incompleteReasons?: readonly string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Fallback single-pass Tier A secret redaction when the MCP module is disabled. */
export function redactTierAText(text: string, generatedNumbers: readonly { start: number; end: number }[] = []): string {
  if (!text) return text;
  const spans = detectSecrets(text)
    .filter(span => span.tier === 'tier_a' && !generatedNumbers.some(r => r.start <= span.start && r.end >= span.end))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  if (spans.length === 0) return text;
  const merged: Array<{ start: number; end: number }> = [];
  for (const span of spans) {
    const prev = merged.at(-1);
    if (prev && span.start <= prev.end) {
      if (span.end > prev.end) prev.end = span.end;
    } else {
      merged.push({ start: span.start, end: span.end });
    }
  }
  let out = '';
  let cursor = 0;
  for (const span of merged) {
    out += text.slice(cursor, span.start) + '[REDACTED]';
    cursor = span.end;
  }
  out += text.slice(cursor);
  return out;
}

/** Fallback recursive Tier A secret redaction for structured values when MCP is disabled. */
export function redactTierAValue<T>(value: T): T {
  const walk = (current: unknown, seen: Set<unknown>, depth: number): unknown => {
    if (depth > 16) return '[truncated]';
    if (typeof current === 'number' && redactTierAText(String(current)) !== String(current)) return '[REDACTED]';
    if (typeof current === 'string') return redactTierAText(current);
    if (current === null || current === undefined || typeof current !== 'object') return current;
    if (seen.has(current)) return '[circular]';
    seen.add(current);
    try {
      if (Array.isArray(current)) return current.map(item => walk(item, seen, depth + 1));
      const out: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(current as Record<string, unknown>)) {
        if (FORBIDDEN_KEYS.has(key)) continue;
        const safeKey = redactTierAText(key);
        if (FORBIDDEN_KEYS.has(safeKey)) continue;
        out[safeKey] = isSecretKey(key) || /^(?:cvv|cvc|card security code)$/i.test(key) ? '[REDACTED]' : walk(val, seen, depth + 1);
      }
      return out;
    } finally {
      seen.delete(current);
    }
  };
  return walk(value, new Set(), 0) as T;
}

/**
 * Sanitizes a single `details.calls` row using an EXPLICIT field allowlist (H6), recursively redacting
 * `subject`, regenerating `args` preview from complete sanitized arguments when available, and
 * redacting `error`. Any unrecognized fields are dropped.
 */
export function sanitizeCodemodeCallRow(
  rawCall: unknown,
  options: {
    readonly redactText: (text: string) => string;
    readonly redactValue: <T>(value: T) => T;
    readonly fullSanitizedArgsPreview?: string | undefined;
  },
): CodemodeNestedCall | undefined {
  if (!isRecord(rawCall)) return undefined;
  const id = typeof rawCall.id === 'number' && Number.isFinite(rawCall.id) ? rawCall.id : undefined;
  const name = typeof rawCall.name === 'string' ? options.redactText(rawCall.name) : undefined;
  const status =
    rawCall.status === 'running' ||
    rawCall.status === 'ok' ||
    rawCall.status === 'error' ||
    rawCall.status === 'cancelled'
      ? rawCall.status
      : undefined;
  if (id === undefined || name === undefined || status === undefined) return undefined;

  // Pi has already cut these previews. Only complete inputs are safe to shorten.
  const args = options.redactText(boundMetadataString(options.fullSanitizedArgsPreview ?? '', MAX_CALL_ARGS_PREVIEW_CHARS));

  const durationMs =
    typeof rawCall.durationMs === 'number' && Number.isFinite(rawCall.durationMs)
      ? rawCall.durationMs
      : undefined;
  const subject =
    isRecord(rawCall.subject)
      ? (options.redactValue(rawCall.subject) as CodemodeNestedCall['subject'])
      : undefined;

  return {
    id,
    name,
    args,
    status,
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(subject !== undefined ? { subject } : {}),
  };
}

/** Formats a bounded sanitized JSON preview from full raw arguments (H6). */
export function formatSanitizedArgsPreview(
  rawArgs: unknown,
  redactValue: <T>(value: T) => T,
  redactText: (text: string) => string,
): string {
  if (rawArgs === undefined) return '';
  try {
    const sanitized = redactValue(rawArgs);
    const json = JSON.stringify(sanitized);
    if (typeof json === 'string') {
      return redactText(boundMetadataString(redactText(json), MAX_CALL_ARGS_PREVIEW_CHARS));
    }
  } catch {
    // Fall through to empty preview.
  }
  return '';
}

/**
 * Normalizes a `codemode` script's `// @options:` header so every script gets a bounded wall
 * timeout (`defaultTimeoutMs` when omitted, clamped to `maxTimeoutMs` when larger).
 * Strips `max_output_tokens` from the source passed to Pi Durable so Wivyn's post-redaction
 * `spillAndTruncate` owns output truncation while honoring `maxOutputTokens` itself (H1).
 * Leaves invalid or empty source untouched so Pi Durable reports its standard `CodemodeSourceError`.
 */
export function normalizeCodemodeSourceTimeout(
  source: string,
  defaultTimeoutMs = DEFAULT_CODEMODE_TIMEOUT_MS,
  maxTimeoutMs = MAX_CODEMODE_TIMEOUT_MS,
): { readonly source: string; readonly maxOutputTokens?: number | undefined } {
  try {
    const parsed = parseCodemodeSource(source);
    const timeoutMs = Math.min(
      Math.max(1, parsed.options.timeoutMs ?? defaultTimeoutMs),
      maxTimeoutMs,
    );
    const normalizedOptions: Record<string, number> = { timeout_ms: timeoutMs };
    const body = parsed.code.startsWith('\n') ? parsed.code.slice(1) : parsed.code;
    return {
      source: `// @options: ${JSON.stringify(normalizedOptions)}\n${body}`,
      ...(parsed.options.maxOutputTokens !== undefined
        ? { maxOutputTokens: parsed.options.maxOutputTokens }
        : {}),
    };
  } catch {
    return { source };
  }
}

function parseExitCodeFromText(text: string): number | null {
  const match =
    /\bexited\s+with\s+code\s+(-?\d+)\b/i.exec(text) ??
    /\bexit\s+code[:\s]+(-?\d+)\b/i.exec(text);
  if (!match) return null;
  const parsed = Number.parseInt(match[1]!, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n');
}

function extractTextFromStructuredOutput(structured: unknown): string {
  if (typeof structured === 'string') return structured;
  if (Array.isArray(structured)) return extractTextFromContent(structured);
  if (isRecord(structured) && typeof structured.output === 'string') return structured.output;
  return '';
}

function captureArguments(
  rawArgs: unknown,
  redact: (text: string) => string,
): Record<string, string> {
  if (!isRecord(rawArgs)) return {};
  const captured: Record<string, string> = {};
  for (const key of CAPTURED_ARG_KEYS) {
    const val = rawArgs[key];
    if (typeof val !== 'string' || val.trim().length === 0) continue;
    const maxLen =
      key === 'path' || key === 'file_path' || key === 'filePath' || key === 'command'
        ? MAX_PATH_OR_CMD_CHARS
        : MAX_ARG_CHARS;
    const safe = redact(val);
    if (['path', 'file_path', 'filePath'].includes(key) && safe.length > maxLen) continue;
    captured[key] = redact(boundMetadataString(safe, maxLen));
  }
  const rawPatch =
    typeof rawArgs.patch === 'string'
      ? rawArgs.patch
      : typeof rawArgs.input === 'string'
        ? rawArgs.input
        : undefined;
  if (rawPatch) {
    const patchPaths = extractPatchPaths(rawPatch)
      .slice(0, MAX_OBSERVED_CHANGES)
      .map(p => redact(p))
      .filter(p => p.length > 0 && p.length <= MAX_PATH_OR_CMD_CHARS);
    if (patchPaths.length > 0) {
      if (!captured.path) captured.path = patchPaths[0]!;
      captured.paths = JSON.stringify(patchPaths);
    }
  }
  return captured;
}

function extractProcessDetails(
  toolName: string,
  details: Record<string, unknown> | undefined,
  redact: (text: string) => string,
): CodemodeNestedProcessDetails | undefined {
  if (toolName !== 'process_start' && toolName !== 'process_output' && toolName !== 'write_stdin') return undefined;
  if (!details) return undefined;
  const out: { id?: string; status?: string; command?: string; signal?: string } = {};
  if (typeof details.id === 'string') out.id = boundMetadataString(redact(details.id), 128);
  if (typeof details.status === 'string') out.status = boundMetadataString(redact(details.status), 64);
  if (typeof details.command === 'string') {
    out.command = boundMetadataString(redact(details.command), MAX_PATH_OR_CMD_CHARS);
  }
  if (typeof details.signal === 'string') out.signal = boundMetadataString(redact(details.signal), 64);
  return Object.keys(out).length > 0 ? out : undefined;
}

function extractCommandCheckMetadata(
  toolName: string,
  rawArgs: unknown,
  details: Record<string, unknown> | undefined,
): PreTruncationCommandCheck | undefined {
  if (toolName !== 'bash' && toolName !== 'process_start' && toolName !== 'process_output' && toolName !== 'write_stdin') {
    return undefined;
  }
  let fullCommand: string | undefined;
  if (toolName === 'bash' || toolName === 'process_start') {
    if (isRecord(rawArgs) && typeof rawArgs.command === 'string') {
      fullCommand = rawArgs.command;
    }
  }
  if (!fullCommand && details && typeof details.command === 'string') {
    fullCommand = details.command;
  }
  if (fullCommand === undefined) return undefined;
  return evaluateFullCommandForCheck(fullCommand);
}

function extractShellChanges(
  toolName: string,
  details: Record<string, unknown> | undefined,
  redact: (text: string) => string,
): {
  readonly observedChanges?: readonly string[];
  readonly observedChangesTruncated?: boolean;
  readonly fileStates?: readonly CodemodeNestedFileState[];
} {
  if (toolName !== 'bash' || !details) return {};
  const rawObserved = Array.isArray(details.observedChanges)
    ? details.observedChanges.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : undefined;
  const rawFileStates = Array.isArray(details.fileStates)
    ? details.fileStates.filter(
        (item): item is { path: string; fingerprint: string } =>
          isRecord(item) && typeof item.path === 'string' && typeof item.fingerprint === 'string',
      )
    : undefined;

  const observedChangesTruncated =
    (rawObserved !== undefined && rawObserved.length > MAX_OBSERVED_CHANGES) ||
    (rawFileStates !== undefined && rawFileStates.length > MAX_OBSERVED_CHANGES)
      ? true
      : undefined;

  const observedChanges = rawObserved
    ?.slice(0, MAX_OBSERVED_CHANGES)
    .map(p => boundMetadataString(redact(p), MAX_PATH_OR_CMD_CHARS));
  const fileStates = rawFileStates?.slice(0, MAX_OBSERVED_CHANGES).map(item => ({
    path: boundMetadataString(redact(item.path), MAX_PATH_OR_CMD_CHARS),
    fingerprint: boundMetadataString(redact(item.fingerprint), 256),
  }));
  return {
    ...(observedChanges && observedChanges.length > 0 ? { observedChanges } : {}),
    ...(observedChangesTruncated ? { observedChangesTruncated: true } : {}),
    ...(fileStates && fileStates.length > 0 ? { fileStates } : {}),
  };
}

function resolveExitCode(
  toolName: string,
  isError: boolean,
  structuredOutput: unknown,
  details: Record<string, unknown> | undefined,
  outputText: string,
): number | null {
  if (isRecord(structuredOutput) && typeof structuredOutput.exitCode === 'number') {
    return structuredOutput.exitCode;
  }
  if (details && typeof details.exitCode === 'number') {
    return details.exitCode;
  }
  if (toolName === 'bash' || toolName === 'process_start' || toolName === 'process_output' || toolName === 'write_stdin') {
    const parsed = parseExitCodeFromText(outputText);
    if (parsed !== null) return parsed;
    if (toolName === 'bash') return isError ? 1 : 0;
  }
  return null;
}

/** Builds a bounded, redacted `CodemodeNestedEvidence` item from a live `ToolTask` `afterTool` result. */
export function buildNestedEvidenceFromToolResult(params: {
  readonly executionId?: string | undefined;
  readonly parentTaskId?: string | undefined;
  readonly nestedTaskId?: string | undefined;
  readonly nestedCallId: string;
  readonly toolName: string;
  readonly rawArgs: unknown;
  readonly result: ToolExecutionResult;
  readonly timestamp: number;
  readonly startSeq?: number | undefined;
  readonly endSeq?: number | undefined;
  readonly orderAmbiguous?: boolean | undefined;
  readonly redact: (text: string) => string;
}): CodemodeNestedEvidence {
  const {
    executionId,
    parentTaskId,
    nestedTaskId,
    nestedCallId,
    toolName,
    rawArgs,
    result,
    timestamp,
    startSeq,
    endSeq,
    orderAmbiguous,
    redact,
  } = params;
  const uncertainEffect = result.diagnostics?.some(d => ['interrupted', 'aborted', 'restart_limit'].includes(d.code ?? ''));
  const isError = Boolean(result.isError);
  const details = isRecord(result.details) ? result.details : undefined;
  const outputText =
    extractTextFromContent(result.output) ||
    extractTextFromStructuredOutput(result.structuredOutput);
  const exitCode = resolveExitCode(toolName, isError, result.structuredOutput, details, outputText);
  const processDetails = extractProcessDetails(toolName, details, redact);
  const shellChanges = extractShellChanges(toolName, details, redact);
  const cmdCheck = extractCommandCheckMetadata(toolName, rawArgs, details);
  const memoryError = toolName === 'memory_recall' && Boolean(details?.error) ? true : undefined;

  return {
    ...(executionId ? { executionId } : {}),
    ...(parentTaskId ? { parentTaskId } : {}),
    ...(nestedTaskId ? { nestedTaskId } : {}),
    nestedCallId,
    toolName,
    arguments: captureArguments(rawArgs, redact),
    isError,
    ...(uncertainEffect ? { uncertainEffect: true } : {}),
    exitCode,
    outputSnippet: redact(boundMetadataString(redact(outputText.trim()), MAX_OUTPUT_SNIPPET_CHARS)),
    timestamp,
    ...(startSeq !== undefined ? { startSeq } : {}),
    ...(endSeq !== undefined ? { endSeq } : {}),
    ...(orderAmbiguous ? { orderAmbiguous: true } : {}),
    ...shellChanges,
    ...(processDetails ? { processDetails } : {}),
    ...(memoryError ? { memoryError } : {}),
    ...(cmdCheck ?? {}),
  };
}

/**
 * Reconstructs a `CodemodeNestedEvidence` item from a durably stored `NestedCallDoc` result
 * (used when a `codemode` script resumes after a process restart and replays already-finished calls).
 */
export function buildNestedEvidenceFromStoredResult(params: {
  readonly executionId?: string | undefined;
  readonly parentTaskId?: string | undefined;
  readonly nestedTaskId?: string | undefined;
  readonly nestedCallId: string;
  readonly toolName: string;
  readonly rawArgs: unknown;
  readonly stored: NestedToolExecutionResult;
  readonly timestamp: number;
  readonly startSeq?: number | undefined;
  readonly endSeq?: number | undefined;
  readonly orderAmbiguous?: boolean | undefined;
  readonly redact: (text: string) => string;
}): CodemodeNestedEvidence {
  const {
    executionId,
    parentTaskId,
    nestedTaskId,
    nestedCallId,
    toolName,
    rawArgs,
    stored,
    timestamp,
    startSeq,
    endSeq,
    orderAmbiguous,
    redact,
  } = params;
  const uncertainEffect = stored.diagnostics?.some(d => ['interrupted', 'aborted', 'restart_limit'].includes(d.code ?? ''));
  const isError = Boolean(stored.isError);
  const details = isRecord(stored.details) ? stored.details : undefined;
  const diagText = Array.isArray(stored.diagnostics)
    ? stored.diagnostics
        .filter(d => d.severity === 'error')
        .map(d => d.message)
        .join('\n')
    : '';
  const outputText = extractTextFromStructuredOutput(stored.structuredOutput) || diagText;
  const exitCode = resolveExitCode(toolName, isError, stored.structuredOutput, details, outputText);
  const processDetails = extractProcessDetails(toolName, details, redact);
  const shellChanges = extractShellChanges(toolName, details, redact);
  const cmdCheck = extractCommandCheckMetadata(toolName, rawArgs, details);
  const memoryError = toolName === 'memory_recall' && Boolean(details?.error) ? true : undefined;

  return {
    ...(executionId ? { executionId } : {}),
    ...(parentTaskId ? { parentTaskId } : {}),
    ...(nestedTaskId ? { nestedTaskId } : {}),
    nestedCallId,
    toolName,
    arguments: captureArguments(rawArgs, redact),
    isError,
    ...(uncertainEffect ? { uncertainEffect: true } : {}),
    exitCode,
    outputSnippet: redact(boundMetadataString(redact(outputText.trim()), MAX_OUTPUT_SNIPPET_CHARS)),
    timestamp,
    ...(startSeq !== undefined ? { startSeq } : {}),
    ...(endSeq !== undefined ? { endSeq } : {}),
    ...(orderAmbiguous ? { orderAmbiguous: true } : {}),
    ...shellChanges,
    ...(processDetails ? { processDetails } : {}),
    ...(memoryError ? { memoryError } : {}),
    ...(cmdCheck ?? {}),
  };
}

function isEditEvidenceEntry(entry: CodemodeNestedEvidence): boolean {
  if ((entry.toolName === APPLY_PATCH_TOOL_NAME || entry.toolName === 'write' || entry.toolName === 'edit') && !entry.isError) return true;
  if (
    entry.toolName === 'bash' &&
    ((entry.observedChanges && entry.observedChanges.length > 0) ||
      entry.observedChangesTruncated === true)
  ) {
    return true;
  }
  return false;
}

/**
 * Caps a list of nested evidence entries while preserving authoritative completion evidence (H4):
 * - Edits are NEVER evicted by non-edit `bash`/`process_*` calls.
 * - Computes authoritative `meta` (`hasEdit`, `maxEditEndSeq`, `omittedEditCount`,
 *   `hasIncompleteEvidence`) across ALL entries before capping so M7 never falsely passes.
 */
export function boundNestedEvidenceWithMeta(
  entries: readonly CodemodeNestedEvidence[],
  options?: {
    readonly maxItems?: number | undefined;
    readonly parentTaskId?: string | undefined;
    readonly extraIncompleteReasons?: readonly string[] | undefined;
  },
): { readonly entries: CodemodeNestedEvidence[]; readonly meta: CodemodeNestedEvidenceMeta } {
  const maxItems = options?.maxItems ?? MAX_NESTED_EVIDENCE_ITEMS;
  const incompleteReasons = new Set<string>(options?.extraIncompleteReasons ?? []);

  const editIndices: number[] = [];
  const checkIndices: number[] = [];
  const otherIndices: number[] = [];

  let maxEditEndSeq: number | undefined;
  let editSeqAmbiguous = false;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.observedChangesTruncated) {
      incompleteReasons.add('observed_changes_truncated');
    }
    if (isEditEvidenceEntry(entry)) {
      editIndices.push(i);
      if (entry.endSeq === undefined || entry.orderAmbiguous) {
        editSeqAmbiguous = true;
      } else if (maxEditEndSeq === undefined || entry.endSeq > maxEditEndSeq) {
        maxEditEndSeq = entry.endSeq;
      }
    } else if (
      entry.toolName === 'bash' ||
      entry.toolName === 'process_start' ||
      entry.toolName === 'process_output' || entry.toolName === 'write_stdin'
    ) {
      checkIndices.push(i);
    } else {
      otherIndices.push(i);
    }
  }

  let bounded: CodemodeNestedEvidence[];
  let omittedEditCount = 0;
  let omittedCheckCount = 0;

  if (entries.length <= maxItems) {
    bounded = [...entries];
  } else {
    const keptIndices = new Set<number>();

    // Tier 1: Preserve edits FIRST (never displaced by 200+ non-edit priority calls).
    const keptEdits = editIndices.slice(-maxItems);
    omittedEditCount = editIndices.length - keptEdits.length;
    for (const idx of keptEdits) keptIndices.add(idx);

    // Tier 2: Preserve most recent verification/shell/process calls.
    let remaining = maxItems - keptIndices.size;
    if (remaining > 0) {
      const keptChecks = checkIndices.slice(-remaining);
      omittedCheckCount = checkIndices.length - keptChecks.length;
      for (const idx of keptChecks) keptIndices.add(idx);
      remaining = maxItems - keptIndices.size;
    } else {
      omittedCheckCount = checkIndices.length;
    }

    // Tier 3: Fill remaining slots with most recent non-priority calls.
    if (remaining > 0) {
      for (const idx of otherIndices.slice(-remaining)) keptIndices.add(idx);
    }

    bounded = entries.filter((_, idx) => keptIndices.has(idx));
  }

  if (omittedEditCount > 0) incompleteReasons.add('edit_evidence_truncated');
  if (omittedCheckCount > 0) incompleteReasons.add('verification_evidence_truncated');

  const omittedCount = entries.length - bounded.length;
  const meta: CodemodeNestedEvidenceMeta = {
    ...(options?.parentTaskId ? { parentTaskId: options.parentTaskId } : {}),
    totalCalls: entries.length,
    truncated: omittedCount > 0,
    omittedCount,
    omittedEditCount,
    hasEdit: editIndices.length > 0,
    ...(!editSeqAmbiguous && maxEditEndSeq !== undefined ? { maxEditEndSeq } : {}),
    hasIncompleteEvidence: incompleteReasons.size > 0,
    ...(incompleteReasons.size > 0 ? { incompleteReasons: [...incompleteReasons] } : {}),
  };

  return { entries: bounded, meta };
}

/** Caps a list of nested evidence entries while prioritizing edits and verification runs. */
export function boundNestedEvidenceList(
  entries: readonly CodemodeNestedEvidence[],
  maxItems = MAX_NESTED_EVIDENCE_ITEMS,
): CodemodeNestedEvidence[] {
  return boundNestedEvidenceWithMeta(entries, { maxItems }).entries;
}

/** Validates and parses `details.nestedEvidence` from a `codemode` `pi.tool-result` entry. */
export function parseCodemodeNestedEvidence(raw: unknown): CodemodeNestedEvidence[] {
  if (!Array.isArray(raw)) return [];
  const parsed: CodemodeNestedEvidence[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (typeof item.isError !== 'boolean' || !isRecord(item.arguments)) continue;
    if (typeof item.nestedCallId !== 'string' || !/\/c[1-9]\d*$/.test(item.nestedCallId)) continue;
    if (Object.values(item.arguments).some(arg => typeof arg !== 'string')) continue;
    if (typeof item.toolName !== 'string' || !item.toolName) continue;
    const args: Record<string, string> = {};
    if (isRecord(item.arguments)) {
      for (const [k, v] of Object.entries(item.arguments)) {
        if (typeof v === 'string') args[k] = v;
      }
    }
    const observedChanges = Array.isArray(item.observedChanges)
      ? item.observedChanges.filter((v): v is string => typeof v === 'string' && v.length > 0)
      : undefined;
    const fileStates = Array.isArray(item.fileStates)
      ? item.fileStates.filter(
          (v): v is CodemodeNestedFileState =>
            isRecord(v) && typeof v.path === 'string' && typeof v.fingerprint === 'string',
        )
      : undefined;
    const processDetails = isRecord(item.processDetails)
      ? {
          ...(typeof item.processDetails.id === 'string' ? { id: item.processDetails.id } : {}),
          ...(typeof item.processDetails.status === 'string' ? { status: item.processDetails.status } : {}),
          ...(typeof item.processDetails.command === 'string' ? { command: item.processDetails.command } : {}),
          ...(typeof item.processDetails.signal === 'string' ? { signal: item.processDetails.signal } : {}),
        }
      : undefined;
    parsed.push({
      ...(typeof item.executionId === 'string' && item.executionId ? { executionId: item.executionId } : {}),
      ...(typeof item.parentTaskId === 'string' && item.parentTaskId ? { parentTaskId: item.parentTaskId } : {}),
      ...(typeof item.nestedTaskId === 'string' && item.nestedTaskId ? { nestedTaskId: item.nestedTaskId } : {}),
      nestedCallId: item.nestedCallId,
      toolName: item.toolName,
      arguments: args,
      isError: item.isError,
      ...(item.uncertainEffect === true ? { uncertainEffect: true } : {}),
      exitCode: typeof item.exitCode === 'number' && Number.isFinite(item.exitCode) ? item.exitCode : null,
      outputSnippet: typeof item.outputSnippet === 'string' ? item.outputSnippet : '',
      timestamp: typeof item.timestamp === 'number' && Number.isFinite(item.timestamp) ? item.timestamp : 0,
      ...(typeof item.startSeq === 'number' && Number.isFinite(item.startSeq) ? { startSeq: item.startSeq } : {}),
      ...(typeof item.endSeq === 'number' && Number.isFinite(item.endSeq) ? { endSeq: item.endSeq } : {}),
      ...(item.orderAmbiguous === true ? { orderAmbiguous: true } : {}),
      ...(observedChanges && observedChanges.length > 0 ? { observedChanges } : {}),
      ...(item.observedChangesTruncated === true ? { observedChangesTruncated: true } : {}),
      ...(fileStates && fileStates.length > 0 ? { fileStates } : {}),
      ...(processDetails && Object.keys(processDetails).length > 0 ? { processDetails } : {}),
      ...(item.memoryError === true ? { memoryError: true } : {}),
      ...(typeof item.commandEligibleForCheck === 'boolean'
        ? { commandEligibleForCheck: item.commandEligibleForCheck }
        : {}),
      ...(typeof item.commandMatchesKnownCheck === 'boolean'
        ? { commandMatchesKnownCheck: item.commandMatchesKnownCheck }
        : {}),
      ...(typeof item.commandDigest === 'string' && item.commandDigest
        ? { commandDigest: item.commandDigest }
        : {}),
      ...(item.commandTruncated === true ? { commandTruncated: true } : {}),
    });
  }
  return parsed;
}

/** Validates and parses `details.nestedEvidenceMeta` from a `codemode` `pi.tool-result` entry. */
export function parseCodemodeNestedEvidenceMeta(raw: unknown): CodemodeNestedEvidenceMeta | undefined {
  if (!isRecord(raw)) return undefined;
  if (typeof raw.totalCalls !== 'number' || !Number.isFinite(raw.totalCalls)) return undefined;
  const incompleteReasons = Array.isArray(raw.incompleteReasons)
    ? raw.incompleteReasons.filter((r): r is string => typeof r === 'string' && r.length > 0)
    : undefined;
  return {
    ...(typeof raw.parentTaskId === 'string' && raw.parentTaskId ? { parentTaskId: raw.parentTaskId } : {}),
    totalCalls: raw.totalCalls,
    truncated: Boolean(raw.truncated),
    omittedCount: typeof raw.omittedCount === 'number' && Number.isFinite(raw.omittedCount) ? raw.omittedCount : 0,
    omittedEditCount:
      typeof raw.omittedEditCount === 'number' && Number.isFinite(raw.omittedEditCount) ? raw.omittedEditCount : 0,
    hasEdit: Boolean(raw.hasEdit),
    ...(typeof raw.maxEditEndSeq === 'number' && Number.isFinite(raw.maxEditEndSeq)
      ? { maxEditEndSeq: raw.maxEditEndSeq }
      : {}),
    hasIncompleteEvidence: Boolean(raw.hasIncompleteEvidence),
    ...(incompleteReasons && incompleteReasons.length > 0 ? { incompleteReasons } : {}),
  };
}
