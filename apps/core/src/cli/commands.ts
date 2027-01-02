import { spawn, type SpawnOptions } from 'node:child_process';
import { closeSync, openSync, watch } from 'node:fs';
import { mkdir, open, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { redactTierAText } from '../runtime/codemode-evidence.js';
import { startCore } from '../runtime/serve.js';
import { runFeishuCommand, type CoreIpcCaller } from './feishu.js';
import {
  getLaunchAgentStatus,
  installLaunchAgent,
  LaunchAgentError,
  uninstallLaunchAgent,
  type ServiceDeps,
} from './launchd.js';
import {
  resolveCliPaths,
  summarizeSafeConfig,
  type CliPaths,
  type SafeConfigSummary,
} from './paths.js';
import {
  currentProcessStartMs,
  isRecordAlive,
  readActiveLockOwner,
  readPidRecord,
  removePidFile,
  stopManagedProcess,
  writePidRecord,
  type ProcessControl,
} from './pid.js';
import {
  COMMAND_USAGE,
  parseCliArgs,
  type ParsedCommand,
  type ParseResult,
} from './parse.js';
import { createTerminalUi, detectColorLevel, type ColorLevel } from './ui.js';

export { parseCliArgs, type ParsedCommand, type ParseResult };

export const CLI_VERSION = '0.3.3';
const STARTUP_WAIT_MS = 4_000;
const STARTUP_POLL_MS = 50;
const STARTUP_LOG_EXCERPT_LINES = 6;

export type CliIo = {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly isTTY?: boolean | undefined;
  readonly colorLevel?: ColorLevel | undefined;
};

export type CliRuntimeDeps = {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly nodePath?: string | undefined;
  readonly cliScriptPath?: string | undefined;
  readonly io?: CliIo | undefined;
  readonly processControl?: Partial<ProcessControl> | undefined;
  readonly serviceDeps?: ServiceDeps | undefined;
  readonly callCore?: CoreIpcCaller | undefined;
  readonly runForegroundCore?: ((paths: CliPaths) => Promise<number>) | undefined;
  readonly spawnDaemon?:
    | ((params: {
        readonly nodePath: string;
        readonly cliScriptPath: string;
        readonly paths: CliPaths;
        readonly env: NodeJS.ProcessEnv;
      }) => Promise<{ readonly pid: number }>)
    | undefined;
};

function shortenHome(filePath: string, userHome: string): string {
  if (filePath === userHome) return '~';
  if (filePath.startsWith(`${userHome}/`)) return `~${filePath.slice(userHome.length)}`;
  return filePath;
}

function formatDurationMs(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  return `${(ms / 1_000).toFixed(1)}s`;
}

function sanitizeErrorReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const firstLine = raw.split(/\r?\n/, 1)[0]?.trim() || 'unexpected error';
  return redactTierAText(firstLine);
}

function pickKeyLogErrorLine(lines: readonly string[]): string | null {
  const pattern = /\b(?:error|failed|exception|fatal|cannot|invalid|denied|conflict|eaddrinuse|eacces|enoent|lock)\b/i;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (line && pattern.test(line)) return line;
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (line) return line;
  }
  return null;
}

