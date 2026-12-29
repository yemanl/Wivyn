import type { NestedToolExecutionResult, ToolExecutionResult } from '@earendil-works/pi-durable';
import { parseCodemodeSource } from '@earendil-works/pi-codemode/source';
import { detectSecrets } from './mind-secrets.js';
import { boundMetadataString } from './tool-output.js';

export const CODEMODE_TOOL_NAME = 'codemode';
export const DEFAULT_CODEMODE_TIMEOUT_MS = 60_000;
export const MAX_CODEMODE_TIMEOUT_MS = 300_000;
export const DEFAULT_CODEMODE_MEMORY_LIMIT_BYTES = 64 * 1024 * 1024;
export const MAX_CODEMODE_OUTPUT_CHARS = 32_000;
export const MAX_NESTED_EVIDENCE_ITEMS = 200;

const MAX_PATH_OR_CMD_CHARS = 1_024;
const MAX_ARG_CHARS = 500;
const MAX_OUTPUT_SNIPPET_CHARS = 300;
const MAX_OBSERVED_CHANGES = 100;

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
  readonly nestedCallId: string;
  readonly toolName: string;
  readonly arguments: Record<string, string>;
  readonly isError: boolean;
  readonly exitCode: number | null;
  readonly outputSnippet: string;
  readonly timestamp: number;
  readonly startSeq?: number;
  readonly endSeq?: number;
  readonly observedChanges?: readonly string[];
  readonly fileStates?: readonly CodemodeNestedFileState[];
  readonly processDetails?: CodemodeNestedProcessDetails;
  readonly memoryError?: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Fallback single-pass Tier A secret redaction when the MCP module is disabled. */
