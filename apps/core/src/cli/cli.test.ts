import assert from 'node:assert/strict';
import { execFile as execFileCb } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { Readable } from 'node:stream';
import { channelsModule } from '../modules/channels/index.js';
import type { FeishuFactory } from '../modules/channels/feishu-client.js';
import { resolveControlSocketPath } from '../runtime/control-socket.js';
import { startCore } from '../runtime/serve.js';
import { parseCliArgs, renderHelp, runCli } from './commands.js';
import { generateCliWrapper, installCliWrapper } from './install.js';
import { generateLaunchAgentPlist } from './launchd.js';
import { resolveCliPaths } from './paths.js';
import {
  isRecordAlive,
  parsePidRecord,
  readPidRecord,
  stopManagedProcess,
  writePidRecord,
} from './pid.js';
import { createTerminalUi, detectColorLevel, stripAnsi, WIVYN_PALETTE } from './ui.js';

const execFile = promisify(execFileCb);

function captureIo(options: { isTTY?: boolean; colorLevel?: 'none' | 'basic' | '256' | 'truecolor' } = {}) {
  let stdout = '';
  let stderr = '';
  return {
    io: {
      stdout: (text: string) => { stdout += text; },
      stderr: (text: string) => { stderr += text; },
      isTTY: options.isTTY ?? false,
      colorLevel: options.colorLevel,
    },
    get out() { return stdout; },
    get err() { return stderr; },
  };
}

test('parseCliArgs parses all subcommands, flags, and rejects invalid arguments', () => {
  assert.deepEqual(parseCliArgs([]), { ok: true, command: { kind: 'help' } });
  assert.deepEqual(parseCliArgs(['--help']), { ok: true, command: { kind: 'help' } });
  assert.deepEqual(parseCliArgs(['-v']), { ok: true, command: { kind: 'version' } });
  assert.deepEqual(parseCliArgs(['start']), { ok: true, command: { kind: 'start', foreground: false } });
  assert.deepEqual(parseCliArgs(['start', '--foreground']), { ok: true, command: { kind: 'start', foreground: true } });
  assert.deepEqual(parseCliArgs(['start', '-f']), { ok: true, command: { kind: 'start', foreground: true } });
  assert.deepEqual(parseCliArgs(['stop', '--timeout', '2500']), { ok: true, command: { kind: 'stop', timeoutMs: 2500 } });
  assert.deepEqual(parseCliArgs(['restart', '--timeout=1500']), { ok: true, command: { kind: 'restart', timeoutMs: 1500 } });
  assert.deepEqual(parseCliArgs(['status', '--json']), { ok: true, command: { kind: 'status', json: true } });
  assert.deepEqual(parseCliArgs(['logs']), { ok: true, command: { kind: 'logs', follow: false, lines: 50 } });
  assert.deepEqual(parseCliArgs(['logs', '-f', '-n', '20']), { ok: true, command: { kind: 'logs', follow: true, lines: 20 } });
  assert.deepEqual(parseCliArgs(['logs', '-n15']), { ok: true, command: { kind: 'logs', follow: false, lines: 15 } });
  assert.deepEqual(parseCliArgs(['logs', '--lines=100']), { ok: true, command: { kind: 'logs', follow: false, lines: 100 } });
  assert.deepEqual(parseCliArgs(['service', 'install']), { ok: true, command: { kind: 'service', action: 'install', json: false } });
  assert.deepEqual(parseCliArgs(['service', 'uninstall']), { ok: true, command: { kind: 'service', action: 'uninstall', json: false } });
  assert.deepEqual(parseCliArgs(['service', 'status', '--json']), { ok: true, command: { kind: 'service', action: 'status', json: true } });
  assert.deepEqual(parseCliArgs(['feishu', 'pair']), { ok: true, command: { kind: 'feishu', action: 'pair', json: false } });
  assert.deepEqual(parseCliArgs(['feishu', 'pair', '--json']), { ok: true, command: { kind: 'feishu', action: 'pair', json: true } });
  assert.deepEqual(parseCliArgs(['feishu', 'status', '--json']), { ok: true, command: { kind: 'feishu', action: 'status', json: true } });
  assert.deepEqual(parseCliArgs(['feishu', 'allow-group', 'oc_grp_123']), {
    ok: true,
    command: { kind: 'feishu', action: 'allow-group', chatId: 'oc_grp_123', json: false },
  });
  assert.deepEqual(parseCliArgs(['feishu', 'remove-group', '--json', 'oc_grp_123']), {
    ok: true,
    command: { kind: 'feishu', action: 'remove-group', chatId: 'oc_grp_123', json: true },
  });

  assert.equal(parseCliArgs(['bogus']).ok, false);
  assert.equal(parseCliArgs(['start', '--unknown']).ok, false);
  assert.equal(parseCliArgs(['logs', '-n', '0']).ok, false);
  assert.equal(parseCliArgs(['logs', '-n', 'abc']).ok, false);
  assert.equal(parseCliArgs(['service', 'reload']).ok, false);
  assert.equal(parseCliArgs(['stop', '--timeout']).ok, false);
  assert.equal(parseCliArgs(['feishu', 'bogus']).ok, false);
  assert.equal(parseCliArgs(['feishu', 'allow-group']).ok, false);
  assert.equal(parseCliArgs(['feishu', 'allow-group', 'bad id!']).ok, false);
  assert.equal(parseCliArgs(['feishu', 'remove-group', 'oc_1', 'oc_2']).ok, false);
  assert.equal(parseCliArgs(['feishu', 'pair', '--bogus']).ok, false);
});

