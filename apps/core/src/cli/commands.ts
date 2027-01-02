import { spawn, type SpawnOptions } from 'node:child_process';
import { closeSync, openSync, watch } from 'node:fs';
import { mkdir, open, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { startCore } from '../runtime/serve.js';
import {
  getLaunchAgentStatus,
  installLaunchAgent,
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
import { createTerminalUi, detectColorLevel, type ColorLevel } from './ui.js';

export const CLI_VERSION = '0.3.3';
const DEFAULT_LOG_LINES = 50;
const STARTUP_WAIT_MS = 4_000;
const STARTUP_POLL_MS = 50;

export type ParsedCommand =
  | { readonly kind: 'help' }
  | { readonly kind: 'version' }
  | { readonly kind: 'start'; readonly foreground: boolean }
  | { readonly kind: 'stop'; readonly timeoutMs?: number | undefined }
  | { readonly kind: 'restart'; readonly timeoutMs?: number | undefined }
  | { readonly kind: 'status'; readonly json: boolean }
  | { readonly kind: 'logs'; readonly follow: boolean; readonly lines: number }
  | { readonly kind: 'service'; readonly action: 'install' | 'uninstall' | 'status'; readonly json: boolean };

export type ParseResult =
  | { readonly ok: true; readonly command: ParsedCommand }
  | { readonly ok: false; readonly error: string };

function parsePositiveInt(raw: string, flag: string): number | string {
  if (!/^\d+$/.test(raw)) return `${flag} expects a positive integer, got "${raw}".`;
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value <= 0) {
    return `${flag} expects a positive integer, got "${raw}".`;
  }
  return value;
}

export function parseCliArgs(argv: readonly string[]): ParseResult {
  const args = [...argv];
  if (args.length === 0) return { ok: true, command: { kind: 'help' } };

  const first = args[0]!;
  if (first === '-h' || first === '--help' || first === 'help') {
    return { ok: true, command: { kind: 'help' } };
  }
  if (first === '-v' || first === '--version') {
    return { ok: true, command: { kind: 'version' } };
  }

  const rest = args.slice(1);

  switch (first) {
    case 'start': {
      let foreground = false;
      for (const arg of rest) {
        if (arg === '--foreground' || arg === '-f') foreground = true;
        else if (arg === '-h' || arg === '--help') return { ok: true, command: { kind: 'help' } };
        else return { ok: false, error: `Unknown flag for \`start\`: ${arg}` };
      }
      return { ok: true, command: { kind: 'start', foreground } };
    }

    case 'stop':
    case 'restart': {
      let timeoutMs: number | undefined;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        if (arg === '-h' || arg === '--help') return { ok: true, command: { kind: 'help' } };
        if (arg === '--timeout') {
          const next = rest[++i];
          if (!next) return { ok: false, error: '`--timeout` requires a value in milliseconds.' };
          const parsed = parsePositiveInt(next, '--timeout');
          if (typeof parsed === 'string') return { ok: false, error: parsed };
          timeoutMs = parsed;
          continue;
        }
        if (arg.startsWith('--timeout=')) {
          const parsed = parsePositiveInt(arg.slice('--timeout='.length), '--timeout');
          if (typeof parsed === 'string') return { ok: false, error: parsed };
          timeoutMs = parsed;
          continue;
        }
        return { ok: false, error: `Unknown flag for \`${first}\`: ${arg}` };
      }
      return { ok: true, command: { kind: first, timeoutMs } };
    }

    case 'status': {
      let json = false;
      for (const arg of rest) {
        if (arg === '--json') json = true;
        else if (arg === '-h' || arg === '--help') return { ok: true, command: { kind: 'help' } };
        else return { ok: false, error: `Unknown flag for \`status\`: ${arg}` };
      }
      return { ok: true, command: { kind: 'status', json } };
    }

    case 'logs': {
      let follow = false;
      let lines = DEFAULT_LOG_LINES;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        if (arg === '-h' || arg === '--help') return { ok: true, command: { kind: 'help' } };
        if (arg === '-f' || arg === '--follow') {
          follow = true;
          continue;
        }
        if (arg === '-n' || arg === '--lines') {
          const next = rest[++i];
          if (!next) return { ok: false, error: `\`${arg}\` requires a line count.` };
          const parsed = parsePositiveInt(next, arg);
          if (typeof parsed === 'string') return { ok: false, error: parsed };
          lines = parsed;
          continue;
        }
        if (arg.startsWith('--lines=')) {
          const parsed = parsePositiveInt(arg.slice('--lines='.length), '--lines');
          if (typeof parsed === 'string') return { ok: false, error: parsed };
          lines = parsed;
          continue;
        }
        if (/^-n\d+$/.test(arg)) {
          const parsed = parsePositiveInt(arg.slice(2), '-n');
          if (typeof parsed === 'string') return { ok: false, error: parsed };
          lines = parsed;
          continue;
        }
        return { ok: false, error: `Unknown flag for \`logs\`: ${arg}` };
      }
      return { ok: true, command: { kind: 'logs', follow, lines } };
    }

    case 'service': {
      const action = rest[0];
      if (!action || action === '-h' || action === '--help') {
        return { ok: true, command: { kind: 'help' } };
      }
      if (action !== 'install' && action !== 'uninstall' && action !== 'status') {
        return {
          ok: false,
          error: `Unknown \`service\` subcommand: "${action}". Expected install, uninstall, or status.`,
        };
      }
      let json = false;
      for (const arg of rest.slice(1)) {
        if (arg === '--json' && action === 'status') json = true;
        else if (arg === '-h' || arg === '--help') return { ok: true, command: { kind: 'help' } };
        else return { ok: false, error: `Unknown flag for \`service ${action}\`: ${arg}` };
      }
      return { ok: true, command: { kind: 'service', action, json } };
    }

    default:
      return { ok: false, error: `Unknown command: "${first}".` };
  }
}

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
    lines.push(
      `  ${ui.dot('accent')} ${ui.wisteria('Active (external lock)', true)}  ${ui.muted(`pid ${params.externalLockPid}`)}`,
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
  const modelsText = !config.models.configured
    ? ui.muted('not configured')
    : [
        config.models.defaultModel ? `default ${config.models.defaultModel}` : 'no default model',
        modelsCount,
      ].join(' · ');

  const mcpText =
    config.mcp.serverNames.length > 0
      ? `${config.mcp.serverNames.length} server${config.mcp.serverNames.length === 1 ? '' : 's'} (${config.mcp.serverNames.join(', ')})`
      : ui.muted('none');

  const webText = config.web.provider ?? ui.muted('not configured');
  const telegramText = config.telegram.configured
    ? config.telegram.paired
      ? 'configured (paired)'
      : 'configured (unpaired)'
    : ui.muted('not configured');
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
        ['Skills', skillsText],
        ['Extensions', extText],
      ],
      '    ',
      10,
    ),
  );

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

