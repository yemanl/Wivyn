import { CodemodeSandbox, type CodemodeRun, type CodemodeRunOptions } from '@earendil-works/pi-codemode';
import {
  ToolTask,
  type ConversationId,
  type TaskId,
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
  resolveAllowedSpillDirs,
  spillAndTruncate,
  truncateHeadTail,
} from '../../runtime/tool-output.js';
import {
  CodemodeEvidenceDoc,
  collectNestedEvidence,
  isRecord,
  parseNestedCallKey,
  redactManagedText,
  redactCodemodeRunResult,
  sanitizeCallsDisplay,
  sanitizeToolResultFinal,
  wrapCodemodeExecutionEnv,
  type CodemodeTaskEvidenceState,
  type Redactors,
} from './helpers.js';
import { persistenceBoundary } from './persistence.js';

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
  'Nested calls remain subject to the active subagent and planning restrictions.',
  'Tools `ask_owner`, `plan_ready`, `spawn_agent`, `send_message`, `followup_task`, `wait_agent`, `interrupt_agent`, `list_agents`, `agent_branch`, `routine_report_silent`, `exploration_defer`, and `codemode` are model-only and cannot be called from scripts.',
].join('\n');

/**
 * Durable Code Mode (ADR-0039): exposes the `codemode` tool powered by Pi Durable's replayable
 * QuickJS/WASM sandbox (`CodemodeSandbox`), enforcing pre-persistence secret redaction, task-scoped
 * durable nested-call evidence and ordering, post-redaction output spilling and managed image
 * artifacts (`0o600`, zero unredacted temp files on disk), and full wrapper enforcement across
 * plan mode, subagents, hooks, file changes, M7 evidence, M8 redaction, and M9 context engineering.
 */
