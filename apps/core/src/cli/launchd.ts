import { execFile as execFileCb } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import type { CliPaths } from './paths.js';

const execFile = promisify(execFileCb);

export type LaunchctlRunner = (args: readonly string[]) => Promise<{
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}>;

export type ServiceDeps = {
  readonly platform?: NodeJS.Platform | undefined;
  readonly uid?: number | undefined;
  readonly runLaunchctl?: LaunchctlRunner | undefined;
};

export type LaunchAgentPlistOptions = {
  readonly label: string;
  readonly nodePath: string;
  readonly cliScriptPath: string;
  readonly channel: string;
  readonly userHome: string;
  readonly home: string;
  readonly dataDirectory: string;
  readonly logFile: string;
  readonly pathEnv?: string | undefined;
};

const defaultLaunchctl: LaunchctlRunner = async args => {
  try {
    const { stdout, stderr } = await execFile('launchctl', [...args], {
      timeout: 15_000,
      maxBuffer: 1024 * 1024,
    });
    return { code: 0, stdout: String(stdout), stderr: String(stderr) };
  } catch (error) {
    const err = error as { code?: unknown; stdout?: unknown; stderr?: unknown; message?: unknown };
    return {
      code: typeof err.code === 'number' ? err.code : 1,
      stdout: typeof err.stdout === 'string' ? err.stdout : '',
      stderr: typeof err.stderr === 'string' ? err.stderr : String(err.message ?? ''),
    };
  }
};

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function buildSafePathEnv(nodePath: string, currentPath?: string): string {
  const nodeBin = dirname(nodePath);
  const baseParts = [
    nodeBin,
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ];
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const part of [...baseParts, ...(currentPath ? currentPath.split(':') : [])]) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    merged.push(trimmed);
  }
  return merged.join(':');
}

/**
 * Generates a macOS LaunchAgent `.plist` for Wivyn Core (`start --foreground`).
 * Only includes non-secret runtime environment variables (`HOME`, `PATH`, `WIVYN_CHANNEL`,
 * `WIVYN_HOME`, `WIVYN_DATA_DIRECTORY`) — never copies provider keys or arbitrary env secrets.
 */