test('terminal UI uses Wivyn wisteria purple truecolor with 256/basic fallback and respects NO_COLOR & non-TTY', () => {
  // Color level detection
  assert.equal(detectColorLevel({ isTTY: true, env: { NO_COLOR: '1', COLORTERM: 'truecolor' } }), 'none');
  assert.equal(detectColorLevel({ isTTY: false, env: { COLORTERM: 'truecolor' } }), 'none');
  assert.equal(detectColorLevel({ isTTY: true, env: { TERM: 'dumb', COLORTERM: 'truecolor' } }), 'none');
  assert.equal(detectColorLevel({ isTTY: true, env: { COLORTERM: 'truecolor' } }), 'truecolor');
  assert.equal(detectColorLevel({ isTTY: true, env: { TERM_PROGRAM: 'Ghostty' } }), 'truecolor');
  assert.equal(detectColorLevel({ isTTY: true, env: { TERM_PROGRAM: 'Apple_Terminal' } }), '256');
  assert.equal(detectColorLevel({ isTTY: true, env: { TERM: 'xterm-256color' } }), '256');
  assert.equal(detectColorLevel({ isTTY: true, env: { TERM: 'xterm' } }), 'basic');
  assert.equal(detectColorLevel({ isTTY: false, env: { FORCE_COLOR: '3' } }), 'truecolor');
  assert.equal(detectColorLevel({ isTTY: true, env: { FORCE_COLOR: '0', COLORTERM: 'truecolor' } }), 'none');

  const [r, g, b] = WIVYN_PALETTE.wisteria.rgb;
  assert.deepEqual([r, g, b], [150, 135, 196]);

  const trueUi = createTerminalUi('truecolor');
  assert.ok(trueUi.wisteria('wivyn').includes(`\x1b[38;2;${r};${g};${b}m`));

  const ansi256Ui = createTerminalUi('256');
  assert.ok(ansi256Ui.wisteria('wivyn').includes(`\x1b[38;5;${WIVYN_PALETTE.wisteria.ansi256}m`));

  const basicUi = createTerminalUi('basic');
  assert.ok(basicUi.wisteria('wivyn').includes(`\x1b[${WIVYN_PALETTE.wisteria.ansi16}m`));

  const plainHelp = renderHelp('none');
  const coloredHelp = renderHelp('truecolor');
  assert.equal(plainHelp.includes('\x1b['), false, 'NO_COLOR / non-TTY help must contain zero ANSI escapes');
  assert.ok(coloredHelp.includes(`\x1b[38;2;${r};${g};${b}m`));
  assert.equal(stripAnsi(coloredHelp), plainHelp, 'stripping ANSI must match plain layout verbatim');
});

test('PID verification, idempotent start, stale cleanup, graceful SIGTERM and forced SIGKILL stop', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-cli-pid-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const userHome = join(root, 'user');
  const env: NodeJS.ProcessEnv = {
    HOME: userHome,
    WIVYN_CHANNEL: 'stable',
    WIVYN_HOME: join(userHome, '.wivyn'),
    WIVYN_DATA_DIRECTORY: join(root, 'data'),
  };
  const paths = resolveCliPaths(env);

  // Legacy bare integer and JSON PID parsing
  assert.deepEqual(parsePidRecord('12345\n'), { pid: 12345 });
  assert.deepEqual(parsePidRecord('{"pid":999,"startedAt":1000}\n'), { pid: 999, startedAt: 1000 });
  assert.equal(parsePidRecord('not-a-pid'), null);

  // PID reuse detection via startedAt vs ps elapsed time
  let nowMs = 100_000;
  const fakeAlive = {
    kill: () => {},
    readElapsed: async () => '00:10', // started at ~90_000
    sleep: async (ms: number) => { nowMs += ms; },
    now: () => nowMs,
  };
  assert.equal(await isRecordAlive({ pid: 4242, startedAt: 90_000 }, fakeAlive), true);
  assert.equal(await isRecordAlive({ pid: 4242, startedAt: 10_000 }, fakeAlive), false);

  // 1. Idempotent start when already running
  await writePidRecord(paths.pidFile, { pid: 4242, startedAt: 90_000, channel: 'stable' });
  let spawnCount = 0;
  const cap1 = captureIo({ isTTY: false });
  const code1 = await runCli(['start'], {
    env,
    io: cap1.io,
    processControl: fakeAlive,
    spawnDaemon: async () => {
      spawnCount++;
      return { pid: 7777 };
    },
  });
  assert.equal(code1, 0);
  assert.equal(spawnCount, 0);
  assert.match(cap1.out, /Already running/);
  assert.equal(cap1.out.includes('\x1b['), false);

  // 2. Stale PID file is cleaned on start and new daemon is spawned
  let runningPid: number | null = null;
  let runningStartedAt = 0;
  const signalsSent: Array<{ pid: number; sig: NodeJS.Signals | 0 }> = [];
  let refuseSigterm = false;

  const simControl = {
    kill: (pid: number, sig: NodeJS.Signals | 0) => {
      signalsSent.push({ pid, sig });
      if (pid !== runningPid) {
        throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
      }
      if (sig === 'SIGTERM' && !refuseSigterm) {
        runningPid = null;
      } else if (sig === 'SIGKILL') {
        runningPid = null;
      }
    },
    readElapsed: async (pid: number) =>
      pid === runningPid ? `00:${String(Math.floor((nowMs - runningStartedAt) / 1000)).padStart(2, '0')}` : null,
    sleep: async (ms: number) => { nowMs += ms; },
    now: () => nowMs,
  };

  const cap2 = captureIo({ isTTY: true, colorLevel: 'truecolor' });
  const code2 = await runCli(['start'], {
    env,
    io: cap2.io,
    processControl: simControl,
    spawnDaemon: async ({ paths: p }) => {
      spawnCount++;
      runningPid = 8888;
      runningStartedAt = nowMs;
      await writePidRecord(p.pidFile, { pid: 8888, startedAt: runningStartedAt, channel: p.channel });
      return { pid: 8888 };
    },
  });
  assert.equal(code2, 0);
  assert.equal(spawnCount, 1);
  assert.match(stripAnsi(cap2.out), /Started Wivyn Core.*pid 8888/);

  // 3. Graceful stop via SIGTERM
  const cap3 = captureIo();
  const code3 = await runCli(['stop'], { env, io: cap3.io, processControl: simControl });
  assert.equal(code3, 0);
  assert.match(cap3.out, /graceful SIGTERM/);
  assert.equal(await readPidRecord(paths.pidFile), null);

  // 4. Forced SIGKILL escalation when SIGTERM is ignored
  runningPid = 9999;
  runningStartedAt = nowMs;
  refuseSigterm = true;
  await writePidRecord(paths.pidFile, { pid: 9999, startedAt: runningStartedAt, channel: 'stable' });
  const stopRes = await stopManagedProcess(paths.pidFile, { timeoutMs: 150, control: simControl });
  assert.equal(stopRes.status, 'stopped');
  assert.equal(stopRes.pid, 9999);
  assert.equal(stopRes.forced, true);
  assert.equal(stopRes.timeoutMs, 150);
  assert.ok(stopRes.elapsedMs >= 150);
  assert.ok(signalsSent.some(s => s.pid === 9999 && s.sig === 'SIGTERM'));
  assert.ok(signalsSent.some(s => s.pid === 9999 && s.sig === 'SIGKILL'));
  assert.equal(await readPidRecord(paths.pidFile), null);

  // 4b. CLI `stop` surfaces forced SIGKILL timeout, elapsed duration, and logs hint
  runningPid = 9998;
  runningStartedAt = nowMs;
  await writePidRecord(paths.pidFile, { pid: 9998, startedAt: runningStartedAt, channel: 'stable' });
  const capForced = captureIo();
  const codeForced = await runCli(['stop', '--timeout', '150'], { env, io: capForced.io, processControl: simControl });
  assert.equal(codeForced, 0);
  assert.match(capForced.out, /forced SIGKILL after 150ms SIGTERM timeout/);
  assert.match(capForced.out, /wivyn logs/);

  // 4c. CLI `stop` reports EPERM failure cleanly with process hint
  runningPid = 9997;
  runningStartedAt = nowMs;
  await writePidRecord(paths.pidFile, { pid: 9997, startedAt: runningStartedAt, channel: 'stable' });
  const epermControl = {
    ...simControl,
    kill: (pid: number, sig: NodeJS.Signals | 0) => {
      if (sig === 0) return;
      throw Object.assign(new Error('Operation not permitted'), { code: 'EPERM' });
    },
  };
  const capEperm = captureIo();
  const codeEperm = await runCli(['stop'], { env, io: capEperm.io, processControl: epermControl });
  assert.equal(codeEperm, 1);
  assert.match(capEperm.err, /Failed to stop Wivyn Core \(pid 9997\)/);
  assert.match(capEperm.err, /EPERM/);
  assert.match(capEperm.err, /ps -p 9997/);
  await rm(paths.pidFile, { force: true });

  // 5. External home.lock blocks start & stop cleanly with lock path, PID, and next step
  const homeLockDir = join(paths.home, 'home.lock');
  await mkdir(homeLockDir, { recursive: true });
  runningPid = 5555;
  runningStartedAt = nowMs;
  await writeFile(join(homeLockDir, 'owner'), JSON.stringify({ pid: 5555, startedAt: runningStartedAt }));
  const capLock = captureIo();
  const codeLock = await runCli(['start'], { env, io: capLock.io, processControl: simControl });
  assert.equal(codeLock, 1);
  assert.match(capLock.err, /lock conflict/);
  assert.match(capLock.err, /home\.lock is held by pid 5555/);
  assert.match(capLock.err, /wivyn status/);
  assert.match(capLock.err, /wivyn restart/);

  const capStopLock = captureIo();
  const codeStopLock = await runCli(['stop'], { env, io: capStopLock.io, processControl: simControl });
  assert.equal(codeStopLock, 1);
  assert.match(capStopLock.err, /home\.lock is held by pid 5555/);
  assert.match(capStopLock.err, /wivyn service status/);
});