export default defineModule(ctx => {
  const redactors: Redactors = {
    redactText: (text, generatedNumbers): string => {
      if (!text) return text;
      if (ctx.has('mcp')) return ctx.use('mcp').redactText(text, generatedNumbers);
      return redactTierAText(text, generatedNumbers);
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

  // Enqueue synchronously in hook order. Pi serializes the commits and owns retirement.
  const queues = new Map<TaskId, { enqueue: ReturnType<typeof createSerialQueue>; pending: number }>();
  async function mutateEvidence(
    conversationId: ConversationId,
    parent: TaskId,
    change: (run: CodemodeTaskEvidenceState) => void,
  ) {
    const queue = queues.get(parent) ?? { enqueue: createSerialQueue(), pending: 0 };
    queues.set(parent, queue);
    queue.pending++;
    try {
      await queue.enqueue(async () => {
        const conv = await ctx.harness().conversation(conversationId, BACKGROUND_CONTEXT);
        if (!conv) throw new Error('Missing Code Mode conversation');
        await conv.commit(async tx => change(await tx.doc(CodemodeEvidenceDoc, parent)), BACKGROUND_CONTEXT);
      });
    } finally {
      if (--queue.pending === 0) queues.delete(parent);
    }
  }

  type AgentView = Awaited<ReturnType<ToolExecutionApi['agent']>>;
  async function discovery<T extends Pick<AgentView, 'callable'>>(agent: T, id: ConversationId): Promise<T> {
    if (!ctx.has('plan') || !(await ctx.use('plan').isPlanning(id))) return agent;
    return {
      ...agent,
      callable: agent.callable.filter(({ name }) => {
        const tool = ctx.tool(name);
        return tool && (isExploreSafe(tool) || tool.allowInPlan);
      }),
    };
  }

  const resolveConversationId = async (nativeId: ConversationId): Promise<string | number | undefined> => {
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
  ): Promise<ToolExecutionResult> {
    const rawDetails = isRecord(rawResult.details)
      ? (rawResult.details as Partial<CodemodeToolDetails> & Record<string, unknown>)
      : {};
    const rawCalls = Array.isArray(rawDetails.calls) ? (rawDetails.calls as CodemodeNestedCall[]) : [];

    const savedArtifacts = Array.isArray(rawDetails.artifactPaths)
      ? rawDetails.artifactPaths.filter((p): p is string => typeof p === 'string')
      : [];
    const {
      entries: nestedEvidence,
      meta: nestedEvidenceMeta,
      argPreviews,
    } = await collectNestedEvidence({
      parentTaskId: api.taskId,
      parentCallId: api.callId,
      rawCalls,
      now: () => api.now(),
      snapshot: api.snapshot,
      getTask: (id, c) => api.getTask(id, c),
      callCtx,
      redactors,
    });

    const redactedCalls = sanitizeCallsDisplay(rawCalls, redactors, argPreviews);

    const outputBlocks = Array.isArray(rawResult.output) ? rawResult.output : [];
    const imageBlocks = outputBlocks.filter(block => block.type !== 'text');
    const textBlocks = outputBlocks
      .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
      .map(block => block.text);

    const dataDirectory = ctx.dataDirectory ?? dataDirectoryFromModuleDir(ctx.directory);
    const conversationId = await resolveConversationId(api.conversationId);
    const dirs = await resolveAllowedSpillDirs(dataDirectory, [conversationId]);
    const redactedFullText = redactManagedText(textBlocks.join('\n'), savedArtifacts, dirs, redactText);
    const effectiveMaxChars =
      sourceMaxOutputTokens !== undefined
        ? Math.min(MAX_CODEMODE_OUTPUT_CHARS, Math.max(256, sourceMaxOutputTokens * 4))
        : MAX_CODEMODE_OUTPUT_CHARS;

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
        agent: async context => discovery(await api.agent(context), api.conversationId),
        ...(wrappedEnv !== undefined ? { env: wrappedEnv } : {}),
        commit: persistenceBoundary(api, redactors, {
          get fullText() {
            return capturedPiSpillText;
          },
          paths: savedArtifacts,
        }),
      };

      const rawResult = await baseTool.execute(effectiveArgs, wrappedApi, callCtx);
      if ('kind' in rawResult && (rawResult.kind === 'sleep' || rawResult.kind === 'wait')) {
        return rawResult;
      }

      return finalizeCodemodeResult(rawResult, api, callCtx, normalized.maxOutputTokens);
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
        const effectiveInput = { ...input, agent: await discovery(input.agent, input.conversationId) };
        const baseText = baseSection ? await baseSection.render(effectiveInput, renderCtx) : undefined;
        return baseText ? `${baseText}\n\n${CODEMODE_GUIDANCE}` : CODEMODE_GUIDANCE;
      }),
    ],
    hooks: [
      ...(baseExtension.hooks ?? []),
      hook(ToolTask, {
        beforeTool: async (call, api) => {
          if (!call.parent) return undefined;
          const key = parseNestedCallKey(call.id);
          const task = String(api.taskId);
          await mutateEvidence(api.conversationId, call.parent.taskId, run => {
            run.starts[task] ??= ++run.nextSeq;
            if (key)
              run.argPreviews[key] = formatSanitizedArgsPreview(call.arguments, redactValue, redactText);
          });
          return undefined;
        },
        afterTool: async (call, result, api, callCtx) => {
          const allowedDirs = async () =>
            resolveAllowedSpillDirs(ctx.dataDirectory ?? dataDirectoryFromModuleDir(ctx.directory), [
              await resolveConversationId(api.conversationId),
            ]);
          if (call.parent) {
            const effective =
              call.name === 'connector_call'
                ? sanitizeToolResultFinal(result, redactors, {
                    sanitizeStructuredOutput: true,
                    dirs: await allowedDirs(),
                  })
                : result;
            const parent = String(call.parent.taskId);
            const task = String(api.taskId);
            const evidence = buildNestedEvidenceFromToolResult({
              executionId: parent + ':' + task,
              parentTaskId: parent,
              nestedTaskId: task,
              nestedCallId: call.id,
              toolName: call.name,
              rawArgs: call.arguments,
              result: effective,
              timestamp: api.now(),
              redact: redactText,
            });
            await mutateEvidence(api.conversationId, call.parent.taskId, run => {
              // Recovery can report interruption after a completed effect was already observed.
              const prior = run.entries[task];
              if (prior && (evidence.uncertainEffect || (prior.isError === false && evidence.isError)))
                return;
              const startSeq = run.starts[task];
              run.entries[task] = {
                ...evidence,
                ...(startSeq === undefined ? { orderAmbiguous: true } : { startSeq }),
                endSeq: ++run.nextSeq,
              } as unknown as JsonObject;
            });
            return effective !== result ? effective : undefined;
          }
          if (call.name !== CODEMODE_TOOL_NAME) return undefined;
          const rawDetails = isRecord(result.details) ? result.details : {};
          const existingMeta = parseCodemodeNestedEvidenceMeta(rawDetails.nestedEvidenceMeta);
          let nextResult = result;
          let recoveredArgPreviews: Record<string, string> | undefined;

          if (!existingMeta) {
            const rawCalls = Array.isArray(rawDetails.calls)
              ? (rawDetails.calls as CodemodeNestedCall[])
              : [];
            const recovered = await collectNestedEvidence({
              parentTaskId: api.taskId,
              parentCallId: call.id,
              rawCalls,
              now: () => api.now(),
              snapshot: api.snapshot,
              getTask: (id, c) => ctx.harness().getTask(id, c),
              callCtx,
              redactors,
            });
            recoveredArgPreviews = recovered.argPreviews;

            const shouldAttachMeta =
              recovered.entries.length > 0 || recovered.meta.hasIncompleteEvidence || rawCalls.length > 0;
            if (shouldAttachMeta) {
              const sanitizedCalls = sanitizeCallsDisplay(rawCalls, redactors, recovered.argPreviews);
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

          return sanitizeToolResultFinal(nextResult, redactors, {
            dirs: await allowedDirs(),
            ...(recoveredArgPreviews ? { argPreviews: recoveredArgPreviews } : {}),
          });
        },
      }),
    ],
    async stop() {
      await sandbox.close();
    },
  };
});
