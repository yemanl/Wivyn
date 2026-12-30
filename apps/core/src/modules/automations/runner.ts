import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { errorCode, ModuleError } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, type ModuleContext } from '../../runtime/module.js';
import type { RequestResult } from '../conversations/types.js';
import { isWithinActiveHours, SEVEN_DAYS_MS } from './cron.js';
import { createEventIngestor } from './ingest.js';
import { createDueScheduler } from './scheduler.js';
import {
  buildAgentPrompt,
  buildDeletedRunFallback,
  buildEventPromptBlock,
  CODE_DRY_RUN_INSTRUCTION,
  createConversationWaitGraph,
  createRunReconciler,
  DEFAULT_SCRIPT_TIMEOUT_MS,
  execFileWithOptionalStdin,
  extractSilentFromTools,
  resolveStagedBranchForRun,
  formatExecError,
  MAX_SCRIPT_BUFFER_BYTES,
  MAX_SCRIPT_STDIN_BYTES,
  MAX_STDOUT_CHARS,
  MAX_SUMMARY_CHARS,
  resolveSafeScriptPath,
  resolveScriptInvocation,
  ROUTINE_SILENT_INSTRUCTION,
  sanitizeScriptEnv,
  serializeBoundedEventJson,
  summarizeOutput,
} from './runner-helpers.js';
import type { AutomationMode, AutomationRun, AutomationRunTriggerKind } from './schema.js';
import {
  type AutomationRecord,
  type AutomationsStore,
  type DisposedDeferredEvent,
  isManualOrEnabled,
  routineRequestIdFor,
  type TryFinalizeRunResult,
} from './store.js';
import type { RoutineEvent } from './webhook.js';

export {
  buildAgentPrompt,
  buildEventPromptBlock,
  CODE_DRY_RUN_INSTRUCTION,
  DEFAULT_SCRIPT_TIMEOUT_MS,
  extractSilentFromTools,
  resolveStagedBranchForRun,
  resolveSafeScriptPath,
  ROUTINE_SILENT_INSTRUCTION,
  sanitizeScriptEnv,
};

export type AgentExecutionResult = {
  summary?: string | null;
  stdout?: string | null;
  conversationId?: string | null;
  stagedBranch?: string | null;
  silent?: boolean;
  silentReason?: string | null;
};

export type AgentExecutionHandler = (params: {
  automation: AutomationRecord;
  prompt: string;
  runId: string;
  dryRun: boolean;
  event?: RoutineEvent;
}) => Promise<AgentExecutionResult>;

export type RunnerOptions = {
  scriptTimeoutMs?: number;
  maxCatchUpMs?: number;
  isInQuietHours?: (nowMs: number) => boolean;
  isIdle?: () => Promise<boolean> | boolean;
  agentHandler?: AgentExecutionHandler;
  onRunCompleted?: (run: AutomationRun) => void;
  onChanged?: () => void;
};