test('status reports safe config summary without ever leaking secrets, and logs reads tail lines', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-cli-status-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const userHome = join(root, 'user');
  const wivynHome = join(userHome, '.wivyn');
  const dataDir = join(root, 'data');
  await mkdir(join(wivynHome, 'skills', 'local-skill'), { recursive: true });
  await mkdir(join(userHome, '.agents', 'skills', 'global-skill'), { recursive: true });
  await mkdir(join(wivynHome, 'logs'), { recursive: true });

  const secrets = [
    'sk-SUPER-SECRET-PROVIDER-KEY-999',
    'ghp_SUPER_SECRET_MCP_TOKEN_888',
    'tvly-SECRET-WEB-KEY-777',
    '123456789:SECRET_TELEGRAM_TOKEN_666',
    'cli_a9f0SECRETFEISHUAPPID',
    'FEISHU_SUPER_SECRET_APP_SECRET_555',
  ];

  await writeFile(
    join(wivynHome, 'config.json'),
    JSON.stringify({
      defaultModel: 'claude-sonnet-4-6',
      gateway: {
        name: 'PrimaryGW',
        baseUrl: 'https://api.example.com/v1',
        apiKey: secrets[0],
        models: [{ id: 'claude-sonnet-4-6' }, { id: 'gpt-5' }],
      },
    }),
  );
  await writeFile(
    join(wivynHome, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        github: { command: 'npx', args: ['-y', 'gh'], env: { GITHUB_TOKEN: secrets[1] } },
        linear: { url: 'https://mcp.linear.app', headers: { Authorization: `Bearer ${secrets[1]}` } },
      },
    }),
  );
  await writeFile(
    join(wivynHome, 'web.json'),
    JSON.stringify({ provider: 'tavily', apiKey: secrets[2] }),
  );
  await writeFile(
    join(wivynHome, 'channels.json'),
    JSON.stringify({
      telegram: {
        enabled: true,
        botToken: secrets[3],
        allowedChatIds: ['987654321'],
      },
      feishu: {
        enabled: true,
        domain: 'feishu',
        appId: secrets[4],
        appSecret: secrets[5],
        ownerOpenIds: ['ou_owner_1'],
        ownerChatIds: ['oc_owner_chat_1'],
        allowedGroupChatIds: ['oc_group_1', 'oc_group_2'],
        proactive: true,
      },
    }),
  );
  await writeFile(join(wivynHome, 'hooks.json'), '{}');
  await writeFile(
    join(wivynHome, 'skills', 'local-skill', 'SKILL.md'),
    '---\nname: local-skill\ndescription: Local\n---\nbody',
  );
  await writeFile(
    join(userHome, '.agents', 'skills', 'global-skill', 'SKILL.md'),
    '---\nname: global-skill\ndescription: Global\n---\nbody',
  );
  await writeFile(join(wivynHome, 'logs', 'core.log'), 'line 1\nline 2\nline 3\nline 4\n');

  const env: NodeJS.ProcessEnv = {
    HOME: userHome,
    WIVYN_CHANNEL: 'stable',
    WIVYN_HOME: wivynHome,
    WIVYN_DATA_DIRECTORY: dataDir,
    WIVYN_LAUNCHAGENT_PLIST: join(root, 'com.wivyn.core.plist'),
  };
  const serviceDeps = {
    platform: 'darwin' as const,
    uid: 501,
    runLaunchctl: async () => ({ code: 1, stdout: '', stderr: 'not loaded' }),
  };

  // Human status (plain / non-TTY)
  const capText = captureIo({ isTTY: false });
  const codeText = await runCli(['status'], { env, io: capText.io, serviceDeps });
  assert.equal(codeText, 0);
  assert.equal(capText.out.includes('\x1b['), false);
  assert.match(capText.out, /Stopped/);
  assert.match(capText.out, /default claude-sonnet-4-6 · 2 models \(PrimaryGW\)/);
  assert.match(capText.out, /2 servers \(github, linear\)/);
  assert.match(capText.out, /tavily/);
  assert.match(capText.out, /enabled · 1 paired/);
  assert.match(capText.out, /Feishu\s+enabled · 1 owner · 2 groups/);
  assert.match(capText.out, /1 home · 1 global/);
  for (const secret of secrets) {
    assert.equal(capText.out.includes(secret), false, `status leaked secret: ${secret}`);
  }

  // JSON status
  const capJson = captureIo({ isTTY: false });
  const codeJson = await runCli(['status', '--json'], { env, io: capJson.io, serviceDeps });
  assert.equal(codeJson, 0);
  const parsed = JSON.parse(capJson.out) as {
    config: {
      models: { configured: boolean; defaultModel: string; modelCount: number };
      mcp: { serverNames: string[] };
      feishu: { configured: boolean; enabled: boolean; ownerCount: number; allowedGroupCount: number };
      issues: unknown[];
    };
  };
  assert.equal(parsed.config.models.configured, true);
  assert.equal(parsed.config.models.defaultModel, 'claude-sonnet-4-6');
  assert.equal(parsed.config.models.modelCount, 2);
  assert.deepEqual(parsed.config.mcp.serverNames, ['github', 'linear']);
  assert.equal(parsed.config.feishu.configured, true);
  assert.equal(parsed.config.feishu.enabled, true);
  assert.equal(parsed.config.feishu.ownerCount, 1);
  assert.equal(parsed.config.feishu.allowedGroupCount, 2);
  assert.deepEqual(parsed.config.issues, []);
  for (const secret of secrets) {
    assert.equal(capJson.out.includes(secret), false, `status --json leaked secret: ${secret}`);
  }

  // Logs tail
  const capLogs = captureIo({ isTTY: false });
  const codeLogs = await runCli(['logs', '-n', '2'], { env, io: capLogs.io });
  assert.equal(codeLogs, 0);
  assert.equal(capLogs.out, 'line 3\nline 4\n');
});