export function renderHelp(colorLevel: ColorLevel): string {
  const ui = createTerminalUi(colorLevel);
  return [
    ui.header('wivyn', `${CLI_VERSION} · Core daemon & LaunchAgent CLI`),
    '',
    ui.section('Usage'),
    `  ${ui.wisteria('wivyn')} ${ui.muted('<command> [options]')}`,
    '',
    ui.section('Commands'),
    ...ui.commandRows([
      ['start [--foreground]', 'Start Wivyn Core in the background (or foreground)'],
      ['stop [--timeout ms]', 'Gracefully stop the running Core process'],
      ['restart [--timeout ms]', 'Restart Wivyn Core'],
      ['status [--json]', 'Show Core process, config summary, and service state'],
      ['logs [-f] [-n N]', 'Show recent Core logs (default 50 lines) or follow'],
      ['feishu pair [--json]', 'Generate a 6-digit Feishu owner pairing code'],
      ['feishu status [--json]', 'Show Feishu connection, pairing, and group allowlist'],
      ['feishu allow-group <id>', 'Allow a Feishu group chat ID (oc_...)'],
      ['feishu remove-group <id>', 'Remove a Feishu group chat ID from the allowlist'],
      ['service install', 'Install and load macOS LaunchAgent (auto-start on login)'],
      ['service uninstall', 'Unload and remove macOS LaunchAgent'],
      ['service status [--json]', 'Inspect macOS LaunchAgent registration and status'],
    ]),
    '',
    ui.section('Environment'),
    ...ui.keyValues(
      [
        ['WIVYN_CHANNEL', 'Runtime channel: stable (default), nightly, dev'],
        ['WIVYN_HOME', 'Override Wivyn home directory (default ~/.wivyn)'],
        ['WIVYN_DATA_DIRECTORY', 'Override data directory'],
        ['NO_COLOR', 'Disable terminal ANSI colors'],
      ],
      '  ',
    ),
    '',
  ].join('\n');
}