export function createAutomationRunner(
  store: () => AutomationsStore,
  ctx: ModuleContext,
  options: RunnerOptions = {},
) {
  const scriptTimeoutMs = options.scriptTimeoutMs ?? DEFAULT_SCRIPT_TIMEOUT_MS;
  const maxCatchUpMs = options.maxCatchUpMs ?? SEVEN_DAYS_MS;
  let stopped = false;
  const admissionLocks = new Map<string, Promise<void>>();
  const activeRunIds = new Set<string>();
  const activeRunAutomation = new Map<string, string>();
  const watchedRunIds = new Set<string>();
  const activeRunsByAutomation = new Map<string, Set<string>>();
  const inFlight = new Set<Promise<unknown>>();
  const waitGraph = createConversationWaitGraph();

  function markLocalRunActive(automationId: string, runId: string): void {
    activeRunAutomation.set(runId, automationId);
    let set = activeRunsByAutomation.get(automationId);
    if (!set) {
      set = new Set();
      activeRunsByAutomation.set(automationId, set);
    }
    set.add(runId);
  }

  function markLocalRunInactive(automationId: string, runId: string): void {
    activeRunAutomation.delete(runId);
    const set = activeRunsByAutomation.get(automationId);
    if (!set) return;
    set.delete(runId);
    if (set.size === 0) activeRunsByAutomation.delete(automationId);
  }

  function hasActiveLocalRun(automationId: string): boolean {
    const set = activeRunsByAutomation.get(automationId);
    return Boolean(set && set.size > 0);
  }

  const emitChanged = () => options.onChanged?.();
  const notifyCompleted = (run: AutomationRun) => {
    if (run.status === 'succeeded' || run.status === 'failed') {
      options.onRunCompleted?.(run);
    }
  };

  function trackInFlight<T>(promise: Promise<T>): Promise<T> {
    inFlight.add(promise);
    void promise.catch(() => {}).finally(() => {
      inFlight.delete(promise);
    });
    return promise;
  }

  /** Short per-`automationId` admission lock (never held across run execution). */
  async function withAdmissionLock<T>(automationId: string, fn: () => Promise<T>): Promise<T> {
    const prev = admissionLocks.get(automationId) ?? Promise.resolve();
    let releaseGate!: () => void;
    const gate = new Promise<void>(resolveGate => {
      releaseGate = resolveGate;
    });
    const next = prev.then(() => gate);
    admissionLocks.set(automationId, next);
    await prev;
    try {
      return await fn();
    } finally {
      releaseGate();
      if (admissionLocks.get(automationId) === next) {
        admissionLocks.delete(automationId);
      }
    }
  }

  function finalizeAndNotify(
    runId: string,
    update: Parameters<AutomationsStore['finalizeRun']>[1],
  ): AutomationRun {
    const result: TryFinalizeRunResult = store().tryFinalizeRun(runId, update);
    if (result.deleted) {
      return buildDeletedRunFallback(runId, activeRunAutomation.get(runId) ?? '', update, ctx.now());
    }
    if (result.transitioned) {
      emitChanged();
      if (result.disposedDeferred.length > 0) {
        ingestor.settleDisposedDeferred(result.disposedDeferred);
      }
      notifyCompleted(result.run);
      if (!stopped) {
        void trackInFlight(ingestor.drainDeferredForAutomation(result.run.automationId).catch(() => {}));
      }
    }
    return result.run;
  }

  function stoppedRunSnapshot(runId: string, automationId: string, reason: string | null): AutomationRun {
    return (
      store().getRun(runId) ?? {
        id: runId,
        automationId,
        status: 'running',
        reason,
        summary: null,
        stdout: null,
        conversationId: null,
        stagedBranch: null,
        startedAt: new Date(ctx.now()).toISOString(),
        finishedAt: null,
        error: null,
      }
    );
  }

  function checkTimeGates(automation: AutomationRecord, nowMs: number): string | null {
    if (automation.respectQuietHours) {
      const quiet = ctx.has('proactivity')
        ? ctx.use('proactivity').isInQuietHours(nowMs)
        : options.isInQuietHours
          ? options.isInQuietHours(nowMs)
          : false;
      if (quiet) return 'quiet_hours';
    }
    if (!isWithinActiveHours(nowMs, automation.activeHoursStartMinute, automation.activeHoursEndMinute)) {
      return 'outside_active_hours';
    }
    return null;
  }

  async function checkGates(automation: AutomationRecord, nowMs: number): Promise<string | null> {
    const timeGate = checkTimeGates(automation, nowMs);
    if (timeGate) return timeGate;
    if (automation.idleOnly) {
      const idle = options.isIdle ? await options.isIdle() : true;
      if (!idle) return 'not_idle';
    }
    return null;
  }

  async function runScriptOnly(
    automation: AutomationRecord,
    runId: string,
    reason: string | null,
    event?: RoutineEvent,
  ): Promise<AutomationRun> {
    if (!automation.scriptPath) {
      return finalizeAndNotify(runId, { status: 'failed', reason, error: 'script_path_required' });
    }

    let scriptFile: string;
    try {
      scriptFile = await resolveSafeScriptPath(ctx.home, automation.scriptPath);
    } catch (error) {
      const code =
        error instanceof ModuleError && error.code === 'invalid_script_path'
          ? 'script_path_traversal_rejected'
          : formatExecError(error);
      return finalizeAndNotify(runId, { status: 'failed', reason, error: code });
    }

    try {
      const { command, args } = await resolveScriptInvocation(scriptFile);
      const env: NodeJS.ProcessEnv = {
        ...sanitizeScriptEnv(process.env),
        ROUTINE_AUTOMATION_ID: automation.id,
        ROUTINE_RUN_ID: runId,
        ...(event
          ? {
              ROUTINE_EVENT_SOURCE: event.source,
              ROUTINE_EVENT_TYPE: event.type,
              ROUTINE_EVENT_ID: event.eventId,
            }
          : {}),
      };
      const stdinText = event ? serializeBoundedEventJson(event, MAX_SCRIPT_STDIN_BYTES) : undefined;
      const { stdout } = await execFileWithOptionalStdin(
        command,
        args,
        {
          cwd: automation.cwd ?? dirname(scriptFile),
          env,
          timeout: scriptTimeoutMs,
          maxBuffer: MAX_SCRIPT_BUFFER_BYTES,
        },
        stdinText,
      );
      if (stopped) return stoppedRunSnapshot(runId, automation.id, reason);
      const trimmed = stdout.trim();
      if (trimmed.length === 0) {
        return finalizeAndNotify(runId, {
          status: 'silent',
          reason,
          summary: null,
          stdout: null,
          silentReason: 'empty_stdout',
        });
      }
      const bounded = trimmed.slice(0, MAX_STDOUT_CHARS);
      return finalizeAndNotify(runId, {
        status: 'succeeded',
        reason,
        summary: summarizeOutput(bounded),
        stdout: bounded,
      });
    } catch (error) {
      if (stopped) return stoppedRunSnapshot(runId, automation.id, reason);
      const errObj = error as { stdout?: unknown } | null;
      const rawOut = typeof errObj?.stdout === 'string' ? errObj.stdout.trim() : '';
      return finalizeAndNotify(runId, {
        status: 'failed',
        reason,
        stdout: rawOut ? rawOut.slice(0, MAX_STDOUT_CHARS) : null,
        error: formatExecError(error),
      });
    }
  }

  function finishFailedAgentTurn(
    runId: string,
    reason: string | null,
    conversationId: string,
    text: string,
    error: string,
    stagedBranch: string | null = null,
  ): AutomationRun {
    return finalizeAndNotify(runId, {
      status: 'failed',
      reason,
      summary: text ? summarizeOutput(text) : null,
      stdout: text ? text.slice(0, MAX_STDOUT_CHARS) : null,
      conversationId,
      stagedBranch,
      error,
    });
  }

  async function runAgent(
    automation: AutomationRecord,
    runId: string,
    requestId: string | null,
    reason: string | null,
    scheduled: boolean,
    event?: RoutineEvent,
  ): Promise<AutomationRun> {
    const prompt = buildAgentPrompt(automation, event);
    if (!prompt) {
      return finalizeAndNotify(runId, { status: 'failed', reason, error: 'prompt_required' });
    }

    if (options.agentHandler) {
      try {
        const result = await options.agentHandler({
          automation,
          prompt,
          runId,
          dryRun: automation.mode === 'code_dry_run',
          ...(event ? { event } : {}),
        });
        if (stopped) return stoppedRunSnapshot(runId, automation.id, reason);
        const stagedBranch =
          automation.mode === 'code_dry_run'
            ? (result.stagedBranch?.trim().slice(0, 200) || null)
            : (result.stagedBranch ?? null);
        if (automation.mode === 'code_dry_run') {
          if (stagedBranch) {
            return finalizeAndNotify(runId, {
              status: 'succeeded',
              reason,
              summary: result.summary ? result.summary.slice(0, MAX_SUMMARY_CHARS) : 'Completed',
              stdout: result.stdout ? result.stdout.slice(0, MAX_STDOUT_CHARS) : null,
              conversationId: result.conversationId ?? automation.conversationId ?? null,
              stagedBranch,
            });
          }
          if (result.silent) {
            return finalizeAndNotify(runId, {
              status: 'silent',
              reason,
              summary: null,
              stdout: null,
              conversationId: result.conversationId ?? automation.conversationId ?? null,
              stagedBranch: null,
              silentReason: result.silentReason?.trim() || 'no_changes',
            });
          }
          return finalizeAndNotify(runId, {
            status: 'failed',
            reason,
            summary: result.summary ? result.summary.slice(0, MAX_SUMMARY_CHARS) : null,
            stdout: result.stdout ? result.stdout.slice(0, MAX_STDOUT_CHARS) : null,
            conversationId: result.conversationId ?? automation.conversationId ?? null,
            stagedBranch: null,
            error: 'dry_run_no_staged_branch',
          });
        }
        if (result.silent) {
          return finalizeAndNotify(runId, {
            status: 'silent',
            reason,
            summary: null,
            stdout: null,
            conversationId: result.conversationId ?? automation.conversationId ?? null,
            stagedBranch: null,
            silentReason: result.silentReason?.trim() || 'no_changes',
          });
        }
        return finalizeAndNotify(runId, {
          status: 'succeeded',
          reason,
          summary: result.summary ? result.summary.slice(0, MAX_SUMMARY_CHARS) : 'Completed',
          stdout: result.stdout ? result.stdout.slice(0, MAX_STDOUT_CHARS) : null,
          conversationId: result.conversationId ?? automation.conversationId ?? null,
          stagedBranch,
        });
      } catch (error) {
        if (stopped) return stoppedRunSnapshot(runId, automation.id, reason);
        return finalizeAndNotify(runId, { status: 'failed', reason, error: formatExecError(error) });
      }
    }

    if (!ctx.has('conversations')) {
      return finalizeAndNotify(runId, { status: 'failed', reason, error: 'conversations_unavailable' });
    }

    if (ctx.has('models') && ctx.use('models').readiness() !== 'ready') {
      return finalizeAndNotify(runId, {
        status: scheduled ? 'skipped' : 'failed',
        reason: scheduled ? 'model_not_ready' : reason,
        error: scheduled ? null : 'model_not_ready',
      });
    }

    const conversations = ctx.use('conversations');
    const effectiveRequestId = requestId ?? routineRequestIdFor(runId);
    let targetConversationId: string | null = automation.conversationId ?? null;
    try {
      if (automation.conversationId) {
        const owned = await conversations.list();
        const existing = owned.find(item => item.conversationId === automation.conversationId);
        if (existing) {
          targetConversationId = existing.conversationId;
        } else {
          const existingWorkspace = (await conversations.workspaces()).find(
            item => item.conversationId === automation.conversationId,
          );
          if (existingWorkspace) {
            throw new ModuleError('invalid_automation_conversation');
          }
          targetConversationId = automation.conversationId;
          try {
            await conversations.create({
              conversationId: targetConversationId,
              ...(automation.cwd ? { cwd: automation.cwd } : {}),
              title: automation.name.slice(0, 100),
            });
          } catch (error) {
            if (errorCode(error) === 'conversation_identity_conflict') {
              throw new ModuleError('invalid_automation_conversation');
            }
            throw error;
          }
        }
      } else {
        targetConversationId = randomUUID();
        await conversations.create({
          conversationId: targetConversationId,
          ...(automation.cwd ? { cwd: automation.cwd } : {}),
          title: automation.name.slice(0, 100),
        });
      }

      if (stopped) return stoppedRunSnapshot(runId, automation.id, reason);
      store().setRunConversationId(runId, targetConversationId);

      await conversations.admitRoutineTrigger({
        requestId: effectiveRequestId,
        conversationId: targetConversationId,
        message: prompt,
        routine: {
          automationId: automation.id,
          runId,
          name: automation.name.trim().slice(0, 100) || 'Automation',
        },
      });
      if (stopped) return stoppedRunSnapshot(runId, automation.id, reason);

      const submission = await conversations.submission(targetConversationId, effectiveRequestId);
      if (!submission) {
        return finalizeAndNotify(runId, {
          status: 'failed',
          reason,
          conversationId: targetConversationId,
          error: 'submission_missing',
        });
      }

      const outcome = await submission.wait(BACKGROUND_CONTEXT);
      if (stopped) return stoppedRunSnapshot(runId, automation.id, reason);
      if (outcome.status !== 'done') {
        const detail = outcome.type === 'input' ? outcome.reason : outcome.status;
        return finalizeAndNotify(runId, {
          status: 'failed',
          reason,
          conversationId: targetConversationId,
          error: `agent_turn_${detail}`,
        });
      }

      const result = await conversations.requestResult(targetConversationId, effectiveRequestId);
      if (stopped) return stoppedRunSnapshot(runId, automation.id, reason);
      const reviewAborted =
        typeof conversations.wasReviewAborted === 'function'
          ? await conversations.wasReviewAborted(targetConversationId, effectiveRequestId)
          : false;
      if (stopped) return stoppedRunSnapshot(runId, automation.id, reason);
      return settleFromAgentRequestResult(
        automation.mode,
        runId,
        reason,
        targetConversationId,
        result,
        reviewAborted,
      );
    } catch (error) {
      if (stopped) {
        return {
          id: runId,
          automationId: automation.id,
          status: 'running',
          reason,
          summary: null,
          stdout: null,
          conversationId: targetConversationId as AutomationRun['conversationId'],
          stagedBranch: null,
          startedAt: new Date(ctx.now()).toISOString(),
          finishedAt: null,
          error: null,
          requestId: effectiveRequestId,
        };
      }
      return finalizeAndNotify(runId, {
        status: 'failed',
        reason,
        conversationId: targetConversationId,
        error: formatExecError(error),
      });
    }
  }

  function settleFromAgentRequestResult(
    mode: AutomationMode,
    runId: string,
    reason: string | null,
    conversationId: string,
    result: RequestResult,
    reviewAborted = false,
  ): AutomationRun {
    const stagedBranch =
      mode === 'code_dry_run'
        ? resolveStagedBranchForRun(ctx, conversationId, result.requestId, result.toolResults)
        : null;
    const silentOutcome = extractSilentFromTools(result.toolResults);

    if (reviewAborted) {
      return finishFailedAgentTurn(
        runId,
        reason,
        conversationId,
        '',
        'agent_turn_review_aborted',
        stagedBranch,
      );
    }

    if (result.status !== 'answered') {
      const error = result.truncation
        ? `agent_turn_truncated_${result.truncation}`
        : `agent_turn_${result.status}`;
      return finishFailedAgentTurn(runId, reason, conversationId, '', error, stagedBranch);
    }

    // Strict final-answer-only delivery (ADR-0032 / ADR-0033).
    const finalText = (result.finalAnswer ?? '').trim();

    if (mode === 'code_dry_run') {
      if (stagedBranch) {
        return finalizeAndNotify(runId, {
          status: 'succeeded',
          reason,
          summary: finalText ? summarizeOutput(finalText) : 'Completed',
          stdout: finalText ? finalText.slice(0, MAX_STDOUT_CHARS) : null,
          conversationId,
          stagedBranch,
        });
      }
      if (silentOutcome) {
        return finalizeAndNotify(runId, {
          status: 'silent',
          reason,
          summary: null,
          stdout: null,
          conversationId,
          stagedBranch: null,
          silentReason: silentOutcome.reason ?? 'no_changes',
        });
      }
      return finishFailedAgentTurn(
        runId,
        reason,
        conversationId,
        finalText,
        'dry_run_no_staged_branch',
      );
    }

    if (silentOutcome) {
      return finalizeAndNotify(runId, {
        status: 'silent',
        reason,
        summary: null,
        stdout: null,
        conversationId,
        stagedBranch: null,
        silentReason: silentOutcome.reason ?? 'no_changes',
      });
    }

    return finalizeAndNotify(runId, {
      status: 'succeeded',
      reason,
      summary: finalText ? summarizeOutput(finalText) : 'Completed',
      stdout: finalText ? finalText.slice(0, MAX_STDOUT_CHARS) : null,
      conversationId,
      stagedBranch: null,
    });
  }

  function createRunningRecord(
    automation: AutomationRecord,
    opts: {
      reason: string | null;
      triggerKind: AutomationRunTriggerKind;
      event?: RoutineEvent;
      startedAtMs?: number;
      emitChange?: boolean;
      internal?: boolean;
    },
  ): AutomationRun {
    const runId = randomUUID();
    const needsRequestId = automation.mode !== 'script_only' && !options.agentHandler;
    const requestId = needsRequestId ? routineRequestIdFor(runId) : null;
    activeRunIds.add(runId);
    markLocalRunActive(automation.id, runId);
    try {
      const running = store().createRun({
        internal: opts.internal,
        id: runId,
        automationId: automation.id,
        status: 'running',
        reason: opts.reason,
        conversationId: automation.conversationId,
        startedAtMs: opts.startedAtMs ?? ctx.now(),
        triggerKind: opts.triggerKind,
        eventSource: opts.event?.source ?? null,
        eventType: opts.event?.type ?? null,
        eventId: opts.event?.eventId ?? null,
        requestId,
        mode: automation.mode,
      });
      if (opts.emitChange !== false) emitChanged();
      return running;
    } catch (error) {
      activeRunIds.delete(runId);
      markLocalRunInactive(automation.id, runId);
      throw error;
    }
  }

  async function executeRunningRecord(
    automation: AutomationRecord,
    running: AutomationRun,
    opts: { reason: string | null; scheduled: boolean; event?: RoutineEvent },
  ): Promise<AutomationRun> {
    try {
      if (automation.mode === 'script_only') {
        return await runScriptOnly(automation, running.id, opts.reason, opts.event);
      }
      return await runAgent(
        automation,
        running.id,
        running.requestId ?? null,
        opts.reason,
        opts.scheduled,
        opts.event,
      );
    } finally {
      activeRunIds.delete(running.id);
      markLocalRunInactive(automation.id, running.id);
    }
  }

  async function runNow(
    id: string,
    runOpts?: { internal?: boolean; callerConversationId?: string; callerConversationIds?: readonly string[] },
  ): Promise<AutomationRun> {
    const directCallers: string[] = [];
    if (runOpts?.callerConversationId) directCallers.push(runOpts.callerConversationId);
    if (runOpts?.callerConversationIds) directCallers.push(...runOpts.callerConversationIds);
    const waitingConversations = waitGraph.collectWaitingConversations(directCallers);

    type RunNowOutcome =
      | { kind: 'reject'; code: string; changed: boolean; disposedDeferred?: readonly DisposedDeferredEvent[] }
      | { kind: 'launched'; record: AutomationRecord; running: AutomationRun };

    const outcome = await withAdmissionLock(id, async (): Promise<RunNowOutcome> => {
      const nowMs = ctx.now();
      return store().inTransaction((): RunNowOutcome => {
        const current = store().getRecord(id);
        if (!current) return { kind: 'reject', code: 'unknown_automation', changed: false };

        if (
          (current.expiresAtMs !== null && nowMs >= current.expiresAtMs) ||
          (!current.enabled && current.disabledReason === 'expired')
        ) {
          const stoppedRes = isManualOrEnabled(current)
            ? store().disableAutomationForAutoStopWithDispose(current.id, 'expired', nowMs)
            : { changed: false, disposedDeferred: [] };
          return {
            kind: 'reject',
            code: 'automation_expired',
            changed: stoppedRes.changed,
            disposedDeferred: stoppedRes.disposedDeferred,
          };
        }

        // Check finalized maxRuns ceiling first; an active unfinalized run reports automation_busy per ADR-0033 §7.
        if (
          (current.maxRuns !== null && current.runCount >= current.maxRuns) ||
          (!current.enabled && current.disabledReason === 'max_runs_reached')
        ) {
          const stoppedRes =
            isManualOrEnabled(current) && current.maxRuns !== null && current.runCount >= current.maxRuns
              ? store().disableAutomationForAutoStopWithDispose(current.id, 'max_runs_reached', nowMs)
              : { changed: false, disposedDeferred: [] };
          return {
            kind: 'reject',
            code: 'automation_max_runs_reached',
            changed: stoppedRes.changed,
            disposedDeferred: stoppedRes.disposedDeferred,
          };
        }

        if (
          !current.enabled &&
          current.disabledReason &&
          (current.disabledReason === 'until_first_success' ||
            current.disabledReason.startsWith('until_event_matched:'))
        ) {
          return { kind: 'reject', code: 'automation_stopped_by_until', changed: false };
        }

        if (store().countRunningRuns(current.id) > 0) {
          return { kind: 'reject', code: 'automation_busy', changed: false };
        }

        if (
          current.mode !== 'script_only' &&
          current.conversationId &&
          waitingConversations.has(current.conversationId)
        ) {
          return { kind: 'reject', code: 'automation_conversation_busy', changed: false };
        }

        store().updateSchedulePointers(current.id, {
          lastRunAtMs: nowMs,
          nextRunAtMs: current.nextRunAtMs,
        });
        const created = createRunningRecord(current, {
          internal: runOpts?.internal ?? false,
          reason: 'manual',
          triggerKind: 'manual',
          startedAtMs: nowMs,
          emitChange: false,
        });
        return { kind: 'launched', record: current, running: created };
      });
    });

    if (outcome.kind === 'reject') {
      if (outcome.changed) emitChanged();
      if (outcome.disposedDeferred?.length) ingestor.settleDisposedDeferred(outcome.disposedDeferred);
      throw new ModuleError(outcome.code);
    }

    emitChanged();
    const releaseEdge =
      outcome.record.mode !== 'script_only' && outcome.record.conversationId
        ? waitGraph.trackWaitEdge(outcome.record.conversationId, waitingConversations)
        : () => {};
    try {
      return await executeRunningRecord(outcome.record, outcome.running, {
        reason: 'manual',
        scheduled: false,
      });
    } finally {
      releaseEdge();
    }
  }

  const ingestor = createEventIngestor({
    store,
    now: ctx.now,
    isStopped: () => stopped,
    emitChanged,
    withAdmissionLock,
    hasActiveLocalRun,
    checkTimeGates,
    checkGates,
    createRunningRecord,
    executeRunningRecord,
    trackInFlight,
  });
  const ingestEvent = ingestor.ingestEvent;

  const reconcileRunningRuns = createRunReconciler({
    store,
    ctx,
    isStopped: () => stopped,
    activeRunIds,
    watchedRunIds,
    markLocalRunActive,
    markLocalRunInactive,
    finalizeAndNotify,
    settleFromAgentRequestResult,
    trackInFlight,
  });

  const { tickDue, drainDue } = createDueScheduler({
    store,
    now: ctx.now,
    maxCatchUpMs,
    isStopped: () => stopped,
    emitChanged,
    withAdmissionLock,
    checkTimeGates,
    checkGates,
    createRunningRecord,
    executeRunningRecord,
    trackInFlight,
    reconcileRunningRuns: () => reconcileRunningRuns(),
    drainAllDeferred: () => ingestor.drainAllDeferred(),
    settleDisposedDeferred: ingestor.settleDisposedDeferred,
  });

  function stop(): void {
    stopped = true;
    ingestor.stop();
  }

  return {
    runNow,
    drainDue,
    tickDue,
    ingestEvent,
    drainDeferred: ingestor.drainAllDeferred,
    drainDeferredForAutomation: ingestor.drainDeferredForAutomation,
    settleDisposedDeferred: ingestor.settleDisposedDeferred,
    onAutomationDeleted: ingestor.onAutomationDeleted,
    reconcileRunningRuns,
    stop,
  };
}