test('CLI error feedback reports startup crash excerpts (redacted), corrupted configs, invalid args, missing logs, and launchctl errors', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-cli-errors-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const userHome = join(root, 'user');
  const wivynHome = join(userHome, '.wivyn');
  const dataDir = join(root, 'data');
  await mkdir(join(wivynHome, 'logs'), { recursive: true });

  const env: NodeJS.ProcessEnv = {
    HOME: userHome,
    WIVYN_CHANNEL: 'stable',
    WIVYN_HOME: wivynHome,
    WIVYN_DATA_DIRECTORY: dataDir,
    WIVYN_LAUNCHAGENT_PLIST: join(root, 'com.wivyn.core.plist'),
  };

  // 1. Unknown command / flag / missing value show offending argument, reason, and specific usage
  const capUnknown = captureIo();
  assert.equal(await runCli(['bogus'], { env, io: capUnknown.io }), 1);
  assert.match(capUnknown.err, /Unknown command: "bogus"/);
  assert.match(capUnknown.err, /Reason:/);
  assert.match(capUnknown.err, /Usage:\s+wivyn --help/);

  const capBadFlag = captureIo();
  assert.equal(await runCli(['start', '--bogus'], { env, io: capBadFlag.io }), 1);
  assert.match(capBadFlag.err, /Unknown flag for `start`: --bogus/);
  assert.match(capBadFlag.err, /Usage:\s+wivyn start \[--foreground\]/);

  const capMissingVal = captureIo();
  assert.equal(await runCli(['stop', '--timeout'], { env, io: capMissingVal.io }), 1);
  assert.match(capMissingVal.err, /Missing value for `--timeout`/);
  assert.match(capMissingVal.err, /Usage:\s+wivyn stop \[--timeout ms\]/);

  const capBadLines = captureIo();
  assert.equal(await runCli(['logs', '-n', '0'], { env, io: capBadLines.io }), 1);
  assert.match(capBadLines.err, /Invalid value for `-n`: "0"/);
  assert.match(capBadLines.err, /Usage:\s+wivyn logs \[-f\] \[-n N\]/);

  // 2. Missing log file returns clean guidance
  const capNoLogs = captureIo();
  assert.equal(await runCli(['logs'], { env, io: capNoLogs.io }), 0);
  assert.match(capNoLogs.out, /No log file found/);
  assert.match(capNoLogs.out, /wivyn start/);

  // 3. Startup immediate exit includes redacted core.log excerpt (never leaking secrets)
  const leakedToken = 'sk-ant-api03-SECRETTOKEN1234567890abcdefghijklmnop';
  await writeFile(
    join(wivynHome, 'logs', 'core.log'),
    `[wivyn] booting core...\nError: gateway auth failed with key ${leakedToken}\n`,
  );
  let nowMs = 10_000;
  const deadSpawnControl = {
    kill: () => {
      throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
    },
    readElapsed: async () => null,
    sleep: async (ms: number) => { nowMs += ms; },
    now: () => nowMs,
  };
  const capCrash = captureIo();
  assert.equal(
    await runCli(['start'], {
      env,
      io: capCrash.io,
      processControl: deadSpawnControl,
      spawnDaemon: async () => ({ pid: 7777 }),
    }),
    1,
  );
  assert.match(capCrash.err, /Wivyn Core exited during startup/);
  assert.match(capCrash.err, /Reason:.*gateway auth failed/);
  assert.match(capCrash.err, /\[REDACTED\]/);
  assert.equal(capCrash.err.includes(leakedToken), false, 'startup log excerpt must redact secrets');
  assert.match(capCrash.err, /Inspect logs:\s+wivyn logs/);

  // 4. Corrupted config.json & channels.json are surfaced clearly without leaking file contents
  await writeFile(join(wivynHome, 'config.json'), '{ "apiKey": "sk-CORRUPT-SECRET-111", broken');
  await writeFile(join(wivynHome, 'channels.json'), '{ "feishu": { "appSecret": "CORRUPT-FEISHU-222"');
  const serviceDeps = {
    platform: 'darwin' as const,
    uid: 501,
    runLaunchctl: async () => ({ code: 113, stdout: '', stderr: 'not loaded' }),
  };
  const capCorrupt = captureIo();
  assert.equal(await runCli(['status'], { env, io: capCorrupt.io, serviceDeps }), 0);
  assert.match(capCorrupt.out, /Models\s+invalid JSON \(config\.json\)/);
  assert.match(capCorrupt.out, /Feishu\s+invalid JSON \(channels\.json\)/);
  assert.match(capCorrupt.out, /Warnings/);
  assert.match(capCorrupt.out, /config\.json: invalid JSON syntax/);
  assert.match(capCorrupt.out, /channels\.json: invalid JSON syntax/);
  assert.match(capCorrupt.out, /Fix config:/);
  assert.equal(capCorrupt.out.includes('sk-CORRUPT-SECRET-111'), false);
  assert.equal(capCorrupt.out.includes('CORRUPT-FEISHU-222'), false);

  const capCorruptJson = captureIo();
  assert.equal(await runCli(['status', '--json'], { env, io: capCorruptJson.io, serviceDeps }), 0);
  const corruptParsed = JSON.parse(capCorruptJson.out) as {
    config: { issues: Array<{ file: string; reason: string }> };
  };
  assert.deepEqual(
    corruptParsed.config.issues.map(i => i.file),
    ['config.json', 'channels.json'],
  );

  // 5. launchctl failure surfaces concise reason and next-step diagnostic command
  const capLaunchFail = captureIo();
  assert.equal(
    await runCli(['service', 'install'], {
      env,
      io: capLaunchFail.io,
      nodePath: '/opt/homebrew/bin/node',
      cliScriptPath: '/repo/apps/core/dist/cli.js',
      serviceDeps: {
        platform: 'darwin',
        uid: 501,
        runLaunchctl: async args =>
          args[0] === 'bootout'
            ? { code: 3, stdout: '', stderr: '' }
            : { code: 5, stdout: '', stderr: 'Bootstrap failed: 5: Input/output error' },
      },
    }),
    1,
  );
  assert.match(capLaunchFail.err, /Failed to load LaunchAgent \(com\.wivyn\.core\)/);
  assert.match(capLaunchFail.err, /Bootstrap failed: 5: Input\/output error/);
  assert.match(capLaunchFail.err, /launchctl print gui\/501\/com\.wivyn\.core/);
});

