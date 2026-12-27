import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { access, constants, realpath, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { errorCode, ModuleError, type QuietHours, TASK_TOOL, TaskDetailsSchema } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, type ModuleContext } from '../../runtime/module.js';
import type { RequestToolResult } from '../conversations/types.js';
import { isInQuietHours, isWithinActiveHours, planCatchUp, SEVEN_DAYS_MS } from './cron.js';
import type { AutomationRun } from './schema.js';
import { type AutomationRecord, type AutomationsStore, assertSafeRelativeScriptPath } from './store.js';

const execFileAsync = promisify(execFile);

export const DEFAULT_SCRIPT_TIMEOUT_MS = 60_000;
export const DEFAULT_QUIET_HOURS: QuietHours = {
  enabled: true,
  startMinute: 23 * 60,
  endMinute: 8 * 60,
};

const MAX_STDOUT_CHARS = 64_000;
const MAX_SUMMARY_CHARS = 2_000;
const MAX_ERROR_CHARS = 2_000;
const MAX_SCRIPT_BUFFER_BYTES = 1024 * 1024;
const DEFER_RETRY_MS = 60_000;

export const CODE_DRY_RUN_INSTRUCTION = [
  '[Automation mode: code_dry_run]',
  'Run all code edits and file modifications inside an isolated LayerFS `dry_run` subagent (`task({ kind: "general", mode: "dry_run", ... })`) so background code changes stay staged on a LayerFS branch without mutating the host working tree.',
  'Include the staged branch ID and a concise summary of proposed changes in your reply so the owner can review and apply or discard them.',
].join('\n');

const SECRET_ENV_PATTERNS = [/_API_KEY$/i, /_TOKEN$/i, /^WIVYN_/i];

export type AgentExecutionResult = {
  summary?: string | null;
  stdout?: string | null;
  conversationId?: string | null;
  stagedBranch?: string | null;
};

export type AgentExecutionHandler = (params: {
  automation: AutomationRecord;
  prompt: string;
  runId: string;
  dryRun: boolean;
}) => Promise<AgentExecutionResult>;

export type RunnerOptions = {
  scriptTimeoutMs?: number;
  maxCatchUpMs?: number;
  getQuietHours?: () => QuietHours;
  isIdle?: () => Promise<boolean> | boolean;
  agentHandler?: AgentExecutionHandler;
  onRunCompleted?: (run: AutomationRun) => void;
  onChanged?: () => void;
};

/** Strips `*_API_KEY`, `*_TOKEN`, and `WIVYN_*` secret environment variables before running scripts. */
export function sanitizeScriptEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (SECRET_ENV_PATTERNS.some(pattern => pattern.test(key))) continue;
    clean[key] = value;
  }
  return clean;
}

/**
 * Resolves a script path strictly inside `<home>/scripts/`, rejecting both lexical path traversal
 * (`..`, absolute paths, null bytes) and symlink escapes outside `<home>/scripts/`.
 */
export async function resolveSafeScriptPath(home: string, rawPath: string): Promise<string> {
  const normalized = assertSafeRelativeScriptPath(home, rawPath);
  const scriptsRoot = resolve(home, 'scripts');
  const candidate = resolve(scriptsRoot, normalized);

  let realRoot: string;
  try {
    realRoot = await realpath(scriptsRoot);
  } catch {
    throw new ModuleError('script_not_found');
  }

  let realCandidate: string;
  try {
    realCandidate = await realpath(candidate);
  } catch {
    throw new ModuleError('script_not_found');
  }

  const realRel = relative(realRoot, realCandidate);
  if (!realRel || realRel === '.' || realRel.startsWith('..') || isAbsolute(realRel)) {
    throw new ModuleError('script_path_traversal_rejected');
  }

  const info = await stat(realCandidate);
  if (!info.isFile()) throw new ModuleError('invalid_script_path');
  return realCandidate;
}

function summarizeOutput(text: string): string {
  const firstLine = text
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(Boolean);
  const chosen = firstLine ?? text.trim();
  return chosen.slice(0, MAX_SUMMARY_CHARS);
}

/** Reads the active staged LayerFS branch from structured `task` tool results for a single run. */
export function extractStagedBranchFromTools(
  toolResults: readonly RequestToolResult[],
): string | null {
  const active: string[] = [];
  const pushBranch = (branch: string | undefined) => {
    const trimmed = branch?.trim();
    if (!trimmed) return;
    const idx = active.indexOf(trimmed);
    if (idx >= 0) active.splice(idx, 1);
    active.push(trimmed);
  };
  const dropBranch = (branch: string | undefined) => {
    const trimmed = branch?.trim();
    if (!trimmed) return;
    const idx = active.indexOf(trimmed);
    if (idx >= 0) active.splice(idx, 1);
  };

  for (const tool of toolResults) {
    if (tool.name !== TASK_TOOL || tool.isError) continue;
    const parsed = TaskDetailsSchema.safeParse(tool.details);
    if (!parsed.success) continue;
    const details = parsed.data;
    if (details.action === 'apply' || details.action === 'discard') {
      dropBranch(details.branch);
      continue;
    }
    if (details.stagedBranch) pushBranch(details.stagedBranch);
    if (details.tasks) {
      for (const child of details.tasks) {
        if (!child.error && child.stagedBranch) pushBranch(child.stagedBranch);
      }
    }
  }
  const branch = active.at(-1);
  return branch ? branch.slice(0, 200) : null;
}

