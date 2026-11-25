import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import {
  HookRunRecordSchema,
  MAX_HOOK_OUTPUT_BYTES,
  MAX_RECENT_RUNS,
  type HookExecutionOutcome,
  type HookPayload,
  type HookRunRecord,
  type HookRunStatus,
  type ResolvedHookRule,
} from './types.js';

const MAX_ADDITIONAL_CONTEXT_CHARS = 2000;
const KILL_GRACE_MS = 200;

export class HookRunBuffer {
  private readonly records: HookRunRecord[] = [];

  push(record: HookRunRecord): void {
    this.records.unshift(record);
    if (this.records.length > MAX_RECENT_RUNS) {
      this.records.length = MAX_RECENT_RUNS;
    }
  }

  list(limit?: number): HookRunRecord[] {
    const count =
      typeof limit === 'number' && Number.isFinite(limit)
        ? Math.max(1, Math.min(MAX_RECENT_RUNS, Math.trunc(limit)))
        : MAX_RECENT_RUNS;
    return this.records.slice(0, count);
  }
}

function truncateText(text: string, maxChars = MAX_HOOK_OUTPUT_BYTES): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars);
}

function combineOutput(stdout: string, stderr: string): string {
  const out = stdout.trim();
  const err = stderr.trim();
  if (out && err) return truncateText(`${out}\n${err}`);
  return truncateText(out || err);
}

type ParsedHookDirective = {
  blocked: boolean;
  reason?: string | undefined;
  additionalContext?: string | undefined;
};

function parseDirectiveObject(raw: unknown): ParsedHookDirective {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { blocked: false };
  }
  const obj = raw as Record<string, unknown>;
  const specific =
    obj.hookSpecificOutput && typeof obj.hookSpecificOutput === 'object' && !Array.isArray(obj.hookSpecificOutput)
      ? (obj.hookSpecificOutput as Record<string, unknown>)
      : undefined;

  let blocked = false;
  let reason: string | undefined;

  if (obj.decision === 'block') {
    blocked = true;
    if (typeof obj.reason === 'string' && obj.reason.trim()) reason = obj.reason.trim();
  } else if (obj.continue === false) {
    blocked = true;
    if (typeof obj.stopReason === 'string' && obj.stopReason.trim()) reason = obj.stopReason.trim();
  } else if (specific?.permissionDecision === 'deny') {
    blocked = true;
    if (typeof specific.permissionDecisionReason === 'string' && specific.permissionDecisionReason.trim()) {
      reason = specific.permissionDecisionReason.trim();
    }
  }

  let additionalContext: string | undefined;
  const rawContext =
    typeof obj.additionalContext === 'string'
      ? obj.additionalContext
      : typeof specific?.additionalContext === 'string'
        ? specific.additionalContext
        : undefined;
  if (rawContext && rawContext.trim()) {
    additionalContext = rawContext.trim().slice(0, MAX_ADDITIONAL_CONTEXT_CHARS);
  }

  return {
    blocked,
    ...(reason ? { reason } : {}),
    ...(additionalContext ? { additionalContext } : {}),
  };
}

export function parseHookOutputJson(rawText: string): ParsedHookDirective {
  const trimmed = rawText.trim();
  if (!trimmed) return { blocked: false };
  try {
    return parseDirectiveObject(JSON.parse(trimmed));
  } catch {
    const lines = trimmed.split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]!.trim();
      if (!line.startsWith('{')) continue;
      try {
        return parseDirectiveObject(JSON.parse(line));
      } catch {
        /* keep searching */
      }
    }
    return { blocked: false };
  }
}

async function resolveSpawnCwd(cwd: string): Promise<string> {
  if (cwd) {
    const info = await stat(cwd).catch(() => null);
    if (info?.isDirectory()) return cwd;
  }
  return homedir();
}

function killProcessTree(pid: number | undefined, signal: NodeJS.Signals): void {
  if (!pid) return;
  try {
    if (process.platform !== 'win32') {
      process.kill(-pid, signal);
    } else {
      process.kill(pid, signal);
    }
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      /* process already exited */
    }
  }
}