export function generateLaunchAgentPlist(options: LaunchAgentPlistOptions): string {
  const envEntries: ReadonlyArray<readonly [string, string]> = [
    ['HOME', options.userHome],
    ['PATH', buildSafePathEnv(options.nodePath, options.pathEnv)],
    ['WIVYN_CHANNEL', options.channel],
    ['WIVYN_HOME', options.home],
    ['WIVYN_DATA_DIRECTORY', options.dataDirectory],
  ];

  const envXml = envEntries
    .map(
      ([key, value]) =>
        `    <key>${escapeXml(key)}</key>\n    <string>${escapeXml(value)}</string>`,
    )
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${escapeXml(options.label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    `    <string>${escapeXml(options.nodePath)}</string>`,
    `    <string>${escapeXml(options.cliScriptPath)}</string>`,
    '    <string>start</string>',
    '    <string>--foreground</string>',
    '  </array>',
    '  <key>WorkingDirectory</key>',
    `  <string>${escapeXml(options.home)}</string>`,
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <dict>',
    '    <key>SuccessfulExit</key>',
    '    <false/>',
    '  </dict>',
    '  <key>StandardOutPath</key>',
    `  <string>${escapeXml(options.logFile)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${escapeXml(options.logFile)}</string>`,
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    envXml,
    '  </dict>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

function guiDomain(uid?: number): string {
  const effectiveUid = uid ?? (typeof process.getuid === 'function' ? process.getuid() : 501);
  return `gui/${effectiveUid}`;
}

async function fileExists(filePath: string): Promise<boolean> {
  return stat(filePath)
    .then(info => info.isFile())
    .catch(() => false);
}

export class LaunchAgentError extends Error {
  readonly code: 'unsupported_platform' | 'launchctl_failed' | 'plist_write_failed';
  readonly reason: string;
  readonly nextStep?: { readonly label: string; readonly command: string } | undefined;

  constructor(
    code: 'unsupported_platform' | 'launchctl_failed' | 'plist_write_failed',
    message: string,
    reason: string,
    nextStep?: { readonly label: string; readonly command: string },
  ) {
    super(message);
    this.name = 'LaunchAgentError';
    this.code = code;
    this.reason = reason;
    this.nextStep = nextStep;
  }
}

export async function installLaunchAgent(
  paths: CliPaths,
  options: {
    readonly nodePath: string;
    readonly cliScriptPath: string;
    readonly pathEnv?: string | undefined;
    readonly deps?: ServiceDeps | undefined;
  },
): Promise<{ readonly label: string; readonly plistPath: string }> {
  const platform = options.deps?.platform ?? process.platform;
  if (platform !== 'darwin') {
    throw new LaunchAgentError(
      'unsupported_platform',
      'LaunchAgent service management is only supported on macOS (darwin).',
      `current platform is "${platform}"`,
      { label: 'Run daemon directly:', command: 'wivyn start' },
    );
  }
  const runLaunchctl = options.deps?.runLaunchctl ?? defaultLaunchctl;
  const domain = guiDomain(options.deps?.uid);

  await mkdir(paths.logDir, { recursive: true, mode: 0o700 });
  await mkdir(dirname(paths.launchAgentPlist), { recursive: true, mode: 0o755 });

  const plistContent = generateLaunchAgentPlist({
    label: paths.launchAgentLabel,
    nodePath: options.nodePath,
    cliScriptPath: options.cliScriptPath,
    channel: paths.channel,
    userHome: paths.userHome,
    home: paths.home,
    dataDirectory: paths.dataDirectory,
    logFile: paths.logFile,
    pathEnv: options.pathEnv,
  });

  // Unload any previous registration before replacing the plist atomically.
  await runLaunchctl(['bootout', `${domain}/${paths.launchAgentLabel}`]);

  const tempPath = `${paths.launchAgentPlist}.tmp.${randomUUID()}`;
  try {
    await writeFile(tempPath, plistContent, { mode: 0o644 });
    await rename(tempPath, paths.launchAgentPlist);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    const reason = error instanceof Error ? error.message : String(error);
    throw new LaunchAgentError(
      'plist_write_failed',
      `Failed to write LaunchAgent plist at ${paths.launchAgentPlist}`,
      reason,
      { label: 'Check directory permissions:', command: `ls -ld "${dirname(paths.launchAgentPlist)}"` },
    );
  }

  const boot = await runLaunchctl(['bootstrap', domain, paths.launchAgentPlist]);
  if (boot.code !== 0) {
    const fallback = await runLaunchctl(['load', '-w', paths.launchAgentPlist]);
    if (fallback.code !== 0) {
      const detail = (boot.stderr || fallback.stderr).trim().split('\n')[0] || `launchctl exited with code ${fallback.code}`;
      throw new LaunchAgentError(
        'launchctl_failed',
        `Failed to load LaunchAgent (${paths.launchAgentLabel})`,
        `${detail} (plist written to ${paths.launchAgentPlist})`,
        { label: 'Inspect service:', command: `launchctl print ${domain}/${paths.launchAgentLabel}` },
      );
    }
  }

  return { label: paths.launchAgentLabel, plistPath: paths.launchAgentPlist };
}

export async function uninstallLaunchAgent(
  paths: CliPaths,
  deps: ServiceDeps = {},
): Promise<{ readonly label: string; readonly plistPath: string; readonly removed: boolean }> {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'darwin') {
    throw new LaunchAgentError(
      'unsupported_platform',
      'LaunchAgent service management is only supported on macOS (darwin).',
      `current platform is "${platform}"`,
      { label: 'Stop daemon directly:', command: 'wivyn stop' },
    );
  }
  const runLaunchctl = deps.runLaunchctl ?? defaultLaunchctl;
  const domain = guiDomain(deps.uid);

  const bootout = await runLaunchctl(['bootout', `${domain}/${paths.launchAgentLabel}`]);
  if (bootout.code !== 0 && (await fileExists(paths.launchAgentPlist))) {
    await runLaunchctl(['unload', '-w', paths.launchAgentPlist]);
  }

  const existed = await fileExists(paths.launchAgentPlist);
  if (existed) {
    await unlink(paths.launchAgentPlist).catch(() => {});
  }

  return { label: paths.launchAgentLabel, plistPath: paths.launchAgentPlist, removed: existed };
}

export type LaunchAgentStatus = {
  readonly supported: boolean;
  readonly label: string;
  readonly plistPath: string;
  readonly installed: boolean;
  readonly loaded: boolean;
  readonly pid: number | null;
};

export async function getLaunchAgentStatus(
  paths: CliPaths,
  deps: ServiceDeps = {},
): Promise<LaunchAgentStatus> {
  const platform = deps.platform ?? process.platform;
  const installed = await fileExists(paths.launchAgentPlist);
  if (platform !== 'darwin') {
    return {
      supported: false,
      label: paths.launchAgentLabel,
      plistPath: paths.launchAgentPlist,
      installed,
      loaded: false,
      pid: null,
    };
  }

  const runLaunchctl = deps.runLaunchctl ?? defaultLaunchctl;
  const domain = guiDomain(deps.uid);
  const res = await runLaunchctl(['print', `${domain}/${paths.launchAgentLabel}`]);
  if (res.code !== 0) {
    return {
      supported: true,
      label: paths.launchAgentLabel,
      plistPath: paths.launchAgentPlist,
      installed,
      loaded: false,
      pid: null,
    };
  }

  const pidMatch = /\bpid\s*=\s*(\d+)/.exec(res.stdout);
  const parsedPid = pidMatch?.[1] ? Number.parseInt(pidMatch[1], 10) : null;
  return {
    supported: true,
    label: paths.launchAgentLabel,
    plistPath: paths.launchAgentPlist,
    installed,
    loaded: true,
    pid: parsedPid && Number.isSafeInteger(parsedPid) && parsedPid > 0 ? parsedPid : null,
  };
}
