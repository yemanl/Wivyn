/**
 * Working the installed Wivyn Nightly through `cua-driver` in the background, for measurements that need the model the
 * owner configured there (`pnpm eval:gui`, `pnpm eval:cache`). Its key stays in the app; nothing here reads
 * `config.json`. Nightly must not be running when a measurement starts: the folders it works in are added to Nightly's
 * project list before launch and hidden again after it quits.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';
import { cua, driver, type WindowState } from './cua.js';

const APP = '/Applications/Wivyn Nightly.app';
const HOME = join(homedir(), '.wivyn-nightly');
const execFileAsync = promisify(execFile);

export type Status = 'completed' | 'failed' | 'cancelled';

export async function running() {
  const { stdout } = await execFileAsync('pgrep', ['-f', `${APP}/Contents/MacOS/`]).catch(() => ({ stdout: '' }));
  return stdout.trim().length > 0;
}

export async function appVersion() {
  const read = async (key: string) => (await execFileAsync('defaults', ['read', join(APP, 'Contents', 'Info'), key]).catch(() => ({ stdout: '' }))).stdout.trim();
  const sha = await read('WivynGitSHA');
  return `${await read('CFBundleShortVersionString')}${sha ? `-nightly.${sha}` : ''}`;
}

type Project = { cwd: string; pinned: boolean; lastUsedAt: string; hidden: boolean };

/** Shows `folders` in Nightly's project list, or hides them again, rewriting `projects.json` whole the way the core does. */
export async function showProjects(folders: readonly string[], shown: boolean) {
  if (await running()) throw new Error('Quit Wivyn Nightly first: its project list is changed while it is closed.');
  const path = join(HOME, 'projects.json');
  const list = JSON.parse(await readFile(path, 'utf8').catch(() => '[]')) as Project[];
  const now = new Date().toISOString();
  const next = [...list.filter(item => !folders.includes(item.cwd)), ...folders.map(cwd => ({ ...list.find(item => item.cwd === cwd), cwd, pinned: false, lastUsedAt: now, hidden: !shown }))];
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, path);
}

/** Whether the window shows a button whose accessibility line matches. */
export function button(state: WindowState, pattern: RegExp) {
  return (state.tree_markdown ?? '').split('\n').some(line => line.includes('AXButton') && pattern.test(line));
}

/** What the composer's seal offers: 发送 while idle, 停止 while a turn runs. */
export function seal(state: WindowState) {
  return /AXButton \((发送|停止)\) \[id=composer\.seal\b/.exec(state.tree_markdown ?? '')?.[1];
}

/** The composer's model, from its rail button `模型 <name>`. */
export function modelOf(state: WindowState) {
  return /AXButton \(模型 ([^)]+)\)/.exec(state.tree_markdown ?? '')?.[1] ?? null;
}

export async function openNightly() {
  const session = `wivyn-nightly-${randomUUID().slice(0, 8)}`;
  const { readWindow, waitForWindow, clickId, sendComposerMessage, quitAppCleanly } = driver(session);
  const launched = await cua<{ pid: number }>('launch_app', { name: APP, session });
  const pid = launched.pid;
  let windowId = 0;
  for (let i = 0; i < 80 && !windowId; i++) {
    windowId = (await cua<{ windows?: { window_id: number }[] }>('list_windows', { pid, session })).windows?.[0]?.window_id ?? 0;
    if (!windowId) await pause(250);
  }
  if (!windowId) throw new Error('Wivyn Nightly opened no window.');
  const { value: model } = await waitForWindow(pid, windowId, modelOf, 'the core to start', 60_000);

  const read = () => readWindow(pid, windowId);
  const wait = <T>(check: (state: WindowState) => T | null | false | undefined, what: string, timeoutMs = 10_000) =>
    waitForWindow(pid, windowId, check, what, timeoutMs);

  async function click(pattern: RegExp) {
    const { value: token } = await wait(state => {
      const line = (state.tree_markdown ?? '').split('\n').find(text => text.includes('AXButton') && pattern.test(text));
      const index = line && /- \[(\d+)\]/.exec(line)?.[1];
      return state.snapshot_id && index ? `${state.snapshot_id}:${index}` : null;
    }, `a button matching ${pattern}`);
    await cua('click', { target: { kind: 'window', pid, window_id: windowId }, element_token: token, session });
  }

  return {
    model,
    read,
    wait,
    click,
    key: (...keys: string[]) => cua('hotkey', { target: { kind: 'window', pid, window_id: windowId }, keys, session }),

    /** A new conversation working in `folder`, one of the folders passed to `showProjects`. */
    async newConversation(folder: string) {
      const name = basename(folder);
      await cua('hotkey', { target: { kind: 'window', pid, window_id: windowId }, keys: ['cmd', 'n'], session });
      // A blank conversation has no owner message to rewind to; it may carry the last project over.
      await wait(state => !(state.tree_markdown ?? '').includes('id=transcript.rewind.') && seal(state) === '发送', 'a new conversation');
      await click(/\((项目 [^)]*|选择项目)\)/);
      await click(new RegExp(`\\(${name}、`));
      await wait(state => button(state, new RegExp(`\\(项目 ${name}\\)`)), `the project ${name}`);
    },

    /** Sends `message` and waits for the turn to end; a turn still running at `timeoutMs` is stopped and answers undefined. */
    async turn(message: string, timeoutMs: number): Promise<Status | undefined> {
      await sendComposerMessage(pid, windowId, message);
      await wait(state => seal(state) === '停止', 'the turn to start', 30_000);
      const status = await settle(Date.now() + timeoutMs);
      if (status) return status;
      await clickId(pid, windowId, 'composer.seal');
      await settle(Date.now() + 60_000);
      return undefined;
    },

    async quit() {
      try { await quitAppCleanly(pid, windowId); } finally { await cua('end_session', { session }).catch(() => {}); }
    },
  };

  /** How the turn ended, once the seal says 发送 again; undefined if it still runs at `deadline`. */
  async function settle(deadline: number): Promise<Status | undefined> {
    while (Date.now() < deadline) {
      const state = await read().catch(() => undefined);
      if (state && seal(state) === '发送') {
        const tree = state.tree_markdown ?? '';
        if (tree.includes('你停下了这一轮')) return 'cancelled';
        if (tree.includes('这一轮没有做完')) return 'failed';
        return 'completed';
      }
      await pause(3_000);
    }
    return undefined;
  }
}
