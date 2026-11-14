/**
 * Native macOS GUI smoke suite powered by `cua-driver` (`pnpm smoke:gui`).
 * Launches the isolated `UITest` build (`app.wivyn.Wivyn.uitest`) in the background (`delivery_mode: "background"`,
 * zero focus steal) against a deterministic loopback OpenAI-compatible fixture server and temporary `home`/`data`/`cwd`
 * directories, verifying first-run model setup, channel-isolated Skill draft paths, streaming, stop/cancel, failure +
 * retry, conversation switching, turn changes + rewind, the background process capsule, closing and reopening the window
 * on one core, `USER.md` editing, and clean quit + relaunch recovery.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

type WindowState = {
  snapshot_id?: string;
  tree_markdown?: string;
  degraded?: boolean;
  degraded_reason?: string;
  on_current_space?: boolean;
};

function resolveCuaBinary(): string {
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

async function cua<T = Record<string, unknown>>(command: string, payload?: Record<string, unknown>): Promise<T> {
  const args = payload ? [command, JSON.stringify(payload)] : [command];
  const { stdout } = await execFileAsync(cuaBin, args, { maxBuffer: 16 * 1024 * 1024 });
  const parsed = JSON.parse(stdout) as Record<string, unknown>;
  return ((parsed.structuredContent as T | undefined) ?? (parsed as T));
}

function findTokenById(state: WindowState, id: string, requireEnabled = false): string | null {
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

function findTokenByText(state: WindowState, rolePrefix: string, text: string): string | null {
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

async function resolveUITestAppPath(): Promise<string> {
  if (process.env.WIVYN_GUI_SMOKE_APP && existsSync(process.env.WIVYN_GUI_SMOKE_APP)) {
    return process.env.WIVYN_GUI_SMOKE_APP;
  }
  await execFileAsync('xcodebuild', [
    '-project', 'apps/macos/Wivyn.xcodeproj',
    '-scheme', 'Wivyn',
    '-configuration', 'UITest',
    'build',
    '-quiet',
  ], { maxBuffer: 16 * 1024 * 1024 });
  const { stdout } = await execFileAsync('xcodebuild', [
    '-project', 'apps/macos/Wivyn.xcodeproj',
    '-scheme', 'Wivyn',
    '-configuration', 'UITest',
    '-showBuildSettings',
  ], { maxBuffer: 16 * 1024 * 1024 });
  let dir = '';
  let name = '';
  for (const line of stdout.split('\n')) {
    const mDir = /^\s*TARGET_BUILD_DIR = (.+)$/.exec(line);
    if (mDir) dir = mDir[1]!.trim();
    const mName = /^\s*FULL_PRODUCT_NAME = (.+)$/.exec(line);
    if (mName) name = mName[1]!.trim();
  }
  assert.ok(dir && name, 'Failed to locate built UITest Wivyn.app');
  return join(dir, name);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function startFixtureGateway(rewindTarget: string) {
  let turn3FailedOnce = false;
  const heldResponses = new Set<ServerResponse>();

  const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
    `data: ${JSON.stringify({ id: 'smoke', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = req.url ?? '/';
    if (req.method === 'GET' && url.endsWith('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'offline', object: 'model' }] }));
      return;
    }
    let raw = '';
    for await (const part of req) raw += part;
    const body = raw ? JSON.parse(raw) as { max_tokens?: number; messages?: { role: string; content: unknown }[] } : {};
    if ((body.max_tokens ?? 1024) <= 32) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'probe',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      }));
      return;
    }
    const lastUserText = JSON.stringify([...(body.messages ?? [])].reverse().find(m => m.role === 'user') ?? '');
    if (lastUserText.includes('TURN-3') && !turn3FailedOnce) {
      turn3FailedOnce = true;
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    if (lastUserText.includes('TURN-5')) {
      if (body.messages?.at(-1)?.role === 'tool') {
        res.write(chunk({ role: 'assistant', content: '已写好 note.txt。' }));
        res.write(chunk({}, 'stop'));
      } else {
        const args = JSON.stringify({ path: rewindTarget, content: 'smoke-v1\n' });
        res.write(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_rewind', type: 'function', function: { name: 'write', arguments: args } }] }));
        res.write(chunk({}, 'tool_calls'));
      }
      res.end('data: [DONE]\n\n');
      return;
    }
    if (lastUserText.includes('TURN-6')) {
      if (body.messages?.at(-1)?.role === 'tool') {
        res.write(chunk({ role: 'assistant', content: '进程已启动。' }));
        res.write(chunk({}, 'stop'));
      } else {
        const args = JSON.stringify({ command: 'i=0; while true; do i=$((i+1)); echo "tick $i"; sleep 0.2; done' });
        res.write(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_process', type: 'function', function: { name: 'process_start', arguments: args } }] }));
        res.write(chunk({}, 'tool_calls'));
      }
      res.end('data: [DONE]\n\n');
      return;
    }
    if (lastUserText.includes('TURN-2')) {
      res.write(chunk({ role: 'assistant', content: '正在写到一半…' }));
      heldResponses.add(res);
      req.on('close', () => heldResponses.delete(res));
      return;
    }
    const reply = lastUserText.includes('TURN-4')
      ? '第二段会话的独立回复。'
      : lastUserText.includes('TURN-3')
        ? '重试后恢复成功。'
        : '第一段流式回复已完成。';
    res.write(chunk({ role: 'assistant', content: reply.slice(0, 4) }));
    await sleep(60);
    res.write(chunk({ content: reply.slice(4) }));
    res.write(chunk({}, 'stop'));
    res.end('data: [DONE]\n\n');
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    async close() {
      for (const r of heldResponses) r.destroy();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

const session = `wivyn-smoke-${randomUUID().slice(0, 8)}`;
const tempRoot = await mkdtemp(join(tmpdir(), 'wivyn-cua-smoke-'));
const homeDir = join(tempRoot, 'home');
const dataDir = join(tempRoot, 'data');
const cwdDir = join(tempRoot, 'cwd');
await mkdir(homeDir, { recursive: true });
await mkdir(dataDir, { recursive: true });
await mkdir(cwdDir, { recursive: true });

// Real path, so the absolute tool path never crosses the `/var` → `/private/var` symlink.
const rewindTarget = join(await realpath(cwdDir), 'note.txt');
await writeFile(rewindTarget, 'smoke-v0\n');
const gateway = await startFixtureGateway(rewindTarget);
const appPath = await resolveUITestAppPath();
let currentPid = 0;

async function launchIsolatedApp(): Promise<{ pid: number; windowId: number }> {
  const launched = await cua<{ pid: number; windows?: { window_id: number }[] }>('launch_app', {
    name: appPath,
    creates_new_application_instance: true,
    additional_arguments: [
      '-design', 'NO',
      '-ApplePersistenceIgnoreState', 'YES',
      '-wivynHome', homeDir,
      '-wivynDataDirectory', dataDir,
      '-wivynCwd', cwdDir,
      '-wivynNode', process.execPath,
    ],
    session,
  });
  currentPid = launched.pid;
  for (let i = 0; i < 40; i++) {
    const winRes = await cua<{ windows?: { window_id: number }[] }>('list_windows', { pid: currentPid, session });
    const win = winRes.windows?.[0];
    if (win?.window_id) return { pid: currentPid, windowId: win.window_id };
    await sleep(150);
  }
  throw new Error(`Timed out waiting for window of pid ${currentPid}`);
}

/** The core child of the app, which must stay the one core across window close and reopen. */
async function corePid(appPid: number): Promise<number> {
  const { stdout } = await execFileAsync('pgrep', ['-P', String(appPid)]).catch(() => ({ stdout: '' }));
  const pids = stdout.split('\n').map(Number).filter(Boolean);
  assert.equal(pids.length, 1, `exactly one core child of Wivyn, found ${pids.length}`);
  return pids[0]!;
}