export function formatStatusReport(
  params: {
    readonly paths: CliPaths;
    readonly running: boolean;
    readonly pid: number | null;
    readonly stalePid: number | null;
    readonly externalLockPid: number | null;
    readonly externalLockPath?: string | null | undefined;
    readonly config: SafeConfigSummary;
    readonly service: Awaited<ReturnType<typeof getLaunchAgentStatus>>;
  },
  colorLevel: ColorLevel,
): string {
  const ui = createTerminalUi(colorLevel);
  const short = (p: string) => shortenHome(p, params.paths.userHome);

  const lines: string[] = [
    ui.header('wivyn', `${CLI_VERSION} · ${params.paths.channel}`),
    '',
  ];

  if (params.running && params.pid !== null) {
    lines.push(`  ${ui.dot('running')} ${ui.ok('Running', true)}  ${ui.muted(`pid ${params.pid}`)}`);
  } else if (params.externalLockPid !== null) {
    const lockSuffix = params.externalLockPath ? ` · ${short(params.externalLockPath)}` : '';
    lines.push(
      `  ${ui.dot('accent')} ${ui.wisteria('Active (external lock)', true)}  ${ui.muted(`pid ${params.externalLockPid}${lockSuffix}`)}`,
    );
  } else if (params.stalePid !== null) {
    lines.push(
      `  ${ui.dot('stopped')} ${ui.muted('Stopped')}  ${ui.warn(`stale pid ${params.stalePid}`)}`,
    );
  } else {
    lines.push(`  ${ui.dot('stopped')} ${ui.muted('Stopped')}`);
  }

  lines.push(
    '',
    ui.section('Runtime'),
    ...ui.keyValues(
      [
        ['Home', short(params.paths.home)],
        ['Data', short(params.paths.dataDirectory)],
        ['Log', short(params.paths.logFile)],
        ['PID file', short(params.paths.pidFile)],
      ],
      '    ',
      10,
    ),
  );

  const { config } = params;
  const modelsCount = `${config.models.modelCount} model${config.models.modelCount === 1 ? '' : 's'}${config.models.gatewayName ? ` (${config.models.gatewayName})` : ''}`;
  const modelsText = config.models.invalid
    ? ui.error('invalid JSON (config.json)')
    : !config.models.configured
      ? ui.muted('not configured')
      : [
          config.models.defaultModel ? `default ${config.models.defaultModel}` : 'no default model',
          modelsCount,
        ].join(' · ');

  const mcpText = config.mcp.invalid
    ? ui.error('invalid JSON (mcp.json)')
    : config.mcp.serverNames.length > 0
      ? `${config.mcp.serverNames.length} server${config.mcp.serverNames.length === 1 ? '' : 's'} (${config.mcp.serverNames.join(', ')})`
      : ui.muted('none');

  const webText = config.web.invalid
    ? ui.error('invalid JSON (web.json)')
    : (config.web.provider ?? ui.muted('not configured'));

  const telegramText = config.telegram.invalid
    ? ui.error('invalid JSON (channels.json)')
    : !config.telegram.configured
      ? ui.muted('not configured')
      : config.telegram.enabled
        ? `${ui.ok('enabled')} · ${config.telegram.paired ? `${config.telegram.pairedCount || 1} paired` : 'unpaired'}`
        : config.telegram.paired
          ? 'configured (paired)'
          : 'configured (unpaired)';

  const feishuText = config.feishu.invalid
    ? ui.error('invalid JSON (channels.json)')
    : !config.feishu.configured
      ? ui.muted('not configured')
      : [
          config.feishu.enabled ? ui.ok('enabled') : ui.muted('disabled'),
          `${config.feishu.ownerCount} owner${config.feishu.ownerCount === 1 ? '' : 's'}`,
          `${config.feishu.allowedGroupCount} group${config.feishu.allowedGroupCount === 1 ? '' : 's'}`,
          ...(config.feishu.domain && config.feishu.domain !== 'feishu' ? [config.feishu.domain] : []),
        ].join(' · ');

  const skillsText = `${config.skills.homeCount} home · ${config.skills.globalAgentsCount} global (~/.agents/skills)`;
  const extParts: string[] = [];
  if (config.hooksConfigured) extParts.push('hooks');
  if (config.lspConfigured) extParts.push('lsp');
  const extText = extParts.length > 0 ? extParts.join(', ') : ui.muted('defaults');

  lines.push(
    '',
    ui.section('Configuration'),
    ...ui.keyValues(
      [
        ['Models', modelsText],
        ['MCP', mcpText],
        ['Web', webText],
        ['Telegram', telegramText],
        ['Feishu', feishuText],
        ['Skills', skillsText],
        ['Extensions', extText],
      ],
      '    ',
      10,
    ),
  );

  if (config.issues.length > 0) {
    lines.push('', ui.section('Warnings'));
    for (const issue of config.issues) {
      lines.push(`    ${ui.dot('warn')} ${issue.file}: ${ui.error(issue.reason)}`);
    }
    const firstIssue = config.issues[0]!;
    lines.push(ui.hint('Fix config:', short(join(params.paths.home, firstIssue.file))));
  }

  const serviceState = !params.service.supported
    ? ui.muted('macOS only')
    : params.service.loaded
      ? `${ui.ok('loaded')}${params.service.pid ? ui.muted(` (pid ${params.service.pid})`) : ''}`
      : params.service.installed
        ? ui.warn('installed (not loaded)')
        : ui.muted('not installed');

  lines.push(
    '',
    ui.section('LaunchAgent'),
    ...ui.keyValues(
      [
        ['Service', `${params.service.label} · ${serviceState}`],
        ['Plist', short(params.service.plistPath)],
      ],
      '    ',
      10,
    ),
  );

  if (!params.running && params.externalLockPid === null) {
    lines.push('', ui.hint('Start Core:', 'wivyn start'));
  }
  lines.push('');
  return lines.join('\n');
}

type LogReadOutcome =
  | { readonly state: 'ok'; readonly lines: string[] }
  | { readonly state: 'missing' }
  | { readonly state: 'error'; readonly reason: string };

async function readTailOutcome(filePath: string, lineCount: number): Promise<LogReadOutcome> {
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { state: 'missing' };
    }
    return { state: 'error', reason: sanitizeErrorReason(error) };
  }
  if (!raw) return { state: 'ok', lines: [] };
  const all = raw.replace(/\r\n/g, '\n').split('\n');
  if (all.at(-1) === '') all.pop();
  return { state: 'ok', lines: all.slice(-lineCount) };
}

async function readTailLines(filePath: string, lineCount: number): Promise<string[] | null> {
  const res = await readTailOutcome(filePath, lineCount);
  return res.state === 'ok' ? res.lines : null;
}

