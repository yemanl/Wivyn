import { readFile, rmdir, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { CodemodeSandbox } from '@earendil-works/pi-codemode';
import {
  NestedCallDoc,
  ToolTask,
  type ConversationId,
  type NestedToolExecutionResult,
  type ToolExecutionApi,
  type ToolExecutionResult,
  type ToolTaskInput,
} from '@earendil-works/pi-durable';
import {
  createCodemodeExtension,
  type CodemodeNestedCall,
  type CodemodeToolDetails,
} from '@earendil-works/pi-durable/codemode';
import {
  boundNestedEvidenceList,
  buildNestedEvidenceFromStoredResult,
  buildNestedEvidenceFromToolResult,
  CODEMODE_TOOL_NAME,
  DEFAULT_CODEMODE_MEMORY_LIMIT_BYTES,
  DEFAULT_CODEMODE_TIMEOUT_MS,
  MAX_CODEMODE_OUTPUT_CHARS,
  MAX_CODEMODE_TIMEOUT_MS,
  normalizeCodemodeSourceTimeout,
  redactTierAText,
  type CodemodeNestedEvidence,
} from '../../runtime/codemode-evidence.js';
import { defineModule, hook, section, type ModuleTool } from '../../runtime/module.js';
import {
  dataDirectoryFromModuleDir,
  PI_MAX_TOOL_OUTPUT_BYTES,
  PI_MAX_TOOL_OUTPUT_LINES,
  spillAndTruncate,
  truncateHeadTail,
} from '../../runtime/tool-output.js';

export { CODEMODE_TOOL_NAME };

const CODEMODE_GUIDANCE = [
  'Use `codemode` to run short JavaScript scripts that invoke your tools as `await tools.<name>(args)` when:',
  '- looping over many files or paths to inspect, filter, or aggregate results,',
  '- filtering, joining, or summarizing large tool or connector outputs before returning a concise result, or',
  '- chaining 3+ dependent tool calls without intermediate model round-trips.',
  'Prefer direct tool calls for 1-2 simple calls or when direct streaming or diff presentation is clearest.',
  'Tools `ask_owner`, `plan_ready`, `task`, and `codemode` are model-only and cannot be called from scripts.',
].join('\n');

const PI_FULL_OUTPUT_NOTICE_RE = /\n*\[Full output: [^\]]+\]\s*$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNestedToolTaskInput(
  value: unknown,
): value is Extract<ToolTaskInput, { readonly kind: 'nested' }> {
  return isRecord(value) && value.kind === 'nested' && isRecord(value.call);
}

function parseNestedCallNumber(nestedCallId: string): number {
  const match = /\/c(\d+)$/.exec(nestedCallId);
  if (!match) return Number.MAX_SAFE_INTEGER;
  const n = Number.parseInt(match[1]!, 10);
  return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
}

/**
 * Durable Code Mode (ADR-0039): exposes the `codemode` tool powered by Pi Durable's replayable
 * QuickJS/WASM sandbox (`CodemodeSandbox`), capturing replay-safe nested-call evidence, enforcing
 * post-redaction output spilling (`0o600`, zero unredacted temp files on disk), and participating
 * cleanly in Wivyn's plan mode, subagent, hook, file-change, evidence, redaction, and context layers.
 */