async function waitForNewWindow(appPid: number): Promise<number> {
  for (let i = 0; i < 40; i++) {
    const win = (await cua<{ windows?: { window_id: number }[] }>('list_windows', { pid: appPid, session })).windows?.[0];
    if (win?.window_id) return win.window_id;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for a reopened window of pid ${appPid}`);
}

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

try {
  let { pid, windowId } = await launchIsolatedApp();

  // 1. First-run model configuration.
  await clickId(pid, windowId, 'start.configureModel', 12_000);
  const { value: addBtnToken } = await waitForWindow(
    pid,
    windowId,
    s => findTokenById(s, 'models.emptyAddProvider') ?? findTokenById(s, 'models.addProvider'),
    'Add Provider button',
  );
  await cua('click', { target: { kind: 'window', pid, window_id: windowId }, element_token: addBtnToken, session });

  await waitForWindow(
    pid,
    windowId,
    s => findTokenById(s, 'provider.name') && findTokenById(s, 'provider.baseUrl') && findTokenById(s, 'provider.apiKey'),
    'Provider form fields',
  );
  await typeId(pid, windowId, 'provider.name', 'Local');
  await typeId(pid, windowId, 'provider.baseUrl', gateway.baseUrl);
  await typeId(pid, windowId, 'provider.apiKey', 'smoke-local-key');

  await clickId(pid, windowId, 'provider.discover', 5_000);

  await clickId(pid, windowId, 'provider.found.offline', 8_000);
  await clickId(pid, windowId, 'provider.test', 5_000);
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('通了，offline 有回音'), 'provider connection test passed', 8_000);
  await clickId(pid, windowId, 'provider.save', 5_000);

  const configPath = join(homeDir, 'config.json');
  const configDeadline = Date.now() + 8_000;
  while (Date.now() < configDeadline && !existsSync(configPath)) await sleep(150);
  assert.equal((await stat(configPath)).mode & 0o777, 0o600, 'config.json persisted privately in isolated WIVYN_HOME');

  // 2. Verify channel-isolated Skill draft path (WIVYN-106: never hardcoded to ~/.wivyn/skills).
  await clickId(pid, windowId, 'settings.section.skills', 5_000);
  await clickId(pid, windowId, 'skills.askForSkill', 5_000);
  const { state: draftState } = await waitForWindow(
    pid,
    windowId,
    s => (s.tree_markdown ?? '').includes('/skills') ? true : null,
    'Skill creation draft in composer',
    6_000,
  );
  assert.ok(!(draftState.tree_markdown ?? '').includes('~/.wivyn/skills'), 'Isolated channel never hardcodes ~/.wivyn/skills');
  assert.ok((draftState.tree_markdown ?? '').includes(`${homeDir}/skills`), 'Skill draft points to active isolated home/skills');

  // 3. Streaming reply (Turn 1).
  await sendComposerMessage(pid, windowId, 'TURN-1');
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('第一段流式回复已完成。'), 'Turn 1 streamed reply', 10_000);

  // 4. Stop in-flight turn (Turn 2).
  await sendComposerMessage(pid, windowId, 'TURN-2');
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('正在写到一半…'), 'Turn 2 partial stream', 8_000);
  const { value: stopToken } = await waitForWindow(pid, windowId, s => findTokenById(s, 'composer.seal', true), 'stop seal', 5_000);
  await cua('click', {
    target: { kind: 'window', pid, window_id: windowId },
    element_token: stopToken,
    session,
  }).catch(() => {});
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('你停下了这一轮'), 'stopped turn note', 8_000);

  // 5. Provider failure & active retry (Turn 3 -> retry).
  await sendComposerMessage(pid, windowId, 'TURN-3');
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('模型那边出错了，这一轮没有做完。'), 'failure note', 10_000);
  await clickId(pid, windowId, 'transcript.retryFailedTurn', 5_000);
  const { state: retriedState } = await waitForWindow(
    pid,
    windowId,
    s => (s.tree_markdown ?? '').includes('重试后恢复成功。') ? true : null,
    'Retry reply',
    10_000,
  );
  assert.ok((retriedState.tree_markdown ?? '').includes('模型那边出错了，这一轮没有做完。'), 'Failed turn note stays preserved alongside retry');

  // 6. Second conversation & sidebar switching.
  await clickId(pid, windowId, 'sidebar.newConversation', 5_000);
  await sendComposerMessage(pid, windowId, 'TURN-4');
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('第二段会话的独立回复。'), 'Turn 4 reply in second conversation', 10_000);

  // 6b. A turn that writes a file shows its change summary, and rewinding before it restores the file in a fork.
  await sendComposerMessage(pid, windowId, 'TURN-5');
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('已写好 note.txt。'), 'Turn 5 reply after write', 10_000);
  assert.equal(await readFile(rewindTarget, 'utf8'), 'smoke-v1\n', 'Turn 5 wrote the file');
  const { value: turn5Id } = await waitForWindow(
    pid,
    windowId,
    s => /\bid=transcript\.turnChanges\.([0-9a-f-]{36})\b/.exec(s.tree_markdown ?? '')?.[1],
    'turn changes summary',
    8_000,
  );
  // The visible entry on the change summary, not the owner message's icon (WIVYN-118).
  await clickId(pid, windowId, `transcript.turnChanges.rewind.${turn5Id}`, 5_000);
  const { state: rewindSheet } = await waitForWindow(
    pid,
    windowId,
    s => findTokenById(s, 'rewind.confirm', true) && (s.tree_markdown ?? '').includes('恢复原内容') ? true : null,
    'rewind preview',
    8_000,
  );
  assert.ok((rewindSheet.tree_markdown ?? '').includes('note.txt'), 'Rewind preview lists the written file');
  await clickId(pid, windowId, 'rewind.confirm', 5_000);
  await waitForWindow(
    pid,
    windowId,
    s => {
      const md = s.tree_markdown ?? '';
      return md.includes('第二段会话的独立回复。') && !md.includes('已写好 note.txt。') && !findTokenById(s, 'rewind.confirm') ? true : null;
    },
    'forked conversation before Turn 5',
    10_000,
  );
  assert.equal(await readFile(rewindTarget, 'utf8'), 'smoke-v0\n', 'Rewind restored the file');

  // 6c. A background process shows as a capsule beside the composer; its panel shows the output and kills it.
  await sendComposerMessage(pid, windowId, 'TURN-6');
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('进程已启动。'), 'Turn 6 reply after process_start', 10_000);
  await clickId(pid, windowId, 'composer.processes', 8_000);
  const { value: processId } = await waitForWindow(
    pid,
    windowId,
    s => (s.tree_markdown ?? '').includes('tick') ? /\bid=processes\.kill\.(p-[0-9a-f]{8})/.exec(s.tree_markdown ?? '')?.[1] : null,
    'process panel with live output',
    8_000,
  );
  await clickId(pid, windowId, `processes.kill.${processId}`, 5_000);
  await waitForWindow(pid, windowId, s => !findTokenById(s, 'composer.processes') ? true : null, 'capsule gone after kill', 8_000);

  // 7. Memory USER.md edit & persistence.
  await clickId(pid, windowId, 'sidebar.memory', 5_000);
  const { state: memNow } = await waitForWindow(
    pid,
    windowId,
    s => findTokenById(s, 'memory.editor') ?? findTokenById(s, 'memory.edit', true),
    'memory page loaded',
    6_000,
  );
  const editToken = findTokenById(memNow, 'memory.edit', true);
  if (editToken) {
    await cua('click', { target: { kind: 'window', pid, window_id: windowId }, element_token: editToken, session }).catch(() => {});
  }
  await typeId(pid, windowId, 'memory.editor', 'PREF-CONCISE');
  const { value: saveMemToken } = await waitForWindow(pid, windowId, s => findTokenById(s, 'memory.save', true), 'memory.save', 5_000);
  await cua('click', { target: { kind: 'window', pid, window_id: windowId }, element_token: saveMemToken, session }).catch(() => {});

  const userMdPath = join(homeDir, 'USER.md');
  const memDeadline = Date.now() + 8_000;
  while (Date.now() < memDeadline && !existsSync(userMdPath)) await sleep(150);
  assert.ok((await readFile(userMdPath, 'utf8')).includes('PREF-CONCISE'), 'USER.md persisted in isolated home');

  // 7b. Closing the window leaves Wivyn and its one core running; coming back opens a window on the same session.
  const coreBefore = await corePid(pid);
  await cua('hotkey', { target: { kind: 'window', pid, window_id: windowId }, keys: ['cmd', 'w'], session });
  const closedDeadline = Date.now() + 5_000;
  while (Date.now() < closedDeadline && (await cua<{ windows?: unknown[] }>('list_windows', { pid, session })).windows?.length) await sleep(150);
  await sleep(500);
  assert.ok(alive(pid), 'Wivyn keeps running after its window closes');
  assert.equal(await corePid(pid), coreBefore, 'the core keeps running after the window closes');
  await cua('launch_app', { name: appPath, session });
  windowId = await waitForNewWindow(pid);
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('PREF-CONCISE') || (s.tree_markdown ?? '').includes('第二段会话的独立回复。'), 'reopened window on the same session', 10_000);
  assert.equal(await corePid(pid), coreBefore, 'reopening reuses the one core');

  // 8. Clean quit, lock release, and relaunch recovery.
  await quitAppCleanly(pid, windowId);
  currentPid = 0;
  assert.equal(existsSync(join(dataDir, 'engine.lock')), false, 'engine.lock released after quit');
  assert.equal(existsSync(join(homeDir, 'home.lock')), false, 'home.lock released after quit');

  ({ pid, windowId } = await launchIsolatedApp());
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('第二段会话的独立回复。'), 'Persisted conversation restored on relaunch', 12_000);
  await clickId(pid, windowId, 'sidebar.memory', 5_000);
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('PREF-CONCISE'), 'Persisted USER.md restored on relaunch', 8_000);

  await quitAppCleanly(pid, windowId);
  currentPid = 0;
  console.log('cua-driver native GUI smoke passed: model setup, channel-isolated skill draft, streaming, stop, failure+retry, multi-conversation, turn changes + rewind, background process capsule, window close + reopen on one core, memory edit, and relaunch recovery verified in background.');
} finally {
  if (currentPid && alive(currentPid)) {
    try { process.kill(currentPid, 'SIGTERM'); } catch {}
  }
  await cua('end_session', { session }).catch(() => {});
  await gateway.close();
  await rm(tempRoot, { recursive: true, force: true });
}
