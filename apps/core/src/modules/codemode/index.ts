import { readFile, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import {
  CodemodeSandbox,
  type CodemodeRun,
  type CodemodeRunOptions,
} from '@earendil-works/pi-codemode';
import {
  ToolTask,
  type ConversationId,
  type JsonObject,
  type ToolExecutionApi,
  type ToolExecutionResult,
} from '@earendil-works/pi-durable';
import {
  createCodemodeExtension,
  type CodemodeNestedCall,
  type CodemodeToolDetails,
} from '@earendil-works/pi-durable/codemode';
import {
  buildNestedEvidenceFromToolResult,
  CODEMODE_TOOL_NAME,
  DEFAULT_CODEMODE_MEMORY_LIMIT_BYTES,
  DEFAULT_CODEMODE_TIMEOUT_MS,
  formatSanitizedArgsPreview,
  MAX_CODEMODE_OUTPUT_CHARS,
  MAX_CODEMODE_TIMEOUT_MS,
  normalizeCodemodeSourceTimeout,
  parseCodemodeNestedEvidenceMeta,
  redactTierAText,
  redactTierAValue,
  type CodemodeNestedEvidence,
} from '../../runtime/codemode-evidence.js';
import {
  BACKGROUND_CONTEXT,
  defineModule,
  hook,
  isExploreSafe,
  section,
  type ModuleTool,
} from '../../runtime/module.js';
import { createSerialQueue } from '../../runtime/serial-queue.js';
import {
  dataDirectoryFromModuleDir,
  PI_MAX_TOOL_OUTPUT_BYTES,
  PI_MAX_TOOL_OUTPUT_LINES,
  spillAndTruncate,
  truncateHeadTail,
} from '../../runtime/tool-output.js';
import {
  CodemodeEvidenceDoc,
  collectNestedEvidence,
  isRecord,
  parseNestedCallKey,
  pruneSettledTombstones,
  redactCodemodeRunResult,
  sanitizeCallsDisplay,
  sanitizeStoredCodemodeResultInPlace,
  sanitizeToolResultFinal,
  wrapCodemodeExecutionEnv,
  type CodemodeEvidenceDocState,
  type Redactors,
} from './helpers.js';

export { CODEMODE_TOOL_NAME };

/**
 * Large internal Pi Durable token budget (~1 MiB) so Wivyn's post-redaction `spillAndTruncate`
 * owns output truncation and spilling (honoring script `max_output_tokens`) without Pi writing
 * premature temp files (H1).
 */
const PI_INTERNAL_MAX_OUTPUT_TOKENS = 250_000;

const CODEMODE_GUIDANCE = [
  'Use `codemode` to run short JavaScript scripts that invoke your tools as `await tools.<name>(args)` when:',
  '- looping over many files or paths to inspect, filter, or aggregate results,',
  '- filtering, joining, or summarizing large tool or connector outputs before returning a concise result, or',
  '- chaining 3+ dependent tool calls without intermediate model round-trips.',
  'Prefer direct tool calls for 1-2 simple calls or when direct streaming or diff presentation is clearest.',
  'Nested calls remain subject to the active role and planning restrictions.',
  'Tools `ask_owner`, `plan_ready`, `task`, `routine_report_silent`, `exploration_defer`, and `codemode` are model-only and cannot be called from scripts.',
].join('\n');

const PI_FULL_OUTPUT_NOTICE_RE = /\n*\[Full output: [^\]]+\]\s*$/u;

/**
 * Durable Code Mode (ADR-0039): exposes the `codemode` tool powered by Pi Durable's replayable
 * QuickJS/WASM sandbox (`CodemodeSandbox`), enforcing pre-persistence secret redaction, task-scoped
 * durable nested-call evidence and ordering, post-redaction output spilling and managed image
 * artifacts (`0o600`, zero unredacted temp files on disk), and full wrapper enforcement across
 * plan mode, subagents, hooks, file changes, M7 evidence, M8 redaction, and M9 context engineering.
 */