export function redactTierAText(text: string): string {
  if (!text) return text;
  const spans = detectSecrets(text)
    .filter(span => span.tier === 'tier_a')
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

/**
 * Normalizes a `codemode` script's `// @options:` header so every script gets a bounded wall
 * timeout (`defaultTimeoutMs` when omitted, clamped to `maxTimeoutMs` when larger).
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
    if (parsed.options.maxOutputTokens !== undefined) {
      normalizedOptions.max_output_tokens = parsed.options.maxOutputTokens;
    }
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
    captured[key] = boundMetadataString(redact(val), maxLen);
  }
  return captured;
}

function extractProcessDetails(
  toolName: string,
  details: Record<string, unknown> | undefined,
  redact: (text: string) => string,
): CodemodeNestedProcessDetails | undefined {
  if (toolName !== 'process_start' && toolName !== 'process_output') return undefined;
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

function extractShellChanges(
  toolName: string,
  details: Record<string, unknown> | undefined,
  redact: (text: string) => string,
): {
  readonly observedChanges?: readonly string[];
  readonly fileStates?: readonly CodemodeNestedFileState[];
} {
  if (toolName !== 'bash' || !details) return {};
  const observedChanges = Array.isArray(details.observedChanges)
    ? details.observedChanges
        .filter((item): item is string => typeof item === 'string' && item.length > 0)
        .slice(0, MAX_OBSERVED_CHANGES)
        .map(p => boundMetadataString(redact(p), MAX_PATH_OR_CMD_CHARS))
    : undefined;
  const fileStates = Array.isArray(details.fileStates)
    ? details.fileStates
        .filter(
          (item): item is { path: string; fingerprint: string } =>
            isRecord(item) && typeof item.path === 'string' && typeof item.fingerprint === 'string',
        )
        .slice(0, MAX_OBSERVED_CHANGES)
        .map(item => ({
          path: boundMetadataString(redact(item.path), MAX_PATH_OR_CMD_CHARS),
          fingerprint: boundMetadataString(redact(item.fingerprint), 256),
        }))
    : undefined;
  return {
    ...(observedChanges && observedChanges.length > 0 ? { observedChanges } : {}),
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
  if (toolName === 'bash' || toolName === 'process_start' || toolName === 'process_output') {
    const parsed = parseExitCodeFromText(outputText);
    if (parsed !== null) return parsed;
    if (toolName === 'bash') return isError ? 1 : 0;
  }
  return null;
}

/** Builds a bounded, redacted `CodemodeNestedEvidence` item from a live `ToolTask` `afterTool` result. */
export function buildNestedEvidenceFromToolResult(params: {
  readonly nestedCallId: string;
  readonly toolName: string;
  readonly rawArgs: unknown;
  readonly result: ToolExecutionResult;
  readonly timestamp: number;
  readonly startSeq?: number | undefined;
  readonly endSeq?: number | undefined;
  readonly redact: (text: string) => string;
}): CodemodeNestedEvidence {
  const { nestedCallId, toolName, rawArgs, result, timestamp, startSeq, endSeq, redact } = params;
  const isError = Boolean(result.isError);
  const details = isRecord(result.details) ? result.details : undefined;
  const outputText =
    extractTextFromContent(result.output) ||
    extractTextFromStructuredOutput(result.structuredOutput);
  const exitCode = resolveExitCode(toolName, isError, result.structuredOutput, details, outputText);
  const processDetails = extractProcessDetails(toolName, details, redact);
  const shellChanges = extractShellChanges(toolName, details, redact);
  const memoryError = toolName === 'memory_recall' && Boolean(details?.error) ? true : undefined;

  return {
    nestedCallId,
    toolName,
    arguments: captureArguments(rawArgs, redact),
    isError,
    exitCode,
    outputSnippet: boundMetadataString(redact(outputText.trim()), MAX_OUTPUT_SNIPPET_CHARS),
    timestamp,
    ...(startSeq !== undefined ? { startSeq } : {}),
    ...(endSeq !== undefined ? { endSeq } : {}),
    ...shellChanges,
    ...(processDetails ? { processDetails } : {}),
    ...(memoryError ? { memoryError } : {}),
  };
}

/**
 * Reconstructs a `CodemodeNestedEvidence` item from a durably stored `NestedCallDoc` result
 * (used when a `codemode` script resumes after a process restart and replays already-finished calls).
 */
export function buildNestedEvidenceFromStoredResult(params: {
  readonly nestedCallId: string;
  readonly toolName: string;
  readonly rawArgs: unknown;
  readonly stored: NestedToolExecutionResult;
  readonly timestamp: number;
  readonly startSeq?: number | undefined;
  readonly endSeq?: number | undefined;
  readonly redact: (text: string) => string;
}): CodemodeNestedEvidence {
  const { nestedCallId, toolName, rawArgs, stored, timestamp, startSeq, endSeq, redact } = params;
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
  const memoryError = toolName === 'memory_recall' && Boolean(details?.error) ? true : undefined;

  return {
    nestedCallId,
    toolName,
    arguments: captureArguments(rawArgs, redact),
    isError,
    exitCode,
    outputSnippet: boundMetadataString(redact(outputText.trim()), MAX_OUTPUT_SNIPPET_CHARS),
    timestamp,
    ...(startSeq !== undefined ? { startSeq } : {}),
    ...(endSeq !== undefined ? { endSeq } : {}),
    ...shellChanges,
    ...(processDetails ? { processDetails } : {}),
    ...(memoryError ? { memoryError } : {}),
  };
}

/** Caps a list of nested evidence entries while prioritizing edits and verification runs. */
export function boundNestedEvidenceList(
  entries: readonly CodemodeNestedEvidence[],
  maxItems = MAX_NESTED_EVIDENCE_ITEMS,
): CodemodeNestedEvidence[] {
  if (entries.length <= maxItems) return [...entries];
  const priorityTools = new Set(['write', 'edit', 'bash', 'process_start', 'process_output']);
  const priorityIndices = new Set<number>();
  for (let i = 0; i < entries.length; i++) {
    if (priorityTools.has(entries[i]!.toolName)) priorityIndices.add(i);
  }
  const keptIndices = new Set<number>();
  // Keep priority entries (newest first if priority entries alone exceed maxItems)
  const priorityList = [...priorityIndices];
  for (const idx of priorityList.slice(-maxItems)) {
    keptIndices.add(idx);
  }
  // Fill remaining slots with most recent non-priority entries
  let remaining = maxItems - keptIndices.size;
  for (let i = entries.length - 1; i >= 0 && remaining > 0; i--) {
    if (!keptIndices.has(i)) {
      keptIndices.add(i);
      remaining -= 1;
    }
  }
  return entries.filter((_, idx) => keptIndices.has(idx));
}

/** Validates and parses `details.nestedEvidence` from a `codemode` `pi.tool-result` entry. */
export function parseCodemodeNestedEvidence(raw: unknown): CodemodeNestedEvidence[] {
  if (!Array.isArray(raw)) return [];
  const parsed: CodemodeNestedEvidence[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (typeof item.nestedCallId !== 'string' || !item.nestedCallId) continue;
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
      nestedCallId: item.nestedCallId,
      toolName: item.toolName,
      arguments: args,
      isError: Boolean(item.isError),
      exitCode: typeof item.exitCode === 'number' && Number.isFinite(item.exitCode) ? item.exitCode : null,
      outputSnippet: typeof item.outputSnippet === 'string' ? item.outputSnippet : '',
      timestamp: typeof item.timestamp === 'number' && Number.isFinite(item.timestamp) ? item.timestamp : 0,
      ...(typeof item.startSeq === 'number' && Number.isFinite(item.startSeq) ? { startSeq: item.startSeq } : {}),
      ...(typeof item.endSeq === 'number' && Number.isFinite(item.endSeq) ? { endSeq: item.endSeq } : {}),
      ...(observedChanges && observedChanges.length > 0 ? { observedChanges } : {}),
      ...(fileStates && fileStates.length > 0 ? { fileStates } : {}),
      ...(processDetails && Object.keys(processDetails).length > 0 ? { processDetails } : {}),
      ...(item.memoryError === true ? { memoryError: true } : {}),
    });
  }
  return parsed;
}