function formatExecError(error: unknown): string {
  if (error instanceof ModuleError) return error.code;
  if (error && typeof error === 'object') {
    const err = error as {
      killed?: boolean;
      signal?: string | null;
      code?: string | number;
      stderr?: string;
      message?: string;
    };
    if (err.killed && err.signal) return `script_timeout (${err.signal})`;
    const stderr = typeof err.stderr === 'string' ? err.stderr.trim() : '';
    if (stderr) return stderr.slice(0, MAX_ERROR_CHARS);
    if (typeof err.message === 'string' && err.message.trim()) {
      return err.message.trim().slice(0, MAX_ERROR_CHARS);
    }
  }
  return String(error).slice(0, MAX_ERROR_CHARS);
}

export function buildAgentPrompt(automation: AutomationRecord): string {
  const base = (automation.prompt ?? '').trim();
  if (automation.mode === 'code_dry_run') {
    return `${base}\n\n${CODE_DRY_RUN_INSTRUCTION}`;
  }
  return base;
}

function readPulseQuietHours(ctx: ModuleContext): QuietHours {
  if (ctx.has('pulse')) {
    const pulseApi = ctx.use('pulse') as { quietHours?: () => QuietHours };
    if (typeof pulseApi.quietHours === 'function') {
      try {
        return pulseApi.quietHours();
      } catch {
        // Fall through to SQLite lookup.
      }
    }
  }
  const pulseDbPath = join(dirname(ctx.directory), 'pulse', 'pulse.sqlite');
  if (!existsSync(pulseDbPath)) return { ...DEFAULT_QUIET_HOURS };
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(pulseDbPath, { readOnly: true });
    const row = db.prepare('SELECT enabled, start_minute, end_minute FROM quiet_hours WHERE id = 1').get() as
      | { enabled: number; start_minute: number; end_minute: number }
      | undefined;
    if (!row) return { ...DEFAULT_QUIET_HOURS };
    return {
      enabled: Number(row.enabled) !== 0,
      startMinute: Number(row.start_minute),
      endMinute: Number(row.end_minute),
    };
  } catch {
    return { ...DEFAULT_QUIET_HOURS };
  } finally {
    db?.close();
  }
}

async function resolveScriptInvocation(scriptFile: string): Promise<{ command: string; args: string[] }> {
  try {
    await access(scriptFile, constants.X_OK);
    return { command: scriptFile, args: [] };
  } catch {
    const ext = extname(scriptFile).toLowerCase();
    if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
      return { command: process.execPath, args: [scriptFile] };
    }
    if (ext === '.sh') {
      return { command: '/bin/sh', args: [scriptFile] };
    }
    return { command: scriptFile, args: [] };
  }
}