test('LaunchAgent plist escapes XML, excludes env secrets, and service install/status/uninstall uses mocked launchctl', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-cli-service-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const userHome = join(root, 'user & home');
  const wivynHome = join(userHome, '.wivyn');
  const dataDir = join(root, 'data');
  const plistPath = join(root, 'LaunchAgents', 'com.wivyn.core.plist');

  const plist = generateLaunchAgentPlist({
    label: 'com.wivyn.core',
    nodePath: '/opt/homebrew/bin/node',
    cliScriptPath: '/repo/apps/core/dist/cli.js',
    channel: 'stable',
    userHome,
    home: wivynHome,
    dataDirectory: dataDir,
    logFile: join(wivynHome, 'logs', 'core.log'),
  });
  assert.ok(plist.includes('user &amp; home'), 'XML special chars must be escaped');
  assert.ok(plist.includes('<string>start</string>'));
  assert.ok(plist.includes('<string>--foreground</string>'));
  assert.ok(plist.includes('<key>RunAtLoad</key>\n  <true/>'));
  assert.ok(plist.includes('<key>SuccessfulExit</key>\n    <false/>'));

  const env: NodeJS.ProcessEnv = {
    HOME: userHome,
    WIVYN_CHANNEL: 'stable',
    WIVYN_HOME: wivynHome,
    WIVYN_DATA_DIRECTORY: dataDir,
    WIVYN_LAUNCHAGENT_PLIST: plistPath,
    OPENAI_API_KEY: 'sk-LEAK-TEST-OPENAI',
    ANTHROPIC_API_KEY: 'sk-ant-LEAK-TEST',
    WIVYN_MODEL_API_KEY: 'wivyn-LEAK-TEST',
    TELEGRAM_BOT_TOKEN: '999:LEAK-TG-TOKEN',
  };

  const calls: string[][] = [];
  let loaded = false;
  const serviceDeps = {
    platform: 'darwin' as const,
    uid: 501,
    runLaunchctl: async (args: readonly string[]) => {
      calls.push([...args]);
      if (args[0] === 'bootstrap') {
        loaded = true;
        return { code: 0, stdout: '', stderr: '' };
      }
      if (args[0] === 'bootout') {
        loaded = false;
        return { code: 0, stdout: '', stderr: '' };
      }
      if (args[0] === 'print') {
        return loaded
          ? { code: 0, stdout: 'state = running\npid = 43210\n', stderr: '' }
          : { code: 113, stdout: '', stderr: 'Could not find service' };
      }
      return { code: 0, stdout: '', stderr: '' };
    },
  };

  const capInstall = captureIo({ isTTY: false });
  assert.equal(
    await runCli(['service', 'install'], {
      env,
      io: capInstall.io,
      nodePath: '/opt/homebrew/bin/node',
      cliScriptPath: '/repo/apps/core/dist/cli.js',
      serviceDeps,
    }),
    0,
  );
  const writtenPlist = await readFile(plistPath, 'utf8');
  assert.ok(writtenPlist.includes('<string>com.wivyn.core</string>'));
  assert.equal(writtenPlist.includes('LEAK-TEST'), false, 'plist must never include env secrets');
  assert.equal(writtenPlist.includes('LEAK-TG-TOKEN'), false, 'plist must never include telegram token');
  assert.ok(calls.some(c => c[0] === 'bootstrap' && c[1] === 'gui/501' && c[2] === plistPath));

  const capStatus = captureIo({ isTTY: false });
  assert.equal(await runCli(['service', 'status', '--json'], { env, io: capStatus.io, serviceDeps }), 0);
  assert.deepEqual(JSON.parse(capStatus.out), {
    supported: true,
    label: 'com.wivyn.core',
    plistPath,
    installed: true,
    loaded: true,
    pid: 43210,
  });

  const capUninstall = captureIo({ isTTY: false });
  assert.equal(await runCli(['service', 'uninstall'], { env, io: capUninstall.io, serviceDeps }), 0);
  assert.ok(calls.some(c => c[0] === 'bootout' && c[1] === 'gui/501/com.wivyn.core'));
  await assert.rejects(stat(plistPath), { code: 'ENOENT' });

  // Non-macOS platform returns clear error without invoking launchctl
  const capLinux = captureIo({ isTTY: false });
  assert.equal(
    await runCli(['service', 'install'], {
      env,
      io: capLinux.io,
      serviceDeps: { platform: 'linux', runLaunchctl: async () => { throw new Error('must not run'); } },
    }),
    1,
  );
  assert.match(capLinux.err, /only supported on macOS/);
});