export default defineModule(ctx => {
  const redactors: Redactors = {
    redactText: (text: string): string => {
      if (!text) return text;
      if (ctx.has('mcp')) return ctx.use('mcp').redactText(text);
      return redactTierAText(text);
    },
    redactValue: <T>(value: T): T => {
      if (value === null || value === undefined) return value;
      if (ctx.has('mcp')) return ctx.use('mcp').redactValue(value);
      return redactTierAValue(value);
    },
  };
  const { redactText, redactValue } = redactors;

  class RedactingCodemodeSandbox extends CodemodeSandbox {
    override start(code: string, options: CodemodeRunOptions): CodemodeRun {
      const run = super.start(code, options);
      const redactedResult = run.result.then(res => redactCodemodeRunResult(res, redactors));
      return {
        get finished() {
          return run.finished;
        },
        result: redactedResult,
        deliver: (seq, now, id, outcome) => run.deliver(seq, now, id, outcome),
      };
    }
  }

  const sandbox = new RedactingCodemodeSandbox({
    timeoutMs: DEFAULT_CODEMODE_TIMEOUT_MS,
    memoryLimitBytes: DEFAULT_CODEMODE_MEMORY_LIMIT_BYTES,
  });

  const baseExtension = createCodemodeExtension({
    sandbox,
    models: false,
    maxOutputTokens: PI_INTERNAL_MAX_OUTPUT_TOKENS,
  });

  const baseTool = baseExtension.tools?.[0];
  if (!baseTool) {
    throw new Error('codemode_base_tool_missing');
  }
  const baseSection = baseExtension.sections?.[0];

  const docQueues = new Map<string, ReturnType<typeof createSerialQueue>>();
  const liveArgPreviews = new Map<string, Map<string, string>>();
  /**
   * Synchronous per-parent-taskId sequence tracker so concurrent nested calls receive exact
   * `beforeTool` start order before any async commit awaits, then persist to `CodemodeEvidenceDoc` (H3).
   */
  const liveSeq = new Map<string, { next: number; starts: Map<string, number> }>();
  const settledParents = new Set<string>();

  function seqStateFor(parentTaskId: string) {
    let state = liveSeq.get(parentTaskId);
    if (!state) {
      state = { next: 0, starts: new Map() };
      liveSeq.set(parentTaskId, state);
    }
    return state;
  }

  function queueForConversation(conversationId: ConversationId) {
    const key = String(conversationId);
    let q = docQueues.get(key);
    if (!q) {
      q = createSerialQueue();
      docQueues.set(key, q);
    }
    return q;
  }

  function rememberSettledParent(parentTaskId: string) {
    settledParents.add(parentTaskId);
    liveArgPreviews.delete(parentTaskId);
    liveSeq.delete(parentTaskId);
    if (settledParents.size > 256) {
      const oldest = settledParents.values().next().value;
      if (oldest !== undefined) settledParents.delete(oldest);
    }
  }

  function recordLiveArgPreview(parentTaskId: string, nestedKey: string | undefined, preview: string) {
    if (!nestedKey || settledParents.has(parentTaskId)) return;
    let map = liveArgPreviews.get(parentTaskId);
    if (!map) {
      map = new Map();
      liveArgPreviews.set(parentTaskId, map);
    }
    map.set(nestedKey, preview);
  }

  async function mutateEvidenceDoc<T>(
    conversationId: ConversationId,
    fn: (doc: CodemodeEvidenceDocState) => T,
    callCtx?: Parameters<ModuleTool['execute']>[2],
  ): Promise<T | undefined> {
    const queue = queueForConversation(conversationId);
    return queue(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const useCtx = callCtx?.abortSignal?.aborted
            ? BACKGROUND_CONTEXT
            : (callCtx ?? BACKGROUND_CONTEXT);
          const conv = await ctx.harness().conversation(conversationId, useCtx);
          if (!conv) return undefined;
          return await conv.commit(async tx => {
            const doc = await tx.doc(CodemodeEvidenceDoc, conversationId);
            return fn(doc);
          }, useCtx);
        } catch {
          if (attempt === 2) return undefined;
        }
      }
      return undefined;
    });
  }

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

  async function finalizeCodemodeResult(
    rawResult: ToolExecutionResult,
    api: ToolExecutionApi,
    callCtx: Parameters<ModuleTool['execute']>[2],
    sourceMaxOutputTokens: number | undefined,
    capturedPiSpillText: string | undefined,
    savedArtifacts: readonly string[],
  ): Promise<ToolExecutionResult> {
    const rawDetails = isRecord(rawResult.details)
      ? (rawResult.details as Partial<CodemodeToolDetails> & Record<string, unknown>)
      : {};
    const rawCalls = Array.isArray(rawDetails.calls) ? (rawDetails.calls as CodemodeNestedCall[]) : [];

    const piFullOutputPath =
      typeof rawDetails.fullOutputPath === 'string' &&
      rawDetails.fullOutputPath.length > 0 &&
      !rawDetails.fullOutputPath.startsWith('wivyn-mem://')
        ? rawDetails.fullOutputPath
        : undefined;

    let spilledBody: string | undefined = capturedPiSpillText;
    try {
      if (piFullOutputPath && spilledBody === undefined) {
        spilledBody = await readFile(piFullOutputPath, 'utf8').catch(() => undefined);
      }

      const { entries: nestedEvidence, meta: nestedEvidenceMeta, argPreviews } =
        await collectNestedEvidence({
          conversationId: api.conversationId,
          parentTaskId: api.taskId,
          parentCallId: api.callId,
          rawCalls,
          now: () => api.now(),
          snapshot: api.snapshot,
          getTask: (id, c) => api.getTask(id, c),
          callCtx,
          livePreviews: liveArgPreviews.get(String(api.taskId)),
          redactors,
        });

      const redactedCalls = sanitizeCallsDisplay(
        rawCalls,
        redactors,
        argPreviews,
        liveArgPreviews.get(String(api.taskId)),
      );

      const outputBlocks = Array.isArray(rawResult.output) ? rawResult.output : [];
      const imageBlocks = outputBlocks.filter(block => block.type !== 'text');
      const textBlocks = outputBlocks
        .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
        .map(block => block.text);

      let combinedRawText: string;
      if (piFullOutputPath || spilledBody !== undefined) {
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

      let rewrittenText = combinedRawText;
      if (savedArtifacts.length > 0) {
        for (const artifactPath of savedArtifacts) {
          const name = basename(artifactPath);
          const virtualPath = `wivyn-mem://codemode-${String(api.taskId)}/${name}`;
          if (rewrittenText.includes(virtualPath)) {
            rewrittenText = rewrittenText.replaceAll(virtualPath, artifactPath);
          }
        }
      }

      const redactedFullText = redactText(rewrittenText);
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
        nestedEvidenceMeta,
        ...(nestedEvidence.length > 0 ? { nestedEvidence } : {}),
        ...(truncated ? { truncated: true, originalChars: redactedFullText.length } : {}),
        ...(spillPath ? { spillPath } : {}),
        ...(spillError ? { spillError } : {}),
        ...(savedArtifacts.length > 0 ? { artifactPaths: [...savedArtifacts] } : {}),
      };

      const redactedDiagnostics = rawResult.diagnostics?.map(diag => ({
        ...diag,
        message: redactText(diag.message),
      }));

      return {
        ...rawResult,
        output: [{ type: 'text', text: finalText }, ...imageBlocks],
        ...(redactedDiagnostics ? { diagnostics: redactedDiagnostics } : {}),
        details: finalDetails as unknown as NonNullable<ToolExecutionResult['details']>,
      };
    } finally {
      if (piFullOutputPath) {
        await unlink(piFullOutputPath).catch(() => {});
        await rmdir(dirname(piFullOutputPath)).catch(() => {});
      }
    }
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

      const parentTaskKey = String(api.taskId);
      const dataDirectory = ctx.dataDirectory ?? dataDirectoryFromModuleDir(ctx.directory);
      const conversationId = await resolveConversationId(api.conversationId);
      let capturedPiSpillText: string | undefined;
      const savedArtifacts: string[] = [];

      const wrappedEnv = wrapCodemodeExecutionEnv(api.env, {
        dataDirectory,
        conversationId,
        parentTaskKey,
        savedArtifacts,
        onOutputTextCaptured: text => {
          capturedPiSpillText = text;
        },
        redactText,
      });

      const wrappedApi: ToolExecutionApi = {
        ...api,
        ...(wrappedEnv !== undefined ? { env: wrappedEnv } : {}),
        async commit(change, commitCtx, opts) {
          return api.commit(
            async tx => {
              let touchedRunDoc: Record<string, unknown> | undefined;
              const wrappedTx = new Proxy(tx, {
                get(target, prop, receiver) {
                  if (prop === 'doc') {
                    return async (token: unknown, ...rest: unknown[]) => {
                      const doc = await (target.doc as (...a: unknown[]) => Promise<unknown>)(
                        token,
                        ...rest,
                      );
                      if (isRecord(token) && token.kind === 'pi.codemode.run' && isRecord(doc)) {
                        touchedRunDoc = doc;
                      }
                      return doc;
                    };
                  }
                  const value = Reflect.get(target, prop, receiver);
                  return typeof value === 'function' ? value.bind(target) : value;
                },
              });
              const out = await change(wrappedTx);
              if (touchedRunDoc && isRecord(touchedRunDoc.result)) {
                sanitizeStoredCodemodeResultInPlace(
                  touchedRunDoc.result,
                  redactors,
                  liveArgPreviews.get(parentTaskKey),
                );
              }
              return out;
            },
            commitCtx,
            opts,
          );
        },
      };

      const rawResult = await baseTool.execute(effectiveArgs, wrappedApi, callCtx);
      if ('kind' in rawResult && (rawResult.kind === 'sleep' || rawResult.kind === 'wait')) {
        return rawResult;
      }

      return finalizeCodemodeResult(
        rawResult,
        api,
        callCtx,
        normalized.maxOutputTokens,
        capturedPiSpillText,
        savedArtifacts,
      );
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
        let effectiveInput = input;
        if (ctx.has('plan')) {
          const planning = await ctx
            .use('plan')
            .isPlanning(input.conversationId)
            .catch(() => false);
          if (planning) {
            const offeredNames = new Set(input.agent.tools.map(t => t.name));
            const filteredCallable = input.agent.callable.filter(tool => {
              if (offeredNames.has(tool.name)) return true;
              const modTool = ctx.tool(tool.name);
              return Boolean(modTool && (isExploreSafe(modTool) || modTool.allowInPlan));
            });
            effectiveInput = {
              ...input,
              agent: { ...input.agent, callable: filteredCallable },
            };
          }
        }
        const baseText = baseSection ? await baseSection.render(effectiveInput, renderCtx) : undefined;
        return baseText ? `${baseText}\n\n${CODEMODE_GUIDANCE}` : CODEMODE_GUIDANCE;
      }),
    ],
    hooks: [
      ...(baseExtension.hooks ?? []),
      hook(ToolTask, {
        beforeTool: async (call, api, callCtx) => {
          if (call.parent === undefined) return undefined;
          const parentTaskKey = String(call.parent.taskId);
          if (settledParents.has(parentTaskKey)) return undefined;

          const nestedTaskKey = String(api.taskId);
          const callKey = parseNestedCallKey(call.id);
          const preview = formatSanitizedArgsPreview(call.arguments, redactValue, redactText);
          recordLiveArgPreview(parentTaskKey, callKey, preview);

          // Allocate start sequence synchronously BEFORE any await so concurrent nested calls
          // never invert start ordering while waiting for SQLite commit serialization (H3).
          const seq = seqStateFor(parentTaskKey);
          let localStartSeq = seq.starts.get(nestedTaskKey);
          if (localStartSeq === undefined) {
            seq.next += 1;
            localStartSeq = seq.next;
            seq.starts.set(nestedTaskKey, localStartSeq);
          }

          await mutateEvidenceDoc(
            api.conversationId,
            doc => {
              let run = doc.runs[parentTaskKey];
              if (run?.settled) return;
              if (!run) {
                run = {
                  nextSeq: 0,
                  starts: {},
                  argPreviews: {},
                  entries: {},
                  settled: false,
                  updatedAt: api.now(),
                };
                doc.runs[parentTaskKey] = run;
              }
              if (run.starts[nestedTaskKey] === undefined) {
                // Keep sequence strictly monotonic across restarts too: if durable nextSeq is ahead
                // of our fresh process counter, shift into the durable sequence space.
                const persistedStart =
                  run.nextSeq >= localStartSeq ? run.nextSeq + 1 : localStartSeq;
                run.starts[nestedTaskKey] = persistedStart;
                run.nextSeq = Math.max(run.nextSeq, persistedStart);
                seq.starts.set(nestedTaskKey, persistedStart);
                seq.next = Math.max(seq.next, run.nextSeq);
              }
              if (callKey) run.argPreviews[callKey] = preview;
              run.updatedAt = api.now();
            },
            callCtx,
          );
          return undefined;
        },
        afterTool: async (call, result, api, callCtx) => {
          if (call.parent !== undefined) {
            const effectiveResult =
              call.name === 'connector_call'
                ? sanitizeToolResultFinal(result, redactors, { sanitizeStructuredOutput: true })
                : result;

            const parentTaskKey = String(call.parent.taskId);
            if (!settledParents.has(parentTaskKey)) {
              const nestedTaskKey = String(api.taskId);
              const callKey = parseNestedCallKey(call.id);
              const preview = formatSanitizedArgsPreview(call.arguments, redactValue, redactText);
              recordLiveArgPreview(parentTaskKey, callKey, preview);

              const seq = seqStateFor(parentTaskKey);
              const memStartSeq = seq.starts.get(nestedTaskKey);
              seq.next += 1;
              const localEndSeq = seq.next;

              const baseEvidence = buildNestedEvidenceFromToolResult({
                executionId: `${parentTaskKey}:${nestedTaskKey}`,
                parentTaskId: parentTaskKey,
                nestedTaskId: nestedTaskKey,
                nestedCallId: call.id,
                toolName: call.name,
                rawArgs: call.arguments,
                result: effectiveResult,
                timestamp: api.now(),
                redact: redactText,
              });

              await mutateEvidenceDoc(
                api.conversationId,
                doc => {
                  let run = doc.runs[parentTaskKey];
                  if (run?.settled) return;
                  if (!run) {
                    run = {
                      nextSeq: 0,
                      starts: {},
                      argPreviews: {},
                      entries: {},
                      settled: false,
                      updatedAt: api.now(),
                    };
                    doc.runs[parentTaskKey] = run;
                  }
                  const startSeq = run.starts[nestedTaskKey] ?? memStartSeq;
                  const priorEntry = run.entries[nestedTaskKey] as unknown as
                    | CodemodeNestedEvidence
                    | undefined;
                  const endSeq =
                    priorEntry?.endSeq ??
                    (run.nextSeq >= localEndSeq ? run.nextSeq + 1 : localEndSeq);
                  run.nextSeq = Math.max(run.nextSeq, endSeq, startSeq ?? 0);
                  seq.next = Math.max(seq.next, run.nextSeq);
                  if (callKey && !(callKey in run.argPreviews)) {
                    run.argPreviews[callKey] = preview;
                  }
                  // H3: If startSeq was never observed (e.g. crash before beforeTool persisted),
                  // mark orderAmbiguous rather than inventing a late startSeq at completion time.
                  run.entries[nestedTaskKey] = {
                    ...baseEvidence,
                    ...(startSeq !== undefined
                      ? { startSeq, endSeq }
                      : { endSeq, orderAmbiguous: true }),
                  } as unknown as JsonObject;
                  run.updatedAt = api.now();
                },
                callCtx,
              );
            }

            return effectiveResult !== result ? effectiveResult : undefined;
          }

          if (call.name !== CODEMODE_TOOL_NAME) return undefined;

          const parentTaskKey = String(api.taskId);
          const rawDetails = isRecord(result.details) ? result.details : {};
          const existingMeta = parseCodemodeNestedEvidenceMeta(rawDetails.nestedEvidenceMeta);
          let nextResult = result;
          let recoveredArgPreviews: Record<string, string> | undefined;

          if (!existingMeta) {
            const rawCalls = Array.isArray(rawDetails.calls)
              ? (rawDetails.calls as CodemodeNestedCall[])
              : [];
            const recovered = await collectNestedEvidence({
              conversationId: api.conversationId,
              parentTaskId: api.taskId,
              parentCallId: call.id,
              rawCalls,
              now: () => api.now(),
              snapshot: api.snapshot,
              getTask: (id, c) => ctx.harness().getTask(id, c),
              callCtx,
              livePreviews: liveArgPreviews.get(parentTaskKey),
              redactors,
            });
            recoveredArgPreviews = recovered.argPreviews;

            const shouldAttachMeta =
              recovered.entries.length > 0 ||
              recovered.meta.hasIncompleteEvidence ||
              rawCalls.length > 0;
            if (shouldAttachMeta) {
              const sanitizedCalls = sanitizeCallsDisplay(
                rawCalls,
                redactors,
                recovered.argPreviews,
                liveArgPreviews.get(parentTaskKey),
              );
              nextResult = {
                ...nextResult,
                details: {
                  ...rawDetails,
                  calls: sanitizedCalls,
                  nestedEvidenceMeta: recovered.meta,
                  ...(recovered.entries.length > 0 ? { nestedEvidence: recovered.entries } : {}),
                } as unknown as NonNullable<ToolExecutionResult['details']>,
              };
            }
          }

          const livePreviews = liveArgPreviews.get(parentTaskKey);
          const sanitized = sanitizeToolResultFinal(nextResult, redactors, {
            ...(recoveredArgPreviews ? { argPreviews: recoveredArgPreviews } : {}),
            ...(livePreviews ? { livePreviews } : {}),
          });

          rememberSettledParent(parentTaskKey);
          await mutateEvidenceDoc(
            api.conversationId,
            doc => {
              doc.runs[parentTaskKey] = {
                nextSeq: 0,
                starts: {},
                argPreviews: {},
                entries: {},
                settled: true,
                updatedAt: api.now(),
              };
              pruneSettledTombstones(doc.runs);
            },
            callCtx,
          );

          return sanitized;
        },
      }),
    ],
    async stop() {
      liveArgPreviews.clear();
      liveSeq.clear();
      settledParents.clear();
      docQueues.clear();
      await sandbox.close();
    },
  };
});
