/**
 * Native macOS GUI smoke suite powered by `cua-driver` (`pnpm smoke:gui`).
 * Launches the isolated `UITest` build (`app.wivyn.Wivyn.uitest`) in the background (`delivery_mode: "background"`,
 * zero focus steal) against a deterministic loopback OpenAI-compatible fixture server and temporary `home`/`data`/`cwd`
 * directories, verifying first-run model setup, channel-isolated Skill draft paths, streaming, stop/cancel, failure +
 * retry, conversation switching, turn changes + rewind, the background process capsule, closing and reopening the window
 * on one core, clean quit + relaunch recovery, a memory on the mind page (its evidence, the way back to its
 * conversation at the turn it was said in, and forgetting it), moving between the mind page's three facets, and one of
 * her explorations opening read-only.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { alive, cua, driver, findTokenById } from './cua.js';
import { ensureCuaDriverReady, resolveUITestAppPath } from './uitest-app.js';
import { openCore } from '../apps/core/src/testing/core.js';
import { defineModule, type ModuleContext } from '../apps/core/src/runtime/module.js';

const execFileAsync = promisify(execFile);

function parseCliArgs(argv: readonly string[]): { skipBuild: boolean; only: string | null } {
  let skipBuild = false;
  let only: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--skip-build') skipBuild = true;
    else if (arg === '--only' && argv[i + 1]) only = argv[++i]!;
  }
  return { skipBuild, only };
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
    // Only her own turn offers the memory tool; the core's background calls about this turn must not remember again.
    if (lastUserText.includes('TURN-M') && JSON.stringify(body).includes('"memory_remember"')) {
      if (body.messages?.at(-1)?.role === 'tool') {
        res.write(chunk({ role: 'assistant', content: '记下了。' }));
        res.write(chunk({}, 'stop'));
      } else {
        const args = JSON.stringify({ title: '主人喝咖啡不加糖', content: '主人喝咖啡从来不加糖。', whenToRecall: '说到咖啡或者点饮料的时候', quote: '我喝咖啡从来不加糖' });
        res.write(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_remember', type: 'function', function: { name: 'memory_remember', arguments: args } }] }));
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

/**
 * What a night of sleep leaves, made the way pulse makes it, while the app is quit: a smoke cannot wait for a night.
 * The exploration's one message is all its page needs; closing this core stops its turn. The waking line is phase 4's.
 */
async function seedNight(root: string, cwd: string): Promise<{ projectConversationId: string }> {
  let ctx!: ModuleContext;
  const core = await openCore(root, { extra: [defineModule(c => ({ name: 'smoke-exploration', start() { ctx = c; } }))] });
  try {
    const conversations = ctx.use('conversations'), conversationId = randomUUID();
    await conversations.exploration({ conversationId, cwd, title: '去弄明白西山林道哪几段上午最清静' });
    await conversations.appendExploration({ conversationId, requestId: randomUUID(), message: 'EXPLORE 西山林道哪几段上午最清静？' });
    await ctx.use('pulse').commit({
      origin: 'sleep', kind: 'sleep_presence', summary: 'Smoke waking line',
      ops: [{ module: 'pulse', op: 'presence', id: '[1]', before: null, after: { id: 1, text: 'WAKE 昨晚想到一件事', source: null, composed_at: Date.now(), shown_at: null } }],
    });
    await core.conversations.project({ action: 'add', cwd });
    const projectConversationId = randomUUID();
    await core.conversations.create({ conversationId: projectConversationId, cwd });
    await core.conversations.update({ action: 'rename', conversationId: projectConversationId, title: '工程线程双轨校验' });
    return { projectConversationId };
  } finally { await core.close(); }
}

const cli = parseCliArgs(process.argv.slice(2));
await ensureCuaDriverReady();
const session = `wivyn-smoke-${randomUUID().slice(0, 8)}`;
const { waitForWindow, clickId, typeId, sendComposerMessage, quitAppCleanly } = driver(session);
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
const appPath = await resolveUITestAppPath({ skipBuild: cli.skipBuild });
let currentPid = 0;