test('installCliWrapper writes executable shell wrapper locking Node and CLI paths with space-safe quoting', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-cli-install-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const spacedDir = join(root, "dir with spaces'n'quote");
  const fakeScript = join(spacedDir, 'cli.mjs');
  const installDir = join(root, 'bin');
  await mkdir(spacedDir, { recursive: true });
  await writeFile(fakeScript, 'process.stdout.write("WRAPPER_OK:" + process.argv.slice(2).join(",") + "\\n");\n');

  const wrapper = generateCliWrapper({ nodePath: process.execPath, cliScriptPath: fakeScript });
  assert.ok(wrapper.startsWith('#!/bin/sh\n'));
  assert.ok(wrapper.includes("dir with spaces'\\''n'\\''quote"));

  const installed = await installCliWrapper({
    nodePath: process.execPath,
    cliScriptPath: fakeScript,
    installDir,
    pathEnv: `/usr/bin:${installDir}`,
  });
  assert.equal(installed.binPath, join(installDir, 'wivyn'));
  assert.equal(installed.inPath, true);
  const mode = (await stat(installed.binPath)).mode & 0o777;
  assert.equal(mode & 0o111, 0o111, 'installed wrapper must be executable');

  // Actually execute the installed wrapper from a completely different working directory.
  const { stdout } = await execFile(installed.binPath, ['status', '--json'], { cwd: tmpdir() });
  assert.equal(stdout, 'WRAPPER_OK:status,--json\n');

  // Missing entrypoint fails loudly
  await assert.rejects(
    installCliWrapper({
      nodePath: process.execPath,
      cliScriptPath: join(root, 'missing.js'),
      installDir,
    }),
    /Built CLI entrypoint not found/,
  );

  // Clean up permissions check
  await chmod(installed.binPath, 0o755);
});

test('startCore daemon mode stays alive without stdin, invokes onReady, and releases locks on shutdown', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-daemon-mode-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const userHome = join(root, 'user');
  const home = join(userHome, '.wivyn');
  const dataDirectory = join(root, 'data');
  let readyInfo: { home: string; dataDirectory: string; channel: string } | undefined;
  let exitCode: number | undefined;

  const channel = await startCore({
    daemon: true,
    channel: 'stable',
    home,
    dataDirectory,
    userHome,
    modules: [],
    log: () => {},
    onReady: info => { readyInfo = info; },
    exit: code => { exitCode = code ?? 0; },
  });

  assert.ok(readyInfo);
  assert.equal(readyInfo.channel, 'stable');
  assert.equal(exitCode, undefined, 'daemon must remain running until shutdown');

  await channel.shutdown();
  await channel.closed;
  assert.equal(exitCode, 0);
  await assert.rejects(stat(join(home, 'home.lock')), { code: 'ENOENT' });
  await assert.rejects(stat(join(dataDirectory, 'engine.lock')), { code: 'ENOENT' });
});