async function runCommandHook(
  rule: ResolvedHookRule,
  payload: HookPayload,
  now: () => number,
): Promise<HookExecutionOutcome> {
  const startedAt = now();
  const spawnCwd = await resolveSpawnCwd(payload.cwd);
  const command = rule.command ?? '';

  return new Promise(resolveOutcome => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      WIVYN_HOOK_EVENT: payload.event,
      CLAUDE_PROJECT_DIR: spawnCwd,
      WIVYN_PROJECT_DIR: spawnCwd,
      ...(rule.pluginRoot
        ? { CLAUDE_PLUGIN_ROOT: rule.pluginRoot, WIVYN_PLUGIN_ROOT: rule.pluginRoot }
        : {}),
    };

    const child = spawn('/bin/sh', ['-c', command], {
      cwd: spawnCwd,
      env,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (exitCode: number | null, spawnError?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);

      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      const durationMs = Math.max(0, Math.round(now() - startedAt));
      const at = new Date(now()).toISOString();

      let status: HookRunStatus = 'ok';
      let blocked = false;
      let reason: string | undefined;
      let additionalContext: string | undefined;
      let output = combineOutput(stdout, stderr);

      if (spawnError) {
        status = 'error';
        output = truncateText(spawnError.message);
      } else if (timedOut) {
        status = 'timeout';
        if (!output) output = `Hook timed out after ${rule.timeoutMs}ms`;
      } else if (payload.event === 'PreToolUse' && exitCode === 2) {
        status = 'blocked';
        blocked = true;
        reason = stderr.trim() || stdout.trim() || 'Blocked by PreToolUse hook';
      } else if (exitCode === 0) {
        const parsed = parseHookOutputJson(stdout);
        if (payload.event === 'PreToolUse' && parsed.blocked) {
          status = 'blocked';
          blocked = true;
          reason = parsed.reason || 'Blocked by PreToolUse hook';
        } else {
          status = 'ok';
          if (payload.event === 'PostToolUse' && parsed.additionalContext) {
            additionalContext = parsed.additionalContext;
          }
        }
      } else {
        status = 'error';
      }

      const record = HookRunRecordSchema.parse({
        id: randomUUID(),
        hookId: rule.id,
        event: rule.event,
        toolName: payload.toolName,
        status,
        durationMs,
        exitCode,
        output,
        at,
      });

      resolveOutcome({
        record,
        blocked,
        ...(reason ? { reason } : {}),
        ...(additionalContext ? { additionalContext } : {}),
      });
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid, 'SIGTERM');
      killTimer = setTimeout(() => killProcessTree(child.pid, 'SIGKILL'), KILL_GRACE_MS);
      killTimer.unref();
    }, rule.timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= MAX_HOOK_OUTPUT_BYTES) return;
      const remaining = MAX_HOOK_OUTPUT_BYTES - stdoutBytes;
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      stdoutChunks.push(slice);
      stdoutBytes += slice.length;
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes >= MAX_HOOK_OUTPUT_BYTES) return;
      const remaining = MAX_HOOK_OUTPUT_BYTES - stderrBytes;
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      stderrChunks.push(slice);
      stderrBytes += slice.length;
    });

    child.on('error', error => finish(null, error));
    child.on('close', code => finish(code));

    child.stdin?.on('error', () => {
      /* ignore EPIPE if command closes stdin early */
    });
    child.stdin?.end(JSON.stringify(payload));
  });
}

async function readBoundedResponseText(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < MAX_HOOK_OUTPUT_BYTES) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = MAX_HOOK_OUTPUT_BYTES - total;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function runHttpHook(
  rule: ResolvedHookRule,
  payload: HookPayload,
  now: () => number,
): Promise<HookExecutionOutcome> {
  const startedAt = now();
  const url = rule.url ?? '';

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(rule.timeoutMs),
    });
    const bodyText = await readBoundedResponseText(response);
    const durationMs = Math.max(0, Math.round(now() - startedAt));
    const at = new Date(now()).toISOString();

    let status: HookRunStatus = response.ok ? 'ok' : 'error';
    let blocked = false;
    let reason: string | undefined;
    let additionalContext: string | undefined;

    if (response.ok) {
      const parsed = parseHookOutputJson(bodyText);
      if (payload.event === 'PreToolUse' && parsed.blocked) {
        status = 'blocked';
        blocked = true;
        reason = parsed.reason || 'Blocked by PreToolUse hook';
      } else if (payload.event === 'PostToolUse' && parsed.additionalContext) {
        additionalContext = parsed.additionalContext;
      }
    }

    const record = HookRunRecordSchema.parse({
      id: randomUUID(),
      hookId: rule.id,
      event: rule.event,
      toolName: payload.toolName,
      status,
      durationMs,
      exitCode: response.status,
      output: truncateText(bodyText.trim()),
      at,
    });

    return {
      record,
      blocked,
      ...(reason ? { reason } : {}),
      ...(additionalContext ? { additionalContext } : {}),
    };
  } catch (error) {
    const durationMs = Math.max(0, Math.round(now() - startedAt));
    const at = new Date(now()).toISOString();
    const isTimeout =
      error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    const message = error instanceof Error ? error.message : String(error);

    const record = HookRunRecordSchema.parse({
      id: randomUUID(),
      hookId: rule.id,
      event: rule.event,
      toolName: payload.toolName,
      status: isTimeout ? 'timeout' : 'error',
      durationMs,
      exitCode: null,
      output: truncateText(isTimeout ? `Hook timed out after ${rule.timeoutMs}ms` : message),
      at,
    });

    return { record, blocked: false };
  }
}

export async function executeHookRule(
  rule: ResolvedHookRule,
  payload: HookPayload,
  now: () => number,
): Promise<HookExecutionOutcome> {
  if (rule.type === 'http') {
    return runHttpHook(rule, payload, now);
  }
  return runCommandHook(rule, payload, now);
}
