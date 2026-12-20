/**
 * Driving a Wivyn window through `cua-driver` in the background, shared by `pnpm smoke:gui` and the GUI mode of
 * `pnpm eval`. Controls are found by their accessibility id or text in the window's accessibility tree.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type WindowState = {
  snapshot_id?: string;
  tree_markdown?: string;
  degraded?: boolean;
  degraded_reason?: string;
  on_current_space?: boolean;
};

export function resolveCuaBinary(): string {
  const candidates = [
    process.env.CUA_DRIVER_PATH,
    join(homedir(), '.local/bin/cua-driver'),
    '/opt/homebrew/bin/cua-driver',
    '/usr/local/bin/cua-driver',
  ].filter((v): v is string => Boolean(v));
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return 'cua-driver';
}

const cuaBin = resolveCuaBinary();

export async function cua<T = Record<string, unknown>>(command: string, payload?: Record<string, unknown>): Promise<T> {
  const args = payload ? [command, JSON.stringify(payload)] : [command];
  const { stdout } = await execFileAsync(cuaBin, args, { maxBuffer: 16 * 1024 * 1024 });
  const parsed = JSON.parse(stdout) as Record<string, unknown>;
  return ((parsed.structuredContent as T | undefined) ?? (parsed as T));
}

export function findTokenById(state: WindowState, id: string, requireEnabled = false): string | null {
  const snap = state.snapshot_id;
  const md = state.tree_markdown ?? '';
  if (!snap || !md) return null;
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`- \\[(\\d+)\\]([^\\n]*\\bid=${escaped}(?:\\s|\\])[^\\n]*)`);
  const match = pattern.exec(md);
  if (!match) return null;
  if (requireEnabled && /\benabled=false\b|\bdisabled\b/.test(match[2]!)) return null;
  return `${snap}:${match[1]}`;
}

export function findTokenByText(state: WindowState, rolePrefix: string, text: string): string | null {
  const snap = state.snapshot_id;
  const md = state.tree_markdown ?? '';
  if (!snap || !md) return null;
  for (const line of md.split('\n')) {
    const idxMatch = /- \[(\d+)\]\s+(\S+)/.exec(line);
    if (!idxMatch) continue;
    const [, idx, role] = idxMatch;
    if (!role!.startsWith(rolePrefix)) continue;
    if (line.includes(text)) return `${snap}:${idx}`;
  }
  return null;
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The window helpers for one `cua-driver` session. */
export function driver(session: string) {
  async function readWindow(pid: number, windowId: number, query?: string): Promise<WindowState> {
    const state = await cua<WindowState>('get_window_state', {
      pid,
      window_id: windowId,
      include_screenshot: false,
      max_elements: 500,
      timeout_ms: 4000,
      ...(query ? { query } : {}),
      session,
    });
    if (state.degraded && (state.degraded_reason?.includes('ax_window_unresolved') || state.degraded_reason?.includes('screen_locked'))) {
      throw new Error(
        `cua_background_space_unavailable: ${state.degraded_reason} (Switch to a regular macOS desktop Space rather than an exclusive full-screen Space to run background GUI smoke without focus steal.)`,
      );
    }
    return state;
  }

  async function waitForWindow<T>(
    pid: number,
    windowId: number,
    check: (state: WindowState) => T | null | false | undefined,
    description: string,
    timeoutMs = 10_000,
    query?: string,
  ): Promise<{ state: WindowState; value: T }> {
    const deadline = Date.now() + timeoutMs;
    let lastState: WindowState = {};
    let unresolved: unknown;
    while (Date.now() < deadline) {
      try {
        lastState = await readWindow(pid, windowId, query);
        unresolved = undefined;
      } catch (error) {
        // A window that just opened has no accessibility element for a moment; only a lasting gap is a failure.
        if (!(error instanceof Error && error.message.includes('ax_window_unresolved'))) throw error;
        unresolved = error;
        await sleep(200);
        continue;
      }
      const result = check(lastState);
      if (result) return { state: lastState, value: result };
      await sleep(200);
    }
    if (unresolved) throw unresolved;
    throw new Error(`Timed out waiting for ${description}.\nLast AX tree:\n${lastState.tree_markdown ?? '(empty)'}`);
  }

  async function clickId(pid: number, windowId: number, id: string, timeoutMs = 8_000): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const { value: token } = await waitForWindow(pid, windowId, s => findTokenById(s, id, true), `enabled id=${id}`, timeoutMs);
      try {
        await cua('click', {
          target: { kind: 'window', pid, window_id: windowId },
          element_token: token,
          session,
        });
        return;
      } catch (error) {
        const text = error instanceof Error ? `${error.message}\n${(error as { stdout?: string }).stdout ?? ''}` : String(error);
        if (attempt < 2 && (text.includes('-25200') || text.includes('stale') || text.includes('element_disabled'))) {
          await sleep(220);
          continue;
        }
        throw error;
      }
    }
  }

  async function typeId(pid: number, windowId: number, id: string, text: string): Promise<void> {
    const { value: token } = await waitForWindow(pid, windowId, s => findTokenById(s, id), `id=${id}`, 8_000);
    await cua('type_text', {
      target: { kind: 'window', pid, window_id: windowId },
      element_token: token,
      text,
      session,
    });
  }

  async function sendComposerMessage(pid: number, windowId: number, message: string): Promise<void> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const { value: inputToken } = await waitForWindow(pid, windowId, s => findTokenById(s, 'composer.input'), 'composer.input');
      await cua('set_value', { pid, element_token: inputToken, value: message, session });
      await sleep(120);
      const check = await readWindow(pid, windowId);
      if (findTokenById(check, 'composer.seal', true)) {
        await clickId(pid, windowId, 'composer.seal', 5_000);
        return;
      }
    }
    throw new Error(`Failed to populate composer.input with "${message}"`);
  }

  async function quitAppCleanly(pid: number, windowId: number): Promise<void> {
    await cua('hotkey', {
      target: { kind: 'window', pid, window_id: windowId },
      keys: ['cmd', 'q'],
      session,
    }).catch(() => {});
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && alive(pid)) {
      await sleep(150);
    }
    assert.equal(alive(pid), false, `Expected Wivyn (pid ${pid}) to exit cleanly on Cmd+Q`);
  }
  return { readWindow, waitForWindow, clickId, typeId, sendComposerMessage, quitAppCleanly };
}