async function followLogFile(filePath: string, initialLines: number, write: (text: string) => void): Promise<number> {
  const initial = await readTailLines(filePath, initialLines);
  if (initial && initial.length > 0) {
    write(`${initial.join('\n')}\n`);
  }

  let offset = await stat(filePath)
    .then(info => info.size)
    .catch(() => 0);

  let reading = false;
  const readAppended = async () => {
    if (reading) return;
    reading = true;
    try {
      const info = await stat(filePath).catch(() => null);
      if (!info) return;
      if (info.size < offset) offset = 0; // File rotated or truncated.
      if (info.size === offset) return;
      const fh = await open(filePath, 'r');
      try {
        const length = info.size - offset;
        const buf = Buffer.alloc(length);
        const { bytesRead } = await fh.read(buf, 0, length, offset);
        if (bytesRead > 0) {
          offset += bytesRead;
          write(buf.subarray(0, bytesRead).toString('utf8'));
        }
      } finally {
        await fh.close();
      }
    } finally {
      reading = false;
    }
  };

  return await new Promise<number>(resolve => {
    let watcher: ReturnType<typeof watch> | undefined;
    try {
      watcher = watch(filePath, () => {
        void readAppended();
      });
    } catch {
      // Fallback to polling if file does not exist yet.
    }
    const timer = setInterval(() => {
      void readAppended();
    }, 300);

    const stop = () => {
      clearInterval(timer);
      watcher?.close();
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      resolve(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });
}

async function defaultRunForegroundCore(paths: CliPaths, log: (msg: string) => void): Promise<number> {
  await mkdir(paths.logDir, { recursive: true, mode: 0o700 });
  let exitCode = 0;
  let exited!: () => void;
  const done = new Promise<void>(resolve => {
    exited = resolve;
  });

  const channel = await startCore({
    daemon: true,
    channel: paths.channel,
    home: paths.home,
    dataDirectory: paths.dataDirectory,
    userHome: paths.userHome,
    controlSocketPath: paths.controlSocket,
    log,
    onReady: async info => {
      await writePidRecord(paths.pidFile, {
        pid: process.pid,
        startedAt: currentProcessStartMs(),
        channel: info.channel,
        dataDirectory: info.dataDirectory,
        logFile: paths.logFile,
      });
      log(`[wivyn] Core started (channel=${info.channel}, pid=${process.pid})`);
    },
    exit: (code = 0) => {
      exitCode = code;
      exited();
    },
  });

  try {
    await done;
    await channel.closed;
  } finally {
    await removePidFile(paths.pidFile, process.pid);
    if (exitCode === 0) {
      log(`[wivyn] Core stopped (pid=${process.pid})`);
    }
  }
  return exitCode;
}

async function defaultSpawnDaemon(params: {
  readonly nodePath: string;
  readonly cliScriptPath: string;
  readonly paths: CliPaths;
  readonly env: NodeJS.ProcessEnv;
}): Promise<{ readonly pid: number }> {
  await mkdir(params.paths.logDir, { recursive: true, mode: 0o700 });
  const logFd = openSync(params.paths.logFile, 'a', 0o600);
  const spawnOpts: SpawnOptions = {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    cwd: params.paths.home,
    env: {
      ...params.env,
      WIVYN_CHANNEL: params.paths.channel,
      WIVYN_HOME: params.paths.home,
      WIVYN_DATA_DIRECTORY: params.paths.dataDirectory,
      WIVYN_DAEMON: '1',
    },
  };
  try {
    const child = spawn(params.nodePath, [params.cliScriptPath, 'start', '--foreground'], spawnOpts);
    if (!child.pid) {
      throw new Error('Failed to spawn Wivyn Core daemon process.');
    }
    child.unref();
    return { pid: child.pid };
  } finally {
    closeSync(logFd);
  }
}

export async function runCli(argv: readonly string[], deps: CliRuntimeDeps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const io: CliIo = deps.io ?? {
    stdout: text => {
      process.stdout.write(text);
    },
    stderr: text => {
      process.stderr.write(text);
    },
    isTTY: Boolean(process.stdout.isTTY),
  };
  const colorLevel =
    deps.io?.colorLevel ?? detectColorLevel({ isTTY: io.isTTY, env });
  const ui = createTerminalUi(colorLevel);

  const parsed = parseCliArgs(argv);
  if (!parsed.ok) {
    io.stderr(
      `${ui.errorBlock(parsed.error, {
        reason: parsed.reason,
        nextStep: { label: 'Usage:', command: parsed.usage ?? COMMAND_USAGE.root },
      })}\n`,
    );
    return 1;
  }

  const { command } = parsed;
  if (command.kind === 'help') {
    io.stdout(renderHelp(colorLevel));
    return 0;
  }
  if (command.kind === 'version') {
    io.stdout(`wivyn ${CLI_VERSION}\n`);
    return 0;
  }

  let paths: CliPaths;
  try {
    paths = resolveCliPaths(env);
  } catch (error) {
    io.stderr(
      `${ui.errorBlock('Invalid runtime configuration', {
        reason: sanitizeErrorReason(error),
        nextStep: { label: 'Check env:', command: 'wivyn --help' },
      })}\n`,
    );
    return 1;
  }

  const nodePath = deps.nodePath ?? process.execPath;
  const cliScriptPath = deps.cliScriptPath ?? process.argv[1] ?? join(homedir(), '.local', 'bin', 'wivyn');
  const short = (p: string) => shortenHome(p, paths.userHome);

  if (command.kind === 'start') {
    return await handleStart(command.foreground);
  }
  if (command.kind === 'stop') {
    return await handleStop(command.timeoutMs);
  }
  if (command.kind === 'restart') {
    const stopCode = await handleStop(command.timeoutMs);
    if (stopCode !== 0) return stopCode;
    return await handleStart(false);
  }
  if (command.kind === 'status') {
    return await handleStatus(command.json);
  }
  if (command.kind === 'logs') {
    return await handleLogs(command.follow, command.lines);
  }
  if (command.kind === 'feishu') {
    return await runFeishuCommand(command, {
      paths,
      ui,
      short,
      stdout: io.stdout,
      stderr: io.stderr,
      processControl: deps.processControl,
      callCore: deps.callCore,
    });
  }
  return await handleService(command.action, command.json);

  async function handleStart(foreground: boolean): Promise<number> {
    const existing = await readPidRecord(paths.pidFile);
    if (existing) {
      if (await isRecordAlive(existing, deps.processControl)) {
        io.stdout(
          [
            `${ui.dot('running')} ${ui.ok('Already running')}  ${ui.muted(`pid ${existing.pid}`)}`,
            ...ui.keyValues(
              [
                ['Log', short(existing.logFile ?? paths.logFile)],
                ['PID file', short(paths.pidFile)],
              ],
              '  ',
            ),
            ui.hint('Status:', 'wivyn status  (or wivyn restart)'),
          ].join('\n') + '\n',
        );
        return 0;
      }
      await removePidFile(paths.pidFile, existing.pid);
    }

    const externalLock =
      (await readActiveLockOwner(paths.home, 'home.lock', deps.processControl)) ??
      (await readActiveLockOwner(paths.dataDirectory, 'engine.lock', deps.processControl));
    if (externalLock) {
      io.stderr(
        `${ui.errorBlock('Wivyn Core is already running (lock conflict)', {
          reason: `${short(externalLock.lockPath)} is held by pid ${externalLock.owner.pid}`,
          nextStep: { label: 'Inspect:', command: 'wivyn status  (or wivyn restart)' },
        })}\n`,
      );
      return 1;
    }

    if (foreground) {
      const runner =
        deps.runForegroundCore ??
        (p =>
          defaultRunForegroundCore(p, message => {
            io.stderr(`${message}\n`);
          }));
      try {
        return await runner(paths);
      } catch (error) {
        io.stderr(
          `${ui.errorBlock('Failed to start Wivyn Core in foreground', {
            reason: sanitizeErrorReason(error),
            nextStep: { label: 'Check status:', command: 'wivyn status' },
          })}\n`,
        );
        return 1;
      }
    }

    await mkdir(paths.home, { recursive: true, mode: 0o700 });
    const spawner = deps.spawnDaemon ?? defaultSpawnDaemon;
    let spawnedPid: number;
    try {
      const spawned = await spawner({ nodePath, cliScriptPath, paths, env });
      spawnedPid = spawned.pid;
    } catch (error) {
      io.stderr(
        `${ui.errorBlock('Failed to start Wivyn Core daemon', {
          reason: sanitizeErrorReason(error),
          nextStep: { label: 'Reinstall CLI:', command: 'pnpm cli:install' },
        })}\n`,
      );
      return 1;
    }

    const sleep = deps.processControl?.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
    const now = deps.processControl?.now ?? (() => Date.now());
    const deadline = now() + STARTUP_WAIT_MS;
    let readyPid: number | null = null;
    while (now() < deadline) {
      const rec = await readPidRecord(paths.pidFile);
      if (rec && rec.pid === spawnedPid && (await isRecordAlive(rec, deps.processControl))) {
        readyPid = rec.pid;
        break;
      }
      if (!(await isRecordAlive({ pid: spawnedPid }, deps.processControl))) {
        break;
      }
      await sleep(STARTUP_POLL_MS);
    }

    if (readyPid === null && !(await isRecordAlive({ pid: spawnedPid }, deps.processControl))) {
      const tail = await readTailLines(paths.logFile, 20);
      const redactedLines = (tail ?? [])
        .map(line => redactTierAText(line).trimEnd())
        .filter(line => line.trim().length > 0);
      const keyError = pickKeyLogErrorLine(redactedLines);
      const excerpt = redactedLines.slice(-STARTUP_LOG_EXCERPT_LINES);
      const lines = [
        ui.errorBlock('Wivyn Core exited during startup', {
          reason: keyError ?? `process exited immediately (pid ${spawnedPid}, no log output)`,
          nextStep: { label: 'Inspect logs:', command: 'wivyn logs' },
        }),
      ];
      if (excerpt.length > 0) {
        lines.push('', `  ${ui.muted(`Recent log (${short(paths.logFile)}):`)}`);
        lines.push(...excerpt.map(line => `    ${ui.muted(line)}`));
      }
      io.stderr(`${lines.join('\n')}\n`);
      return 1;
    }

    io.stdout(
      [
        `${ui.dot('running')} ${ui.ok('Started Wivyn Core', true)}  ${ui.muted(`pid ${readyPid ?? spawnedPid}`)}`,
        ...ui.keyValues(
          [
            ['Channel', paths.channel],
            ['Log', short(paths.logFile)],
            ['PID file', short(paths.pidFile)],
          ],
          '  ',
        ),
        '',
        ui.hint('Follow logs:', 'wivyn logs -f'),
      ].join('\n') + '\n',
    );
    return 0;
  }

  async function handleStop(timeoutMs?: number): Promise<number> {
    try {
      const outcome = await stopManagedProcess(paths.pidFile, {
        timeoutMs,
        control: deps.processControl,
      });
      if (outcome.status === 'not_running') {
        const externalLock =
          (await readActiveLockOwner(paths.home, 'home.lock', deps.processControl)) ??
          (await readActiveLockOwner(paths.dataDirectory, 'engine.lock', deps.processControl));
        if (externalLock) {
          io.stderr(
            `${ui.errorBlock('Cannot stop Wivyn Core managed by another launcher', {
              reason: `no core.pid found, but ${short(externalLock.lockPath)} is held by pid ${externalLock.owner.pid}`,
              nextStep: { label: 'Check service:', command: 'wivyn service status' },
            })}\n`,
          );
          return 1;
        }
        io.stdout(`${ui.dot('stopped')} ${ui.muted('Wivyn Core is not running.')}\n`);
        return 0;
      }
      if (outcome.status === 'stale_cleaned') {
        io.stdout(
          `${ui.dot('stopped')} ${ui.muted(`Removed stale PID file (pid ${outcome.pid} was not running).`)}\n`,
        );
        return 0;
      }
      if (outcome.status === 'failed') {
        io.stderr(
          `${ui.errorBlock(`Failed to stop Wivyn Core (pid ${outcome.pid})`, {
            reason: outcome.reason,
            nextStep: { label: 'Inspect process:', command: `ps -p ${outcome.pid}` },
          })}\n`,
        );
        return 1;
      }
      const duration = formatDurationMs(outcome.elapsedMs);
      if (outcome.forced) {
        io.stdout(
          `${ui.dot('stopped')} Stopped Wivyn Core  ${ui.muted(`pid ${outcome.pid}`)} · ` +
            `${ui.warn(`forced SIGKILL after ${formatDurationMs(outcome.timeoutMs)} SIGTERM timeout`)} ` +
            `${ui.muted(`(${duration})`)}\n` +
            `${ui.hint('Inspect logs:', 'wivyn logs')}\n`,
        );
        return 0;
      }
      io.stdout(
        `${ui.dot('stopped')} Stopped Wivyn Core  ${ui.muted(`pid ${outcome.pid}`)} · ` +
          `${ui.muted(`graceful SIGTERM (${duration})`)}\n`,
      );
      return 0;
    } catch (error) {
      io.stderr(
        `${ui.errorBlock('Failed to stop Wivyn Core', {
          reason: sanitizeErrorReason(error),
          nextStep: { label: 'Check status:', command: 'wivyn status' },
        })}\n`,
      );
      return 1;
    }
  }

  async function handleStatus(asJson: boolean): Promise<number> {
    const [pidRec, config, service] = await Promise.all([
      readPidRecord(paths.pidFile),
      summarizeSafeConfig(paths),
      getLaunchAgentStatus(paths, deps.serviceDeps),
    ]);

    let running = false;
    let pid: number | null = null;
    let stalePid: number | null = null;
    if (pidRec) {
      if (await isRecordAlive(pidRec, deps.processControl)) {
        running = true;
        pid = pidRec.pid;
      } else {
        stalePid = pidRec.pid;
      }
    }

    let externalLockPid: number | null = null;
    let externalLockPath: string | null = null;
    if (!running) {
      const lockOwner =
        (await readActiveLockOwner(paths.home, 'home.lock', deps.processControl)) ??
        (await readActiveLockOwner(paths.dataDirectory, 'engine.lock', deps.processControl));
      externalLockPid = lockOwner?.owner.pid ?? null;
      externalLockPath = lockOwner?.lockPath ?? null;
    }

    if (asJson) {
      io.stdout(
        `${JSON.stringify(
          {
            version: CLI_VERSION,
            channel: paths.channel,
            running,
            pid,
            stalePid,
            externalLockPid,
            externalLockPath,
            paths: {
              home: paths.home,
              dataDirectory: paths.dataDirectory,
              logFile: paths.logFile,
              pidFile: paths.pidFile,
            },
            config,
            service,
          },
          null,
          2,
        )}\n`,
      );
      return 0;
    }

    io.stdout(
      formatStatusReport(
        { paths, running, pid, stalePid, externalLockPid, externalLockPath, config, service },
        colorLevel,
      ),
    );
    return 0;
  }

  async function handleLogs(follow: boolean, lineCount: number): Promise<number> {
    const outcome = await readTailOutcome(paths.logFile, lineCount);
    if (outcome.state === 'error') {
      io.stderr(
        `${ui.errorBlock(`Cannot read log file at ${short(paths.logFile)}`, {
          reason: outcome.reason,
          nextStep: { label: 'Check file:', command: `ls -la "${paths.logFile}"` },
        })}\n`,
      );
      return 1;
    }
    if (follow) {
      if (outcome.state === 'missing') {
        io.stderr(`${ui.dot('stopped')} ${ui.muted(`Waiting for log file at ${short(paths.logFile)}...`)}\n`);
      }
      return await followLogFile(paths.logFile, lineCount, text => io.stdout(text));
    }
    if (outcome.state === 'missing') {
      io.stdout(
        `${ui.dot('stopped')} ${ui.muted(`No log file found at ${short(paths.logFile)}.`)}\n` +
          `${ui.hint('Start Core:', 'wivyn start')}\n`,
      );
      return 0;
    }
    if (outcome.lines.length === 0) {
      io.stdout(
        `${ui.muted(`Log file ${short(paths.logFile)} is empty.`)}\n` +
          `${ui.hint('Check status:', 'wivyn status')}\n`,
      );
      return 0;
    }
    io.stdout(`${outcome.lines.join('\n')}\n`);
    return 0;
  }

  async function handleService(
    action: 'install' | 'uninstall' | 'status',
    asJson: boolean,
  ): Promise<number> {
    try {
      if (action === 'install') {
        const res = await installLaunchAgent(paths, {
          nodePath,
          cliScriptPath,
          pathEnv: env.PATH,
          deps: deps.serviceDeps,
        });
        io.stdout(
          [
            `${ui.dot('running')} ${ui.ok('Installed LaunchAgent', true)}  ${ui.wisteria(res.label)}`,
            ...ui.keyValues(
              [
                ['Plist', short(res.plistPath)],
                ['Log', short(paths.logFile)],
              ],
              '  ',
            ),
            '',
            ui.hint('Check status:', 'wivyn service status'),
          ].join('\n') + '\n',
        );
        return 0;
      }

      if (action === 'uninstall') {
        const res = await uninstallLaunchAgent(paths, deps.serviceDeps);
        const detail = res.removed ? 'unloaded and removed plist' : 'unloaded (plist already absent)';
        io.stdout(
          `${ui.dot('stopped')} Uninstalled LaunchAgent  ${ui.wisteria(res.label)} · ${ui.muted(detail)}\n`,
        );
        return 0;
      }

      const status = await getLaunchAgentStatus(paths, deps.serviceDeps);
      if (asJson) {
        io.stdout(`${JSON.stringify(status, null, 2)}\n`);
        return 0;
      }

      const stateText = !status.supported
        ? ui.muted('unsupported (macOS only)')
        : status.loaded
          ? `${ui.ok('loaded', true)}${status.pid ? ui.muted(` · pid ${status.pid}`) : ''}`
          : status.installed
            ? ui.warn('installed (not loaded)')
            : ui.muted('not installed');

      const lines = [
        ui.header('wivyn service', status.label),
        '',
        `  ${status.loaded ? ui.dot('running') : status.installed ? ui.dot('warn') : ui.dot('stopped')} ${stateText}`,
        '',
        ...ui.keyValues(
          [
            ['Label', status.label],
            ['Plist', short(status.plistPath)],
            ['Log', short(paths.logFile)],
          ],
          '  ',
        ),
      ];
      if (status.supported && !status.loaded) {
        lines.push('', ui.hint(status.installed ? 'Load service:' : 'Install service:', 'wivyn service install'));
      }
      lines.push('');
      io.stdout(lines.join('\n'));
      return 0;
    } catch (error) {
      if (error instanceof LaunchAgentError) {
        io.stderr(
          `${ui.errorBlock(error.message, {
            reason: error.reason,
            nextStep: error.nextStep,
          })}\n`,
        );
        return 1;
      }
      io.stderr(
        `${ui.errorBlock(`Service ${action} failed`, {
          reason: sanitizeErrorReason(error),
          nextStep: { label: 'Check service:', command: 'wivyn service status' },
        })}\n`,
      );
      return 1;
    }
  }
}