export default defineModule(ctx => {
  const sandbox = new CodemodeSandbox({
    timeoutMs: DEFAULT_CODEMODE_TIMEOUT_MS,
    memoryLimitBytes: DEFAULT_CODEMODE_MEMORY_LIMIT_BYTES,
  });

  const baseExtension = createCodemodeExtension({
    sandbox,
    models: false,
  });

  const baseTool = baseExtension.tools?.[0];
  if (!baseTool) {
    throw new Error('codemode_base_tool_missing');
  }
  const baseSection = baseExtension.sections?.[0];

  /** Per-parent-callId map of live nested-call evidence captured by `afterTool`, keyed by `nestedCallId`. */
  const pendingEvidence = new Map<string, Map<string, CodemodeNestedEvidence>>();
  /** Per-parent-callId monotonic sequence counter + startSeq per `nestedCallId`. */
  const pendingSeq = new Map<string, { next: number; starts: Map<string, number> }>();

  const redactText = (text: string): string => {
    if (!text) return text;
    if (ctx.has('mcp')) return ctx.use('mcp').redactText(text);
    return redactTierAText(text);
  };

  const resolveConversationId = async (
    nativeId: ConversationId,
  ): Promise<string | number | undefined> => {
    if (ctx.has('conversations')) {
      const publicId = await ctx
        .use('conversations')
        .idOf(nativeId)
        .catch(() => undefined);
      if (publicId) return publicId;
    }
    return typeof nativeId === 'string' || typeof nativeId === 'number' ? nativeId : undefined;
  };

  function seqStateFor(parentCallId: string) {
    let state = pendingSeq.get(parentCallId);
    if (!state) {
      state = { next: 0, starts: new Map() };
      pendingSeq.set(parentCallId, state);
    }
    return state;
  }

  function clearPendingFor(parentCallId: string) {
    pendingEvidence.delete(parentCallId);
    pendingSeq.delete(parentCallId);
  }

  /**
   * Collects nested-call evidence for a settled `codemode` call by merging live `afterTool`
   * captures with durably persisted `NestedCallDoc` records (surviving restarts/replays without
   * dropping prior calls or double-counting).
   */
  async function collectNestedEvidence(
    api: ToolExecutionApi,
    calls: readonly CodemodeNestedCall[],
    callCtx: Parameters<ModuleTool['execute']>[2],
  ): Promise<CodemodeNestedEvidence[]> {
    const liveMap = pendingEvidence.get(api.callId);
    const byId = new Map<string, CodemodeNestedEvidence>();

    const sortedCalls = [...calls].sort((a, b) => a.id - b.id);
    // Assign deterministic sequence numbers for replayed calls that finished before this process
    // started, strictly preceding any live call sequences captured in this process.
    let minLiveSeq = Number.POSITIVE_INFINITY;
    if (liveMap) {
      for (const item of liveMap.values()) {
        if (item.startSeq !== undefined && item.startSeq < minLiveSeq) minLiveSeq = item.startSeq;
        if (item.endSeq !== undefined && item.endSeq < minLiveSeq) minLiveSeq = item.endSeq;
      }
    }
    const replayedShift = Number.isFinite(minLiveSeq) ? sortedCalls.length * 2 : 0;

    for (const c of sortedCalls) {
      if (c.status === 'cancelled') continue;
      const nestedCallId = `${api.callId}/c${c.id}`;
      const liveItem = liveMap?.get(nestedCallId);
      if (liveItem) {
        byId.set(nestedCallId, {
          ...liveItem,
          ...(liveItem.startSeq !== undefined ? { startSeq: liveItem.startSeq + replayedShift } : {}),
          ...(liveItem.endSeq !== undefined ? { endSeq: liveItem.endSeq + replayedShift } : {}),
        });
        continue;
      }

      // Replay recovery: reconstruct from Pi Durable's task-scoped `NestedCallDoc` + `TaskRecord`.
      const member = await api
        .snapshot(NestedCallDoc, api.taskId, `c${c.id}`, callCtx)
        .catch(() => undefined);
      if (member?.taskId === undefined || member.result === undefined) continue;
      const taskRec = await api.getTask(member.taskId, callCtx).catch(() => undefined);
      if (!taskRec || !isNestedToolTaskInput(taskRec.input)) continue;

      const startSeq = c.id * 2 - 1;
      const endSeq = c.id * 2;
      const reconstructed = buildNestedEvidenceFromStoredResult({
        nestedCallId,
        toolName: taskRec.input.call.name,
        rawArgs: taskRec.input.call.arguments,
        stored: member.result as NestedToolExecutionResult,
        timestamp: taskRec.endedAt ?? api.now(),
        startSeq,
        endSeq,
        redact: redactText,
      });
      byId.set(nestedCallId, reconstructed);
    }

    if (liveMap) {
      for (const [id, item] of liveMap) {
        if (!byId.has(id)) {
          byId.set(id, {
            ...item,
            ...(item.startSeq !== undefined ? { startSeq: item.startSeq + replayedShift } : {}),
            ...(item.endSeq !== undefined ? { endSeq: item.endSeq + replayedShift } : {}),
          });
        }
      }
    }

    const ordered = [...byId.values()].sort(
      (a, b) =>
        parseNestedCallNumber(a.nestedCallId) - parseNestedCallNumber(b.nestedCallId) ||
        a.nestedCallId.localeCompare(b.nestedCallId),
    );
    return boundNestedEvidenceList(ordered);
  }

  function redactNestedCallsDisplay(calls: readonly CodemodeNestedCall[]): CodemodeNestedCall[] {
    return calls.map(call => ({
      ...call,
      args: redactText(call.args),
      ...(call.error !== undefined ? { error: redactText(call.error) } : {}),
    }));
  }

  /**
   * Redacts the full script output (reading & removing any Pi-created unredacted `fullOutputPath`
   * temp file) and applies Wivyn's post-redaction head+tail `spillAndTruncate` (`0o600`).
   */
  async function finalizeCodemodeResult(
    rawResult: ToolExecutionResult,
    api: ToolExecutionApi,
    callCtx: Parameters<ModuleTool['execute']>[2],
    sourceMaxOutputTokens: number | undefined,
  ): Promise<ToolExecutionResult> {
    const rawDetails = isRecord(rawResult.details)
      ? (rawResult.details as Partial<CodemodeToolDetails> & Record<string, unknown>)
      : {};
    const rawCalls = Array.isArray(rawDetails.calls) ? (rawDetails.calls as CodemodeNestedCall[]) : [];
    const nestedEvidence = await collectNestedEvidence(api, rawCalls, callCtx);
    const redactedCalls = redactNestedCallsDisplay(rawCalls);

    const outputBlocks = Array.isArray(rawResult.output) ? rawResult.output : [];
    const imageBlocks = outputBlocks.filter(block => block.type !== 'text');
    const textBlocks = outputBlocks
      .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
      .map(block => block.text);

    const piFullOutputPath =
      typeof rawDetails.fullOutputPath === 'string' && rawDetails.fullOutputPath.length > 0
        ? rawDetails.fullOutputPath
        : undefined;

    let combinedRawText: string;
    if (piFullOutputPath) {
      let spilledBody: string | undefined;
      try {
        spilledBody = await readFile(piFullOutputPath, 'utf8');
      } catch {
        spilledBody = undefined;
      }
      // Always clean up Pi Durable's temp file so unredacted output is never left on disk.
      await unlink(piFullOutputPath).catch(() => {});
      await rmdir(dirname(piFullOutputPath)).catch(() => {});

      if (spilledBody !== undefined) {
        const firstBlock = textBlocks[0] ?? '';
        const hasHeader =
          firstBlock.startsWith('Script completed\n') || firstBlock.startsWith('Script failed\n');
        combinedRawText = hasHeader ? `${firstBlock}${spilledBody}` : spilledBody;
      } else {
        combinedRawText = textBlocks.join('\n').replace(PI_FULL_OUTPUT_NOTICE_RE, '');
      }
    } else {
      combinedRawText = textBlocks.join('\n');
    }

    const redactedFullText = redactText(combinedRawText);
    const effectiveMaxChars =
      sourceMaxOutputTokens !== undefined
        ? Math.min(MAX_CODEMODE_OUTPUT_CHARS, Math.max(256, sourceMaxOutputTokens * 4))
        : MAX_CODEMODE_OUTPUT_CHARS;

    const dataDirectory = ctx.dataDirectory ?? dataDirectoryFromModuleDir(ctx.directory);
    const conversationId = await resolveConversationId(api.conversationId);

    let finalText = redactedFullText;
    let truncated = false;
    let spillPath: string | undefined;
    let spillError: string | undefined;

    try {
      const spilled = await spillAndTruncate({
        text: redactedFullText,
        maxChars: effectiveMaxChars,
        maxBytes: PI_MAX_TOOL_OUTPUT_BYTES,
        maxLines: PI_MAX_TOOL_OUTPUT_LINES,
        dataDirectory,
        conversationId,
        keyPrefix: 'codemode',
        nowMs: ctx.now(),
      });
      finalText = spilled.text;
      truncated = spilled.truncated;
      spillPath = spilled.spillPath;
    } catch (err) {
      const safeErr = redactText(err instanceof Error ? err.message : String(err)).slice(0, 200);
      spillError = safeErr || 'local disk write failed';
      const notice = `\n[local spill failed (${spillError}); full output not saved to disk]`;
      const fallback = truncateHeadTail(redactedFullText, effectiveMaxChars, {
        maxBytes: PI_MAX_TOOL_OUTPUT_BYTES,
        maxLines: PI_MAX_TOOL_OUTPUT_LINES,
        reservedSuffix: notice,
      });
      finalText = `${fallback.text}${notice}`;
      truncated = fallback.truncated;
    }

    const finalDetails: Record<string, unknown> = {
      calls: redactedCalls,
      ...(nestedEvidence.length > 0 ? { nestedEvidence } : {}),
      ...(truncated ? { truncated: true, originalChars: redactedFullText.length } : {}),
      ...(spillPath ? { spillPath } : {}),
      ...(spillError ? { spillError } : {}),
    };

    const redactedDiagnostics = rawResult.diagnostics?.map(diag => ({
      ...diag,
      message: redactText(diag.message),
    }));

    return {
      ...rawResult,
      output: [{ type: 'text', text: finalText }, ...imageBlocks],
      ...(redactedDiagnostics ? { diagnostics: redactedDiagnostics } : {}),
      details: finalDetails as NonNullable<ToolExecutionResult['details']>,
    };
  }

  const codemodeTool: ModuleTool = {
    ...baseTool,
    callers: ['model'],
    effect: 'unknown',
    allowInPlan: () => true,
    outputLimits: {
      maxBytes: PI_MAX_TOOL_OUTPUT_BYTES,
      maxLines: PI_MAX_TOOL_OUTPUT_LINES,
      retain: 'head',
    },
    async execute(args, api, callCtx) {
      const rawArgs = (args ?? {}) as { code?: unknown };
      const rawCode = typeof rawArgs.code === 'string' ? rawArgs.code : '';
      const normalized = normalizeCodemodeSourceTimeout(
        rawCode,
        DEFAULT_CODEMODE_TIMEOUT_MS,
        MAX_CODEMODE_TIMEOUT_MS,
      );
      const effectiveArgs = { ...rawArgs, code: normalized.source };

      let rawResult: Awaited<ReturnType<typeof baseTool.execute>>;
      try {
        rawResult = await baseTool.execute(effectiveArgs, api, callCtx);
      } catch (error) {
        clearPendingFor(api.callId);
        throw error;
      }

      // If the script parked (`sleep` or `wait`), keep in-memory state intact until it wakes and settles.
      if ('kind' in rawResult && (rawResult.kind === 'sleep' || rawResult.kind === 'wait')) {
        return rawResult;
      }

      try {
        return await finalizeCodemodeResult(rawResult, api, callCtx, normalized.maxOutputTokens);
      } finally {
        clearPendingFor(api.callId);
      }
    },
  };

  return {
    name: 'codemode',
    description:
      'Durable code mode: run replayable QuickJS/WASM JavaScript scripts that invoke Wivyn tools with full wrapper enforcement.',
    tools: [codemodeTool],
    tasks: baseExtension.tasks ?? [],
    sections: [
      section('codemode', async (input, renderCtx) => {
        if (!input.agent.tools.some(t => t.name === CODEMODE_TOOL_NAME)) return undefined;
        const baseText = baseSection ? await baseSection.render(input, renderCtx) : undefined;
        return baseText ? `${baseText}\n\n${CODEMODE_GUIDANCE}` : CODEMODE_GUIDANCE;
      }),
    ],
    hooks: [
      ...(baseExtension.hooks ?? []),
      hook(ToolTask, {
        beforeTool: call => {
          if (call.parent === undefined) return undefined;
          const state = seqStateFor(call.parent.callId);
          if (!state.starts.has(call.id)) {
            state.next += 1;
            state.starts.set(call.id, state.next);
          }
          return undefined;
        },
        afterTool: (call, result, api) => {
          if (call.parent === undefined) return undefined;
          const parentCallId = call.parent.callId;
          const state = seqStateFor(parentCallId);
          const startSeq = state.starts.get(call.id) ?? ++state.next;
          state.next += 1;
          const endSeq = state.next;

          const evidence = buildNestedEvidenceFromToolResult({
            nestedCallId: call.id,
            toolName: call.name,
            rawArgs: call.arguments,
            result,
            timestamp: api.now(),
            startSeq,
            endSeq,
            redact: redactText,
          });
          let map = pendingEvidence.get(parentCallId);
          if (!map) {
            map = new Map();
            pendingEvidence.set(parentCallId, map);
          }
          // Deduplicated by deterministic `nestedCallId`.
          map.set(call.id, evidence);
          return undefined;
        },
      }),
    ],
    async stop() {
      pendingEvidence.clear();
      pendingSeq.clear();
      await sandbox.close();
    },
  };
});