export function createAutomationRunner(
  store: () => AutomationsStore,
  ctx: ModuleContext,
  options: RunnerOptions = {},
) {
  const scriptTimeoutMs = options.scriptTimeoutMs ?? DEFAULT_SCRIPT_TIMEOUT_MS;
  const maxCatchUpMs = options.maxCatchUpMs ?? SEVEN_DAYS_MS;
  let draining: Promise<AutomationRun[]> | null = null;

  const emitChanged = () => options.onChanged?.();
  const notifyCompleted = (run: AutomationRun) => {
    if (run.status === 'succeeded' || run.status === 'failed') {
      options.onRunCompleted?.(run);
    }
  };

  async function checkGates(automation: AutomationRecord, nowMs: number): Promise<string | null> {
    if (automation.respectQuietHours) {
      const quiet = options.getQuietHours ? options.getQuietHours() : readPulseQuietHours(ctx);
      if (isInQuietHours(nowMs, quiet)) return 'quiet_hours';
    }
    if (!isWithinActiveHours(nowMs, automation.activeHoursStartMinute, automation.activeHoursEndMinute)) {
      return 'outside_active_hours';
    }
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
  ): Promise<AutomationRun> {
    if (!automation.scriptPath) {
      return store().finishRun(runId, {
        status: 'failed',
        reason,
        error: 'script_path_required',
      });
    }

    let scriptFile: string;
    try {
      scriptFile = await resolveSafeScriptPath(ctx.home, automation.scriptPath);
    } catch (error) {
      const code =
        error instanceof ModuleError && error.code === 'invalid_script_path'
          ? 'script_path_traversal_rejected'
          : formatExecError(error);
      return store().finishRun(runId, {
        status: 'failed',
        reason,
        error: code,
      });
    }

    try {
      const { command, args } = await resolveScriptInvocation(scriptFile);
      const { stdout } = await execFileAsync(command, args, {
        cwd: automation.cwd ?? dirname(scriptFile),
        env: sanitizeScriptEnv(process.env),
        timeout: scriptTimeoutMs,
        maxBuffer: MAX_SCRIPT_BUFFER_BYTES,
        encoding: 'utf8',
      });
      const trimmed = stdout.trim();
      if (trimmed.length === 0) {
        return store().finishRun(runId, {
          status: 'silent',
          reason,
          summary: null,
          stdout: null,
        });
      }
      const bounded = trimmed.slice(0, MAX_STDOUT_CHARS);
      return store().finishRun(runId, {
        status: 'succeeded',
        reason,
        summary: summarizeOutput(bounded),
        stdout: bounded,
      });
    } catch (error) {
      const errObj = error as { stdout?: unknown } | null;
      const rawOut = typeof errObj?.stdout === 'string' ? errObj.stdout.trim() : '';
      return store().finishRun(runId, {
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
    reply: string,
    error: string,
    stagedBranch: string | null = null,
  ): AutomationRun {
    return store().finishRun(runId, {
      status: 'failed',
      reason,
      summary: reply ? summarizeOutput(reply) : null,
      stdout: reply ? reply.slice(0, MAX_STDOUT_CHARS) : null,
      conversationId,
      stagedBranch,
      error,
    });
  }

  async function runAgent(
    automation: AutomationRecord,
    runId: string,
    reason: string | null,
    scheduled: boolean,
  ): Promise<AutomationRun> {
    const prompt = buildAgentPrompt(automation);
    if (!prompt) {
      return store().finishRun(runId, { status: 'failed', reason, error: 'prompt_required' });
    }

    if (options.agentHandler) {
      try {
        const result = await options.agentHandler({
          automation,
          prompt,
          runId,
          dryRun: automation.mode === 'code_dry_run',
        });
        const stagedBranch =
          automation.mode === 'code_dry_run'
            ? (result.stagedBranch?.trim().slice(0, 200) || null)
            : (result.stagedBranch ?? null);
        if (automation.mode === 'code_dry_run' && !stagedBranch) {
          return store().finishRun(runId, {
            status: 'failed',
            reason,
            summary: result.summary ? result.summary.slice(0, MAX_SUMMARY_CHARS) : null,
            stdout: result.stdout ? result.stdout.slice(0, MAX_STDOUT_CHARS) : null,
            conversationId: result.conversationId ?? automation.conversationId ?? null,
            stagedBranch: null,
            error: 'dry_run_no_staged_branch',
          });
        }
        return store().finishRun(runId, {
          status: 'succeeded',
          reason,
          summary: result.summary ? result.summary.slice(0, MAX_SUMMARY_CHARS) : 'Completed',
          stdout: result.stdout ? result.stdout.slice(0, MAX_STDOUT_CHARS) : null,
          conversationId: result.conversationId ?? automation.conversationId ?? null,
          stagedBranch,
        });
      } catch (error) {
        return store().finishRun(runId, {
          status: 'failed',
          reason,
          error: formatExecError(error),
        });
      }
    }

    if (!ctx.has('conversations')) {
      return store().finishRun(runId, {
        status: 'failed',
        reason,
        error: 'conversations_unavailable',
      });
    }

    if (ctx.has('models') && ctx.use('models').readiness() !== 'ready') {
      return store().finishRun(runId, {
        status: scheduled ? 'skipped' : 'failed',
        reason: scheduled ? 'model_not_ready' : reason,
        error: scheduled ? null : 'model_not_ready',
      });
    }

    const conversations = ctx.use('conversations');
    let targetConversationId: string | null = automation.conversationId ?? null;
    try {
      const requestId = randomUUID();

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

      await conversations.admitRoutineTrigger({
        requestId,
        conversationId: targetConversationId,
        message: prompt,
        routine: {
          automationId: automation.id,
          runId,
          name: automation.name.trim().slice(0, 100) || 'Automation',
        },
      });
      const submission = await conversations.submission(targetConversationId, requestId);
      if (!submission) {
        return store().finishRun(runId, {
          status: 'failed',
          reason,
          conversationId: targetConversationId,
          error: 'submission_missing',
        });
      }

      const outcome = await submission.wait(BACKGROUND_CONTEXT);
      if (outcome.status !== 'done') {
        const detail = outcome.type === 'input' ? outcome.reason : outcome.status;
        return store().finishRun(runId, {
          status: 'failed',
          reason,
          conversationId: targetConversationId,
          error: `agent_turn_${detail}`,
        });
      }

      const result = await conversations.requestResult(targetConversationId, requestId);
      const lastReply = result.reply;
      const stagedBranch =
        automation.mode === 'code_dry_run' ? extractStagedBranchFromTools(result.toolResults) : null;
      if (result.status !== 'answered') {
        const error = result.truncation ? `agent_turn_truncated_${result.truncation}` : `agent_turn_${result.status}`;
        return finishFailedAgentTurn(runId, reason, targetConversationId, lastReply, error, stagedBranch);
      }
      if (automation.mode === 'code_dry_run' && !stagedBranch) {
        return finishFailedAgentTurn(runId, reason, targetConversationId, lastReply, 'dry_run_no_staged_branch');
      }

      return store().finishRun(runId, {
        status: 'succeeded',
        reason,
        summary: lastReply ? summarizeOutput(lastReply) : 'Completed',
        stdout: lastReply ? lastReply.slice(0, MAX_STDOUT_CHARS) : null,
        conversationId: targetConversationId,
        stagedBranch,
      });
    } catch (error) {
      return store().finishRun(runId, {
        status: 'failed',
        reason,
        conversationId: targetConversationId,
        error: formatExecError(error),
      });
    }
  }

  async function executeRecord(
    automation: AutomationRecord,
    opts: { reason: string | null; scheduled: boolean },
  ): Promise<AutomationRun> {
    const running = store().createRun({
      automationId: automation.id,
      status: 'running',
      reason: opts.reason,
      conversationId: automation.conversationId,
    });
    emitChanged();

    const finished =
      automation.mode === 'script_only'
        ? await runScriptOnly(automation, running.id, opts.reason)
        : await runAgent(automation, running.id, opts.reason, opts.scheduled);

    emitChanged();
    notifyCompleted(finished);
    return finished;
  }

  async function runNow(id: string): Promise<AutomationRun> {
    const record = store().getRecord(id);
    if (!record) throw new ModuleError('unknown_automation');
    const nowMs = ctx.now();
    store().updateSchedulePointers(record.id, {
      lastRunAtMs: nowMs,
      nextRunAtMs: record.nextRunAtMs,
    });
    return executeRecord(record, { reason: 'manual', scheduled: false });
  }

  async function drainDueInternal(): Promise<AutomationRun[]> {
    const nowMs = ctx.now();
    const due = store().dueAutomations(nowMs);
    const runs: AutomationRun[] = [];

    for (const record of due) {
      const plan = planCatchUp(
        {
          scheduleKind: record.scheduleKind,
          cronExpr: record.cronExpr,
          intervalMinutes: record.intervalMinutes,
          runAtMs: record.runAtMs,
        },
        record.nextRunAtMs,
        nowMs,
        maxCatchUpMs,
      );

      if (plan.kind === 'not_due') continue;

      if (plan.kind === 'expired') {
        store().updateSchedulePointers(record.id, { nextRunAtMs: plan.nextRunAt });
        const skipped = store().createRun({
          automationId: record.id,
          status: 'skipped',
          reason: `missed_window_expired: ${plan.missedCount} slot(s) older than 7d`,
          startedAtMs: nowMs,
          finishedAtMs: nowMs,
        });
        emitChanged();
        runs.push(skipped);
        continue;
      }

      const catchUpNote =
        plan.collapsedCount > 0 ? `catch_up: collapsed ${plan.collapsedCount} older missed slot(s)` : null;

      const gateReason = await checkGates(record, nowMs);
      if (gateReason) {
        const nextAfterGate = record.scheduleKind === 'once' ? nowMs + DEFER_RETRY_MS : plan.nextRunAt;
        store().updateSchedulePointers(record.id, { nextRunAtMs: nextAfterGate });
        const skipped = store().createRun({
          automationId: record.id,
          status: 'skipped',
          reason: catchUpNote ? `${gateReason} (${catchUpNote})` : gateReason,
          startedAtMs: nowMs,
          finishedAtMs: nowMs,
        });
        emitChanged();
        runs.push(skipped);
        continue;
      }

      store().updateSchedulePointers(record.id, {
        lastRunAtMs: nowMs,
        nextRunAtMs: plan.nextRunAt,
      });
      const finished = await executeRecord(record, {
        reason: catchUpNote,
        scheduled: true,
      });
      runs.push(finished);
    }

    return runs;
  }

  async function drainDue(): Promise<AutomationRun[]> {
    if (draining) return draining;
    draining = drainDueInternal().finally(() => {
      draining = null;
    });
    return draining;
  }

  return {
    runNow,
    drainDue,
  };
}
