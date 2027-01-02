import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { CodemodeResult } from '@earendil-works/pi-codemode';
import {
  NestedCallDoc,
  type JsonObject,
  type NestedToolExecutionResult,
  type TaskId,
  type ToolExecutionApi,
  type ToolExecutionResult,
  type ToolTaskInput,
} from '@earendil-works/pi-durable';
import type { CodemodeNestedCall } from '@earendil-works/pi-durable/codemode';
import {
  boundNestedEvidenceWithMeta,
  buildNestedEvidenceFromStoredResult,
  formatSanitizedArgsPreview,
  sanitizeCodemodeCallRow,
  type CodemodeNestedEvidence,
  type CodemodeNestedEvidenceMeta,
} from '../../runtime/codemode-evidence.js';
import { BACKGROUND_CONTEXT, defineDoc, type ModuleTool } from '../../runtime/module.js';
import { isTrustedSpillPath, writeManagedSpillArtifact } from '../../runtime/tool-output.js';

export type CodemodeExecutionEnv = NonNullable<ToolExecutionApi['env']>;

export type CodemodeTaskEvidenceState = {
  nextSeq: number;
  /** Map of `nestedTaskId` -> durable `startSeq` recorded in `beforeTool`. */
  starts: Record<string, number>;
  /** Map of nested call key (`c1`, `c2`, ...) -> sanitized args preview built from complete args (H6). */
  argPreviews: Record<string, string>;
  /** Map of `nestedTaskId` -> durable nested call evidence recorded in `afterTool` (H3/H5). */
  entries: Record<string, JsonObject>;
};