async function launchIsolatedApp(design = false): Promise<{ pid: number; windowId: number }> {
  const launched = await cua<{ pid: number; windows?: { window_id: number }[] }>('launch_app', {
    name: appPath,
    creates_new_application_instance: true,
    additional_arguments: [
      '-design', design ? 'YES' : 'NO',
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

try {
  if (cli.only === 'reopen') {
    let { pid, windowId } = await launchIsolatedApp(true);
    await waitForWindow(
      pid,
      windowId,
      s => findTokenById(s, 'sidebar.wivyn') && (s.tree_markdown ?? '').includes('改动集中') ? true : null,
      'design window scroll views hydrated',
      8_000,
    );
    await cua('hotkey', { target: { kind: 'window', pid, window_id: windowId }, keys: ['cmd', 'w'], session });
    const closedDeadline = Date.now() + 5_000;
    while (Date.now() < closedDeadline && (await cua<{ windows?: unknown[] }>('list_windows', { pid, session })).windows?.length) {
      await sleep(150);
    }
    await cua('launch_app', { name: appPath, session });
    windowId = await waitForNewWindow(pid);
    await waitForWindow(
      pid,
      windowId,
      s => findTokenById(s, 'sidebar.wivyn') && (s.tree_markdown ?? '').includes('改动集中') ? true : null,
      'reopened design window scroll views hydrated',
      8_000,
    );
    await quitAppCleanly(pid, windowId);
    currentPid = 0;
    console.log('cua-driver fast reopen smoke passed.');
  } else {
    if (cli.only) throw new Error(`Unknown --only target "${cli.only}". Supported: reopen`);
  let { pid, windowId } = await launchIsolatedApp();

  // 1. First-run single-gateway model configuration.
  await clickId(pid, windowId, 'start.configureModel', 12_000);
  const { value: configureBtnToken } = await waitForWindow(
    pid,
    windowId,
    s => findTokenById(s, 'models.emptyConfigureGateway') ?? findTokenById(s, 'models.configureGateway'),
    'Configure Gateway button',
  );
  await cua('click', { target: { kind: 'window', pid, window_id: windowId }, element_token: configureBtnToken, session });

  await waitForWindow(
    pid,
    windowId,
    s => findTokenById(s, 'gateway.name') && findTokenById(s, 'gateway.baseUrl') && findTokenById(s, 'gateway.apiKey'),
    'Gateway form fields',
  );
  await typeId(pid, windowId, 'gateway.name', 'Local');
  await typeId(pid, windowId, 'gateway.baseUrl', gateway.baseUrl);
  await typeId(pid, windowId, 'gateway.apiKey', 'smoke-local-key');

  await clickId(pid, windowId, 'gateway.sync', 5_000);
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('已选 1 / 1 个模型'), 'synced model list', 8_000);
  await clickId(pid, windowId, 'gateway.test', 5_000);
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('能通'), 'gateway connection test passed', 8_000);
  await clickId(pid, windowId, 'gateway.save', 5_000);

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

  // 6. Second conversation & Wivyn hero aggregation.
  await waitForWindow(pid, windowId, s => findTokenById(s, 'sidebar.wivyn'), 'Wivyn personal hero entry', 5_000);
  const rowsBeforeNew = (retriedState.tree_markdown ?? '').match(/\bid=sidebar\.conversation\./g)?.length ?? 0;
  await cua('hotkey', { target: { kind: 'window', pid, window_id: windowId }, keys: ['cmd', 'n'], session });
  const { state: newDraftState } = await waitForWindow(
    pid,
    windowId,
    s => (s.tree_markdown ?? '').includes('Wivyn 记得你们之前说过的事。') ? true : null,
    'unsent new conversation start page',
    5_000,
  );
  const rowsOnDraft = (newDraftState.tree_markdown ?? '').match(/\bid=sidebar\.conversation\./g)?.length ?? 0;
  assert.equal(rowsOnDraft, rowsBeforeNew, 'New conversation does not add a sidebar row before sending');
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
    s => findTokenById(s, 'rewind.confirm', true) && (s.tree_markdown ?? '').includes('还原') ? true : null,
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

  // 7. Closing the window leaves Wivyn and its one core running; coming back opens a window on the same session.
  const coreBefore = await corePid(pid);
  await cua('hotkey', { target: { kind: 'window', pid, window_id: windowId }, keys: ['cmd', 'w'], session });
  const closedDeadline = Date.now() + 5_000;
  while (Date.now() < closedDeadline && (await cua<{ windows?: unknown[] }>('list_windows', { pid, session })).windows?.length) await sleep(150);
  await sleep(500);
  assert.ok(alive(pid), 'Wivyn keeps running after its window closes');
  assert.equal(await corePid(pid), coreBefore, 'the core keeps running after the window closes');
  await cua('launch_app', { name: appPath, session });
  windowId = await waitForNewWindow(pid);
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('第二段会话的独立回复。'), 'reopened window on the same session', 10_000);
  assert.equal(await corePid(pid), coreBefore, 'reopening reuses the one core');

  // 8. Clean quit, lock release, and relaunch recovery.
  await quitAppCleanly(pid, windowId);
  currentPid = 0;
  assert.equal(existsSync(join(dataDir, 'engine.lock')), false, 'engine.lock released after quit');
  assert.equal(existsSync(join(homeDir, 'home.lock')), false, 'home.lock released after quit');
  const { projectConversationId } = await seedNight(tempRoot, cwdDir);

  ({ pid, windowId } = await launchIsolatedApp());
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('第二段会话的独立回复。'), 'Persisted conversation restored on relaunch', 12_000);
  // Her waking line waits for a blank page: reopening on a conversation must not spend it, and the next new one shows it.
  await sleep(1_000);
  await cua('hotkey', { target: { kind: 'window', pid, window_id: windowId }, keys: ['cmd', 'n'], session });
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('WAKE 昨晚想到一件事') ? true : null, 'waking line on the first new conversation', 8_000);

  // 9. (In that new conversation.) What she remembers shows on the mind page with the owner's words, leads back to that conversation, and can be
  // forgotten after the one confirmation.
  await sendComposerMessage(pid, windowId, 'TURN-M 我喝咖啡从来不加糖');
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('记下了。'), 'Turn M reply after memory_remember', 10_000);

  // 9a. Dual-track personal conversation: light bubble stream, live right Mind/Schedule sidebar (reflecting the new memory),
  // collapse/expand toggle, in-context Mind drill-in + return, and smooth switch to/from a project engineering thread.
  await waitForWindow(
    pid,
    windowId,
    s =>
      findTokenById(s, 'titleStrip.rightSidebar')
      && findTokenById(s, 'rightSidebar.mindState')
      && findTokenById(s, 'rightSidebar.fullMind')
      && findTokenById(s, 'rightSidebar.openSchedule')
      && findTokenById(s, 'transcript.owner')
      && findTokenById(s, 'transcript.wivyn')
      && (s.tree_markdown ?? '').includes('主人喝咖啡不加糖')
        ? true
        : null,
    'personal conversation dual-track bubble stream & live right Mind/Schedule sidebar',
    8_000,
  );
  // Collapse and re-expand the right sidebar.
  await clickId(pid, windowId, 'titleStrip.rightSidebar', 5_000);
  await waitForWindow(
    pid,
    windowId,
    s => !findTokenById(s, 'rightSidebar.fullMind') && !findTokenById(s, 'rightSidebar.openSchedule') ? true : null,
    'right sidebar collapsed',
    5_000,
  );
  await clickId(pid, windowId, 'titleStrip.rightSidebar', 5_000);
  await waitForWindow(
    pid,
    windowId,
    s => findTokenById(s, 'rightSidebar.mindState') && findTokenById(s, 'rightSidebar.fullMind') ? true : null,
    'right sidebar re-expanded',
    5_000,
  );
  // Drill into full Mind in-context and return to chat.
  await clickId(pid, windowId, 'rightSidebar.fullMind', 5_000);
  const { value: backToken } = await waitForWindow(
    pid,
    windowId,
    s => findTokenById(s, 'mind.facet.thread') ? findTokenById(s, 'wivyn.mindDrillIn.back', true) : null,
    'in-context Mind drill-in view',
    6_000,
  );
  await cua('click', {
    target: { kind: 'window', pid, window_id: windowId },
    element_token: backToken,
    session,
  }).catch(() => {});
  await waitForWindow(
    pid,
    windowId,
    s => findTokenById(s, 'rightSidebar.fullMind') && !findTokenById(s, 'wivyn.mindDrillIn.back') ? true : null,
    'returned from Mind drill-in to personal conversation',
    6_000,
  );
  // Switch to the seeded project thread: right Mind/Schedule sidebar hides, Feature Map trigger appears.
  await clickId(pid, windowId, 'sidebar.project.cwd', 5_000);
  await clickId(pid, windowId, `sidebar.conversation.${projectConversationId}`, 6_000);
  await waitForWindow(
    pid,
    windowId,
    s =>
      !findTokenById(s, 'rightSidebar.fullMind')
      && !findTokenById(s, 'titleStrip.rightSidebar')
      && findTokenById(s, 'titleStrip.featureMap')
        ? true
        : null,
    'project engineering track without right Mind sidebar',
    6_000,
  );
  // Switch back to Wivyn personal main conversation via the top hero entry.
  await clickId(pid, windowId, 'sidebar.wivyn', 5_000);
  await waitForWindow(
    pid,
    windowId,
    s => findTokenById(s, 'rightSidebar.fullMind') && findTokenById(s, 'titleStrip.rightSidebar') ? true : null,
    'returned to Wivyn personal track with right sidebar',
    6_000,
  );
  await clickId(pid, windowId, 'sidebar.ownerDock', 5_000);
  await clickId(pid, windowId, 'sidebar.mind', 5_000);
  await clickId(pid, windowId, 'mind.facet.memory', 5_000);
  await waitForWindow(
    pid,
    windowId,
    s => {
      const md = s.tree_markdown ?? '';
      return md.includes('主人喝咖啡不加糖') && md.includes('说到咖啡或者点饮料的时候') && md.includes('我喝咖啡从来不加糖') ? true : null;
    },
    'remembered node with its cue and evidence',
    10_000,
  );
  await clickId(pid, windowId, 'mind.memory.evidence', 5_000);
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('记下了。') && !findTokenById(s, 'mind.memory.evidence') ? true : null, 'back in the source conversation', 8_000);
  // The marker stands at the head of the turn it landed on, so the next owner message after it is the remembered one.
  await waitForWindow(pid, windowId, s => {
    const md = s.tree_markdown ?? '', marker = md.indexOf('从记忆回到的这一轮');
    return marker >= 0 && /id=transcript\.owner/.exec(md.slice(marker)) && md.slice(marker).split('id=transcript.owner')[0]!.includes('TURN-M') ? true : null;
  }, 'landed on the turn the evidence was said in', 8_000);
  await clickId(pid, windowId, 'sidebar.ownerDock', 5_000);
  await clickId(pid, windowId, 'sidebar.mind', 5_000);
  await clickId(pid, windowId, 'mind.memory.forget', 8_000);
  await clickId(pid, windowId, 'mind.memory.confirmForget', 5_000);
  await waitForWindow(pid, windowId, s => (s.tree_markdown ?? '').includes('她还没记住什么') ? true : null, 'memory empty after forgetting', 8_000);

  // 10. The mind page moves between its three facets. Each is known by its own frame (a section title or its empty
  // note), whatever her mind holds.
  for (const [facet, marks] of [['thread', ['这些天', '这里还是空的']], ['prune', ['全部', '还没有变化']], ['memory', ['她还没记住什么']]] as const) {
    await clickId(pid, windowId, `mind.facet.${facet}`, 5_000);
    await waitForWindow(pid, windowId, s => marks.some(mark => (s.tree_markdown ?? '').includes(mark)) ? true : null, `mind facet ${facet}`, 5_000);
  }

  // 11. Her exploration opens from 脉络 as a conversation she alone writes in: no composer, a line saying whose it is.
  await clickId(pid, windowId, 'mind.facet.thread', 5_000);
  await clickId(pid, windowId, 'mind.exploration', 8_000);
  await waitForWindow(pid, windowId, s => {
    const md = s.tree_markdown ?? '';
    return md.includes('EXPLORE 西山林道哪几段上午最清静？') && md.includes('这是她自己出门去弄明白的事') && !findTokenById(s, 'composer.input') ? true : null;
  }, 'exploration open read-only', 8_000);

  await quitAppCleanly(pid, windowId);
  currentPid = 0;
  console.log('cua-driver native GUI smoke passed: model setup, channel-isolated skill draft, streaming, stop, failure+retry, multi-conversation, turn changes + rewind, background process capsule, window close + reopen on one core, relaunch recovery, remembering + forgetting on the mind page with evidence landing on its turn, its three facets, and a read-only exploration verified in background.');
  }
} finally {
  if (currentPid && alive(currentPid)) {
    try { process.kill(currentPid, 'SIGTERM'); } catch {}
  }
  await cua('end_session', { session }).catch(() => {});
  await gateway.close();
  await rm(tempRoot, { recursive: true, force: true });
}