test('daemon Unix control socket serves live wivyn feishu pair/status/allow-group/remove-group with 0600 perms and clean teardown', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-cli-feishu-live-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  // Verify sun_path length safety fallback for long home paths (> 100 bytes on macOS)
  const longHome = join('/var/folders/xx/very_long_macos_tmpdir_segment_0123456789abcdef', 'nested', 'deep', '.wivyn');
  const fallbackSock = resolveControlSocketPath(longHome, {});
  assert.ok(Buffer.byteLength(fallbackSock) <= 100, `fallback socket path must fit sun_path: ${fallbackSock}`);
  assert.equal(fallbackSock, resolveControlSocketPath(longHome, {}), 'fallback socket path must be deterministic');

  const userHome = join(root, 'u');
  const home = join(userHome, '.wivyn');
  const dataDirectory = join(root, 'data');
  await mkdir(home, { recursive: true, mode: 0o700 });

  const appId = 'cli_a9f0LIVEAPPID123';
  const appSecret = 'FEISHU_LIVE_SUPER_SECRET_999';
  const channelsPath = join(home, 'channels.json');
  await writeFile(
    channelsPath,
    JSON.stringify({
      telegram: { enabled: false, botToken: null, allowedChatIds: [] },
      feishu: {
        enabled: true,
        domain: 'feishu',
        appId,
        appSecret,
        ownerOpenIds: [],
        ownerChatIds: [],
        allowedGroupChatIds: [],
        activeConversationId: null,
        proactive: false,
      },
    }),
    { mode: 0o600 },
  );

  const env: NodeJS.ProcessEnv = {
    HOME: userHome,
    WIVYN_CHANNEL: 'stable',
    WIVYN_HOME: home,
    WIVYN_DATA_DIRECTORY: dataDirectory,
  };
  const paths = resolveCliPaths(env);

  // Plant a real stale Unix socket inode (child binds and exits without unlinking) to verify safe startup cleanup
  await mkdir(join(paths.controlSocket, '..'), { recursive: true, mode: 0o700 });
  await execFile(process.execPath, [
    '-e',
    'const net=require("node:net");net.createServer().listen(process.argv[1],()=>process.exit(0));',
    paths.controlSocket,
  ]);
  assert.equal((await stat(paths.controlSocket)).isSocket(), true, 'stale socket inode should exist before startCore');

  const fakeFeishuFactory: FeishuFactory = async () => ({
    async start(_receive, state) {
      state('open');
    },
    close() {},
    async send() {},
    async download() {
      return Readable.from([]);
    },
    async upload() {
      return 'key_1';
    },
  });

  const channel = await startCore({
    daemon: true,
    channel: 'stable',
    home,
    dataDirectory,
    userHome,
    controlSocketPath: paths.controlSocket,
    modules: [channelsModule({ feishuFactory: fakeFeishuFactory })],
    log: () => {},
    exit: () => {},
  });
  t.after(async () => {
    await channel.shutdown();
    await channel.closed;
  });

  // Control socket exists with strict 0600 permissions
  const sockStat = await stat(paths.controlSocket);
  assert.equal(sockStat.isSocket(), true);
  assert.equal(sockStat.mode & 0o777, 0o600);

  // 1. Live `wivyn feishu status` (human & JSON) shows connected state and never leaks secrets
  const capStatus = captureIo({ isTTY: false });
  assert.equal(await runCli(['feishu', 'status'], { env, io: capStatus.io }), 0);
  assert.match(capStatus.out, /Connected/);
  assert.match(capStatus.out, /live \(Core daemon\)/);
  assert.match(capStatus.out, /unpaired/);
  assert.match(capStatus.out, /wivyn feishu pair/);
  assert.equal(capStatus.out.includes(appSecret), false);
  assert.equal(capStatus.out.includes(appId), false);

  // 2. Live `wivyn feishu pair` returns 6-digit code highlighted in wisteria purple + `/pair <code>`
  const [r, g, b] = WIVYN_PALETTE.wisteria.rgb;
  const capPair = captureIo({ isTTY: true, colorLevel: 'truecolor' });
  assert.equal(await runCli(['feishu', 'pair'], { env, io: capPair.io }), 0);
  const plainPair = stripAnsi(capPair.out);
  const codeMatch = /Send DM\s+\/pair (\d{6})/.exec(plainPair);
  assert.ok(codeMatch?.[1], `expected 6-digit pairing code in output:\n${plainPair}`);
  assert.ok(capPair.out.includes(`\x1b[1m\x1b[38;2;${r};${g};${b}m${codeMatch[1]}\x1b[0m`));
  assert.match(plainPair, /valid for 10m/);

  const capPairJson = captureIo({ isTTY: false });
  assert.equal(await runCli(['feishu', 'pair', '--json'], { env, io: capPairJson.io }), 0);
  const pairJson = JSON.parse(capPairJson.out) as { code: string; expiresAt: string; ttlMinutes: number; command: string };
  assert.match(pairJson.code, /^\d{6}$/);
  assert.equal(pairJson.command, `/pair ${pairJson.code}`);
  assert.equal(pairJson.ttlMinutes, 10);

  // 3. Live `wivyn feishu allow-group` hot-reloads via IPC, persists to channels.json, and is idempotent
  const capAllow = captureIo({ isTTY: false });
  assert.equal(await runCli(['feishu', 'allow-group', 'oc_grp_alpha'], { env, io: capAllow.io }), 0);
  assert.match(capAllow.out, /Allowed Feishu group\s+oc_grp_alpha/);
  assert.match(capAllow.out, /live \(hot-reloaded in Core\)/);

  const capAllowDup = captureIo({ isTTY: false });
  assert.equal(await runCli(['feishu', 'allow-group', 'oc_grp_alpha', '--json'], { env, io: capAllowDup.io }), 0);
  const allowDupJson = JSON.parse(capAllowDup.out) as { changed: boolean; applied: string; allowedGroupChatIds: string[] };
  assert.deepEqual(allowDupJson, {
    action: 'allow-group',
    chatId: 'oc_grp_alpha',
    changed: false,
    applied: 'live',
    allowedGroupChatIds: ['oc_grp_alpha'],
  });

  // Verify live status reflects the new allowed group and channels.json preserves credentials
  const capStatusJson = captureIo({ isTTY: false });
  assert.equal(await runCli(['feishu', 'status', '--json'], { env, io: capStatusJson.io }), 0);
  const liveStatus = JSON.parse(capStatusJson.out) as { source: string; connected: boolean; allowedGroupChatIds: string[] };
  assert.equal(liveStatus.source, 'live');
  assert.equal(liveStatus.connected, true);
  assert.deepEqual(liveStatus.allowedGroupChatIds, ['oc_grp_alpha']);
  assert.equal(capStatusJson.out.includes(appSecret), false);
  assert.equal(capStatusJson.out.includes(appId), false);

  // 4. Live `wivyn feishu remove-group` hot-reloads via IPC
  const capRemove = captureIo({ isTTY: false });
  assert.equal(await runCli(['feishu', 'remove-group', 'oc_grp_alpha', '--json'], { env, io: capRemove.io }), 0);
  const removeJson = JSON.parse(capRemove.out) as { changed: boolean; applied: string; allowedGroupChatIds: string[] };
  assert.equal(removeJson.changed, true);
  assert.equal(removeJson.applied, 'live');
  assert.deepEqual(removeJson.allowedGroupChatIds, []);

  // 5. Shutdown removes control socket cleanly
  await channel.shutdown();
  await channel.closed;
  await assert.rejects(stat(paths.controlSocket), { code: 'ENOENT' });
});