// Task scope keeps exact ordering available through parent afterTool, including a restart
// before terminal settlement. Pi retires it together with the parent task.
export const CodemodeEvidenceDoc = defineDoc<CodemodeTaskEvidenceState>({
  kind: 'wivyn.codemode.evidence',
  version: 1,
  scope: 'task',
  initial: () => ({ nextSeq: 0, starts: {}, argPreviews: {}, entries: {} }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

export const IssuedDoc = defineDoc<{ count: number }>({
  kind: 'wivyn.codemode.issued',
  version: 1,
  scope: 'task',
  initial: () => ({ count: 0 }),
  checkpointWhen: () => false,
});

export type Redactors = {
  readonly redactText: (text: string, generatedNumbers?: readonly { start: number; end: number }[]) => string;
  readonly redactValue: <T>(value: T) => T;
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isNestedToolTaskInput(
  value: unknown,
): value is Extract<ToolTaskInput, { readonly kind: 'nested' }> {
  return isRecord(value) && value.kind === 'nested' && isRecord(value.call);
}

export function parseNestedCallKey(nestedCallId: string): string | undefined {
  const match = /\/(c\d+)$/.exec(nestedCallId);
  return match?.[1];
}

export function parseNestedCallNumber(nestedCallId: string): number {
  const match = /\/c(\d+)$/.exec(nestedCallId);
  if (!match) return Number.MAX_SAFE_INTEGER;
  const n = Number.parseInt(match[1]!, 10);
  return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
}

export function isPotentiallyMutatingToolName(toolName: string): boolean {
  return (
    toolName === 'apply_patch' ||
    toolName === 'write' ||
    toolName === 'edit' ||
    toolName === 'bash' ||
    toolName === 'process_start' ||
    toolName === 'write_stdin' ||
    toolName === 'connector_call' ||
    toolName === 'memory_write' ||
    toolName === 'memory_forget'
  );
}

// Keys are addresses in QuickJS. Never rename them or merge two redacted keys.
// A sensitive address is never durable, so load and delete see an absent key.
export function safeStore(values: Record<string, unknown>, redactors: Redactors) {
  return redactors.redactValue(
    Object.fromEntries(Object.entries(values).filter(([key]) => redactors.redactText(key) === key)),
  );
}

/**
 * Redacts all script-produced text, return values, error messages/stacks, and `storeWrites`
 * BEFORE Pi Durable's `formatResult`, temp-file writing, or `CodemodeRunDoc.result` commit (H1).
 */
export function redactCodemodeRunResult(result: CodemodeResult, redactors: Redactors): CodemodeResult {
  const { redactText, redactValue } = redactors;
  const output = result.output.map(item =>
    item.type === 'text' ? { ...item, text: redactText(item.text) } : item,
  );
  if (result.ok) {
    return {
      ...result,
      output,
      value: result.value === undefined ? undefined : redactValue(result.value),
      storeWrites: {
        set: safeStore(result.storeWrites.set, redactors) as typeof result.storeWrites.set,
        delete: result.storeWrites.delete.filter(key => redactText(key) === key),
      },
    };
  }
  return {
    ...result,
    output,
    error: {
      ...result.error,
      message: redactText(result.error.message),
      ...(result.error.name !== undefined ? { name: redactText(result.error.name) } : {}),
      ...(result.error.stack !== undefined ? { stack: redactText(result.error.stack) } : {}),
    },
  };
}

export function sanitizeCallsDisplay(
  rawCalls: readonly unknown[],
  redactors: Redactors,
  argPreviews?: Readonly<Record<string, string>>,
): CodemodeNestedCall[] {
  const out: CodemodeNestedCall[] = [];
  for (const raw of rawCalls) {
    const id = isRecord(raw) && typeof raw.id === 'number' ? raw.id : undefined;
    const key = id !== undefined ? `c${id}` : undefined;
    const fullSanitizedArgsPreview = key !== undefined ? argPreviews?.[key] : undefined;
    const sanitized = sanitizeCodemodeCallRow(raw, {
      redactText: redactors.redactText,
      redactValue: redactors.redactValue,
      fullSanitizedArgsPreview,
    });
    if (sanitized) out.push(sanitized);
  }
  return out;
}

/**
 * Sanitizes a `CodemodeRunDoc.result` object IN PLACE inside `api.commit()` BEFORE Chord persists
 * it to SQLite (H1 + H6).
 */
export function sanitizeStoredCodemodeResultInPlace(
  storedResult: Record<string, unknown>,
  redactors: Redactors,
  previews: Readonly<Record<string, string>>,
): void {
  const { redactText } = redactors;
  if (Array.isArray(storedResult.output)) {
    storedResult.output = storedResult.output.map(block => {
      if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
        return { ...block, text: redactText(block.text) };
      }
      return block;
    });
  }
  if (Array.isArray(storedResult.diagnostics)) {
    storedResult.diagnostics = storedResult.diagnostics.map(diag => {
      if (isRecord(diag) && typeof diag.message === 'string') {
        return { ...diag, message: redactText(diag.message) };
      }
      return diag;
    });
  }
  if (isRecord(storedResult.details)) {
    const nextDetails: Record<string, unknown> = { ...storedResult.details };
    if (Array.isArray(nextDetails.calls)) {
      nextDetails.calls = sanitizeCallsDisplay(nextDetails.calls, redactors, previews);
    }
    if (
      typeof nextDetails.fullOutputPath === 'string' &&
      nextDetails.fullOutputPath.startsWith('wivyn-mem://')
    ) {
      delete nextDetails.fullOutputPath;
    }
    storedResult.details = nextDetails;
  }
}

// Only generated digits are exempt from Tier A detection. Exact-secret matching
// always sees the complete original string.
export function redactManagedText(
  text: string,
  paths: readonly string[],
  dirs: readonly string[],
  redact: Redactors['redactText'],
) {
  const ranges: { start: number; end: number }[] = [];
  for (const path of paths) {
    if (!isTrustedSpillPath(path, dirs)) continue;
    const root = dirs.find(dir => path.startsWith(dir + '/'));
    if (!root) continue;
    const relative = path.slice(root.length + 1);
    const match =
      /^(?:codemode|connector-[\w.-]+)-(\d{13})-[0-9a-f]{8}\.txt$/.exec(relative) ??
      /^codemode-(\d+)-[0-9a-f-]{36}\/image-\d+\.\w+$/.exec(relative);
    if (!match) continue;
    const offset =
      root.length + 1 + (relative.endsWith('.txt') ? relative.lastIndexOf(match[1]!) : 'codemode-'.length);
    for (let i = text.indexOf(path); i >= 0; i = text.indexOf(path, i + path.length)) {
      ranges.push({ start: i + offset, end: i + offset + match[1]!.length });
    }
  }
  return redact(text, ranges);
}

/**
 * Final sanitization pass over a `ToolExecutionResult` (used in `afterTool` for `codemode` and
 * nested `connector_call` results so `PreToolUse` blocks, `PostToolUse` hook additions, and thrown
 * error diagnostics never leak secrets — H9).
 * Preserves Core-generated `details.spillPath` / `details.artifactPaths` spans so millisecond
 * timestamps in managed filenames are never corrupted by Luhn payment-card heuristics.
 */
export function sanitizeToolResultFinal(
  result: ToolExecutionResult,
  redactors: Redactors,
  options?: {
    readonly argPreviews?: Readonly<Record<string, string>>;
    readonly dirs?: readonly string[];
    readonly sanitizeStructuredOutput?: boolean;
  },
): ToolExecutionResult {
  const { redactText, redactValue } = redactors;
  const trustedPaths: string[] = [];
  if (isRecord(result.details)) {
    if (typeof result.details.spillPath === 'string' && result.details.spillPath.length > 0) {
      trustedPaths.push(result.details.spillPath);
    }
    if (Array.isArray(result.details.artifactPaths)) {
      for (const p of result.details.artifactPaths) {
        if (typeof p === 'string' && p.length > 0) trustedPaths.push(p);
      }
    }
  }

  const output = Array.isArray(result.output)
    ? result.output.map(block =>
        block.type === 'text'
          ? { ...block, text: redactManagedText(block.text, trustedPaths, options?.dirs ?? [], redactText) }
          : block,
      )
    : result.output;

  const diagnostics = result.diagnostics?.map(diag => ({
    ...diag,
    message: redactText(diag.message),
  }));

  const structuredOutput =
    options?.sanitizeStructuredOutput && result.structuredOutput !== undefined
      ? (redactValue(result.structuredOutput) as ToolExecutionResult['structuredOutput'])
      : result.structuredOutput;

  let details = result.details;
  if (isRecord(details)) {
    const nextDetails: Record<string, unknown> = { ...details };
    if (Array.isArray(nextDetails.calls) && options?.argPreviews) {
      nextDetails.calls = sanitizeCallsDisplay(nextDetails.calls, redactors, options?.argPreviews);
    }
    if (typeof nextDetails.spillError === 'string') {
      nextDetails.spillError = redactText(nextDetails.spillError);
    }
    details = (
      options?.sanitizeStructuredOutput ? redactValue(nextDetails) : nextDetails
    ) as ToolExecutionResult['details'];
    if (isRecord(details)) {
      const clean = (path: string) => redactManagedText(path, trustedPaths, options?.dirs ?? [], redactText);
      if (typeof nextDetails.spillPath === 'string') details.spillPath = clean(nextDetails.spillPath);
      if (Array.isArray(nextDetails.artifactPaths))
        details.artifactPaths = nextDetails.artifactPaths
          .filter((p): p is string => typeof p === 'string')
          .map(clean);
    }
  }

  return {
    ...result,
    ...(output !== undefined ? { output } : {}),
    ...(diagnostics !== undefined ? { diagnostics } : {}),
    ...(structuredOutput !== undefined ? { structuredOutput } : {}),
    ...(details !== undefined ? { details } : {}),
  };
}

/**
 * Collects authoritative nested-call evidence for a settled (or failed/aborted/diverged) `codemode`
 * task by combining task-scoped durable `CodemodeEvidenceDoc` records and Pi Durable's `NestedCallDoc`
 * + `TaskRecord` records (H2, H3, H5).
 */
export async function collectNestedEvidence(params: {
  readonly parentTaskId: TaskId;
  readonly parentCallId: string;
  readonly rawCalls: readonly CodemodeNestedCall[];
  readonly now: () => number;
  readonly snapshot: ToolExecutionApi['snapshot'];
  readonly getTask: (
    id: TaskId,
    context: Parameters<ModuleTool['execute']>[2],
  ) => Promise<Awaited<ReturnType<ToolExecutionApi['getTask']>>>;
  readonly callCtx: Parameters<ModuleTool['execute']>[2];
  readonly redactors: Redactors;
}): Promise<{
  readonly entries: CodemodeNestedEvidence[];
  readonly meta: CodemodeNestedEvidenceMeta;
  readonly argPreviews: Record<string, string>;
}> {
  const { parentTaskId, parentCallId, rawCalls, now, snapshot, getTask, callCtx, redactors } = params;
  const parentTaskKey = String(parentTaskId);
  const readCtx = callCtx.abortSignal?.aborted ? BACKGROUND_CONTEXT : callCtx;

  const incompleteReasons: string[] = [];
  let evidenceRun: CodemodeTaskEvidenceState | undefined;
  try {
    evidenceRun = await snapshot(CodemodeEvidenceDoc, parentTaskId, readCtx);
  } catch {
    incompleteReasons.push('evidence_doc_read_failed');
  }

  const argPreviews: Record<string, string> = { ...(evidenceRun?.argPreviews ?? {}) };
  const byKey = new Map<string, CodemodeNestedEvidence>();

  if (evidenceRun) {
    for (const [nestedTaskKey, rawItem] of Object.entries(evidenceRun.entries)) {
      const item = rawItem as unknown as CodemodeNestedEvidence;
      const key = item.nestedTaskId ?? nestedTaskKey;
      byKey.set(key, item);
    }
  }

  const candidateIds = new Set<number>();
  for (const c of rawCalls) {
    if (typeof c.id === 'number' && Number.isFinite(c.id) && c.id > 0) {
      candidateIds.add(c.id);
    }
  }
  // Globals consume IDs too. Pi commits its high-water mark before launching any call.
  try {
    const issued = await snapshot(IssuedDoc, parentTaskId, readCtx);
    if (!issued) incompleteReasons.push('issued_count_unavailable');
    else for (let id = 1; id <= issued.count; id++) candidateIds.add(id);
  } catch {
    incompleteReasons.push('issued_count_unavailable');
  }

  const sortedIds = [...candidateIds].sort((a, b) => a - b);
  for (const id of sortedIds) {
    const callKey = `c${id}`;
    const nestedCallId = `${parentCallId}/${callKey}`;

    let member: { taskId?: TaskId; kind?: string; result?: unknown } | undefined;
    try {
      member = await snapshot(NestedCallDoc, parentTaskId, callKey, readCtx);
    } catch {
      incompleteReasons.push('nested_call_snapshot_failed');
      continue;
    }

    if (member?.taskId === undefined) {
      const row = rawCalls.find(c => c.id === id);
      if (row && row.status === 'cancelled' && isPotentiallyMutatingToolName(row.name)) {
        incompleteReasons.push('cancelled_nested_call_unknown_state');
      }
      continue;
    }
    if (member.kind === 'task') continue;

    const nestedTaskKey = String(member.taskId);
    const existing = byKey.get(nestedTaskKey);
    if (existing && callKey in argPreviews) continue;

    let taskRec: Awaited<ReturnType<ToolExecutionApi['getTask']>> | undefined;
    try {
      taskRec = await getTask(member.taskId, readCtx);
    } catch {
      incompleteReasons.push('nested_task_read_failed');
    }

    if (taskRec && isNestedToolTaskInput(taskRec.input) && !(callKey in argPreviews)) {
      argPreviews[callKey] = formatSanitizedArgsPreview(
        taskRec.input.call.arguments,
        redactors.redactValue,
        redactors.redactText,
      );
    }

    if (existing) {
      continue;
    }

    if (member.result !== undefined) {
      if (!taskRec || !isNestedToolTaskInput(taskRec.input)) {
        incompleteReasons.push('nested_task_input_unavailable');
        continue;
      }
      const durableStart = evidenceRun?.starts?.[nestedTaskKey];
      const reconstructed = buildNestedEvidenceFromStoredResult({
        executionId: `${parentTaskKey}:${nestedTaskKey}`,
        parentTaskId: parentTaskKey,
        nestedTaskId: nestedTaskKey,
        nestedCallId,
        toolName: taskRec.input.call.name,
        rawArgs: taskRec.input.call.arguments,
        stored: member.result as NestedToolExecutionResult,
        timestamp: taskRec.endedAt ?? now(),
        ...(durableStart !== undefined ? { startSeq: durableStart } : {}),
        orderAmbiguous: true,
        redact: redactors.redactText,
      });
      byKey.set(nestedTaskKey, reconstructed);
    } else {
      const toolName =
        taskRec && isNestedToolTaskInput(taskRec.input)
          ? taskRec.input.call.name
          : rawCalls.find(c => c.id === id)?.name;
      const checkpointPhase =
        isRecord(taskRec?.state) && isRecord(taskRec.state.checkpoint)
          ? taskRec.state.checkpoint.phase
          : undefined;
      if (!toolName || (isPotentiallyMutatingToolName(toolName) && checkpointPhase !== 'call')) {
        incompleteReasons.push('unsettled_mutating_nested_call');
      }
    }
  }

  if (evidenceRun) {
    for (const startedTaskKey of Object.keys(evidenceRun.starts)) {
      if (!byKey.has(startedTaskKey)) {
        incompleteReasons.push('started_nested_call_missing_completion');
      }
    }
  }

  for (const item of byKey.values()) {
    if (item.uncertainEffect && isPotentiallyMutatingToolName(item.toolName))
      incompleteReasons.push('interrupted_mutation');
  }

  const ordered = [...byKey.values()].sort((a, b) => {
    const aEnd = a.endSeq ?? Number.MAX_SAFE_INTEGER;
    const bEnd = b.endSeq ?? Number.MAX_SAFE_INTEGER;
    if (aEnd !== bEnd) return aEnd - bEnd;
    const aStart = a.startSeq ?? Number.MAX_SAFE_INTEGER;
    const bStart = b.startSeq ?? Number.MAX_SAFE_INTEGER;
    if (aStart !== bStart) return aStart - bStart;
    return (
      parseNestedCallNumber(a.nestedCallId) - parseNestedCallNumber(b.nestedCallId) ||
      a.nestedCallId.localeCompare(b.nestedCallId)
    );
  });

  const { entries, meta } = boundNestedEvidenceWithMeta(ordered, {
    parentTaskId: parentTaskKey,
    extraIncompleteReasons: incompleteReasons,
  });

  return { entries, meta, argPreviews };
}

/**
 * Capture Pi's complete sanitized spill for the run transaction. Images go directly
 * to immutable managed files, and the same transaction records their paths.
 */
export function wrapCodemodeExecutionEnv(
  baseEnv: CodemodeExecutionEnv | undefined,
  params: {
    readonly dataDirectory: string | undefined;
    readonly conversationId: string | number | undefined;
    readonly parentTaskKey: string;
    readonly savedArtifacts: string[];
    readonly onOutputTextCaptured: (text: string) => void;
    readonly redactText: (text: string) => string;
  },
): CodemodeExecutionEnv | undefined {
  if (!baseEnv) return undefined;
  const subDir = `codemode-${params.parentTaskKey}-${randomUUID()}`;
  const dataDirectory = params.dataDirectory;
  const virtualDir = `wivyn-mem://codemode-${params.parentTaskKey}`;
  const makeFileError = (err: unknown, path?: string) => {
    const error = new Error(err instanceof Error ? err.message : String(err)) as Error & {
      code: 'unknown';
      path?: string;
    };
    error.name = 'FileError';
    error.code = 'unknown';
    if (path) error.path = path;
    return error;
  };

  return {
    ...baseEnv,
    async createTempDir(prefix, callCtx) {
      if (prefix?.startsWith('pi-codemode-')) {
        return { ok: true, value: virtualDir };
      }
      return baseEnv.createTempDir(prefix, callCtx);
    },
    async writeFile(filePath, data, callCtx) {
      if (filePath.startsWith(`${virtualDir}/`)) {
        try {
          const name = basename(filePath);
          if (name === 'output.txt') {
            const text =
              typeof data === 'string'
                ? params.redactText(data)
                : params.redactText(Buffer.from(data).toString('utf8'));
            params.onOutputTextCaptured(text);
            return { ok: true, value: undefined };
          }
          if (!dataDirectory) throw new Error('Managed output directory unavailable');
          const writtenPath = await writeManagedSpillArtifact({
            dataDirectory,
            conversationId: params.conversationId,
            subDir,
            fileName: name,
            data,
          });
          if (!params.savedArtifacts.includes(writtenPath)) {
            params.savedArtifacts.push(writtenPath);
          }
          return { ok: true, value: undefined };
        } catch (err) {
          return { ok: false, error: makeFileError(err, filePath) };
        }
      }
      return baseEnv.writeFile(filePath, data, callCtx);
    },
  };
}