async function readTailLines(filePath: string, lineCount: number): Promise<string[] | null> {
  const raw = await readFile(filePath, 'utf8').catch(() => null);
  if (raw === null) return null;
  if (!raw) return [];
  const all = raw.replace(/\r\n/g, '\n').split('\n');
  if (all.at(-1) === '') all.pop();
  return all.slice(-lineCount);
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
      `${ui.errorBlock(parsed.error, { label: 'Usage:', command: 'wivyn --help' })}\n`,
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
    const msg = error instanceof Error ? error.message : String(error);
    io.stderr(`${ui.errorBlock(`Invalid runtime configuration: ${msg}`)}\n`);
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
  return await handleService(command.action, command.json);

  async function handleStart(foreground: boolean): Promise<number> {
    const existing = await readPidRecord(paths.pidFile);
    if (existing) {
      if (await isRecordAlive(existing, deps.processControl)) {
        io.stdout(
          `${ui.dot('running')} ${ui.ok('Already running')}  ${ui.muted(`pid ${existing.pid}`)}\n` +
            `${ui.hint('Status:', 'wivyn status')}\n`,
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
        `${ui.errorBlock(
          `Wivyn Core is already running under another launcher (pid ${externalLock.pid}).`,
          { label: 'Inspect:', command: 'wivyn status' },
        )}\n`,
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
      return await runner(paths);
    }

    await mkdir(paths.home, { recursive: true, mode: 0o700 });
    const spawner = deps.spawnDaemon ?? defaultSpawnDaemon;
    let spawnedPid: number;
    try {
      const spawned = await spawner({ nodePath, cliScriptPath, paths, env });
      spawnedPid = spawned.pid;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      io.stderr(`${ui.errorBlock(`Failed to start Wivyn Core: ${msg}`)}\n`);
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
      const tail = await readTailLines(paths.logFile, 10);
      const lines = [
        ui.errorBlock('Wivyn Core exited during startup.', {
          label: 'Inspect logs:',
          command: 'wivyn logs',
        }),
      ];
      if (tail && tail.length > 0) {
        lines.push('', ...tail.map(line => `  ${ui.muted(line)}`));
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
        io.stdout(`${ui.dot('stopped')} ${ui.muted('Wivyn Core is not running.')}\n`);
        return 0;
      }
      if (outcome.status === 'stale_cleaned') {
        io.stdout(
          `${ui.dot('stopped')} ${ui.muted(`Removed stale PID file (pid ${outcome.pid} was not running).`)}\n`,
        );
        return 0;
      }
      const mode = outcome.forced ? ui.warn('forced SIGKILL') : ui.muted('graceful SIGTERM');
      io.stdout(
        `${ui.dot('stopped')} Stopped Wivyn Core  ${ui.muted(`pid ${outcome.pid}`)} · ${mode}\n`,
      );
      return 0;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      io.stderr(`${ui.errorBlock(`Failed to stop Wivyn Core: ${msg}`)}\n`);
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
    if (!running) {
      const lockOwner =
        (await readActiveLockOwner(paths.home, 'home.lock', deps.processControl)) ??
        (await readActiveLockOwner(paths.dataDirectory, 'engine.lock', deps.processControl));
      externalLockPid = lockOwner?.pid ?? null;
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
        { paths, running, pid, stalePid, externalLockPid, config, service },
        colorLevel,
      ),
    );
    return 0;
  }

  async function handleLogs(follow: boolean, lineCount: number): Promise<number> {
    if (follow) {
      return await followLogFile(paths.logFile, lineCount, text => io.stdout(text));
    }
    const lines = await readTailLines(paths.logFile, lineCount);
    if (lines === null) {
      io.stdout(
        `${ui.dot('stopped')} ${ui.muted(`No log file found at ${short(paths.logFile)}.`)}\n` +
          `${ui.hint('Start Core:', 'wivyn start')}\n`,
      );
      return 0;
    }
    if (lines.length === 0) {
      io.stdout(`${ui.muted(`Log file ${short(paths.logFile)} is empty.`)}\n`);
      return 0;
    }
    io.stdout(`${lines.join('\n')}\n`);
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
        `  ${status.loaded ? ui.dot('running') : ui.dot('stopped')} ${stateText}`,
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
        lines.push('', ui.hint('Install service:', 'wivyn service install'));
      }
      lines.push('');
      io.stdout(lines.join('\n'));
      return 0;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      io.stderr(`${ui.errorBlock(msg)}\n`);
      return 1;
    }
  }
}