test('wivyn feishu offline fallback, atomic 0600 group updates, and error handling work cleanly without leaking secrets', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-cli-feishu-offline-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const userHome = join(root, 'u');
  const home = join(userHome, '.wivyn');
  const dataDirectory = join(root, 'data');
  await mkdir(home, { recursive: true, mode: 0o700 });

  const appId = 'cli_OFFLINE_APP_ID';
  const appSecret = 'OFFLINE_FEISHU_SECRET_444';
  const tgToken = '999888:OFFLINE_TG_TOKEN';
  const channelsPath = join(home, 'channels.json');
  await writeFile(
    channelsPath,
    JSON.stringify({
      telegram: { enabled: true, botToken: tgToken, allowedChatIds: ['12345'] },
      feishu: {
        enabled: true,
        domain: 'feishu',
        appId,
        appSecret,
        ownerOpenIds: ['ou_owner_1'],
        ownerChatIds: ['oc_dm_1'],
        allowedGroupChatIds: ['oc_existing'],
        proactive: true,
      },
    }),
    { mode: 0o600 },
  );

  const env: NodeJS.ProcessEnv = {
    HOME: userHome,
    WIVYN_CHANNEL: 'stable',
    WIVYN_HOME: home,
    WIVYN_DATA_DIRECTORY: dataDirectory,
  };

  // 1. `feishu pair` when Core is stopped returns actionable error with `wivyn start`
  const capPairStopped = captureIo();
  assert.equal(await runCli(['feishu', 'pair'], { env, io: capPairStopped.io }), 1);
  assert.match(capPairStopped.err, /Wivyn Core is not running/);
  assert.match(capPairStopped.err, /Start Core:\s+wivyn start/);

  // 2. `feishu status` falls back offline to channels.json without leaking secrets
  const capOfflineStatus = captureIo();
  assert.equal(await runCli(['feishu', 'status'], { env, io: capOfflineStatus.io }), 0);
  assert.match(capOfflineStatus.out, /Core offline/);
  assert.match(capOfflineStatus.out, /paired · 1 owner/);
  assert.match(capOfflineStatus.out, /1 \(oc_existing\)/);
  assert.match(capOfflineStatus.out, /Start Core:\s+wivyn start/);
  assert.equal(capOfflineStatus.out.includes(appSecret), false);
  assert.equal(capOfflineStatus.out.includes(appId), false);
  assert.equal(capOfflineStatus.out.includes(tgToken), false);

  // 3. Offline `allow-group` and `remove-group` atomically update channels.json with mode 0600 preserving all keys
  const capAdd = captureIo();
  assert.equal(await runCli(['feishu', 'allow-group', 'oc_new_grp'], { env, io: capAdd.io }), 0);
  assert.match(capAdd.out, /Allowed Feishu group\s+oc_new_grp/);
  assert.match(capAdd.out, /offline.*mode 0600/);
  assert.equal((await stat(channelsPath)).mode & 0o777, 0o600);

  const afterAdd = JSON.parse(await readFile(channelsPath, 'utf8')) as {
    telegram: { botToken: string };
    feishu: { appId: string; appSecret: string; allowedGroupChatIds: string[]; ownerOpenIds: string[] };
  };
  assert.equal(afterAdd.telegram.botToken, tgToken, 'must preserve telegram config verbatim');
  assert.equal(afterAdd.feishu.appId, appId, 'must preserve feishu appId');
  assert.equal(afterAdd.feishu.appSecret, appSecret, 'must preserve feishu appSecret');
  assert.deepEqual(afterAdd.feishu.ownerOpenIds, ['ou_owner_1']);
  assert.deepEqual(afterAdd.feishu.allowedGroupChatIds, ['oc_existing', 'oc_new_grp']);

  const capDel = captureIo();
  assert.equal(await runCli(['feishu', 'remove-group', 'oc_existing'], { env, io: capDel.io }), 0);
  assert.match(capDel.out, /Removed Feishu group\s+oc_existing/);
  const afterDel = JSON.parse(await readFile(channelsPath, 'utf8')) as {
    feishu: { allowedGroupChatIds: string[] };
  };
  assert.deepEqual(afterDel.feishu.allowedGroupChatIds, ['oc_new_grp']);

  // 4. `feishu pair` when Core returns `feishu_not_configured` gives clear next step
  const { ControlSocketError } = await import('../runtime/control-socket.js');
  const capNotCfg = captureIo();
  assert.equal(
    await runCli(['feishu', 'pair'], {
      env,
      io: capNotCfg.io,
      callCore: async () => {
        throw new ControlSocketError('module_error', 'Core returned error "feishu_not_configured"', 'feishu_not_configured');
      },
    }),
    1,
  );
  assert.match(capNotCfg.err, /Feishu channel is not enabled or configured/);
  assert.match(capNotCfg.err, /wivyn feishu status/);

  // 5. Running Core without control socket refuses offline allow-group mutation & recommends `wivyn restart`
  const paths = resolveCliPaths(env);
  await writePidRecord(paths.pidFile, { pid: 4242, startedAt: 90_000, channel: 'stable' });
  const aliveControl = {
    kill: () => {},
    readElapsed: async () => '00:10',
    sleep: async () => {},
    now: () => 100_000,
  };
  const capNoSock = captureIo();
  assert.equal(
    await runCli(['feishu', 'allow-group', 'oc_blocked'], {
      env,
      io: capNoSock.io,
      processControl: aliveControl,
    }),
    1,
  );
  assert.match(capNoSock.err, /control socket/);
  assert.match(capNoSock.err, /wivyn restart/);
  await rm(paths.pidFile, { force: true });

  // 6. Corrupted channels.json fails cleanly on `feishu status` and `feishu allow-group` without leaking content
  await writeFile(channelsPath, '{ "feishu": { "appSecret": "CORRUPT_SECRET_777"');
  const capCorrupt = captureIo();
  assert.equal(await runCli(['feishu', 'status'], { env, io: capCorrupt.io }), 1);
  assert.match(capCorrupt.err, /Cannot read Feishu configuration/);
  assert.match(capCorrupt.err, /invalid JSON syntax/);
  assert.equal(capCorrupt.err.includes('CORRUPT_SECRET_777'), false);
});
