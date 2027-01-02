export const DEFAULT_LOG_LINES = 50;

export const COMMAND_USAGE = {
  root: 'wivyn --help',
  start: 'wivyn start [--foreground]',
  stop: 'wivyn stop [--timeout ms]',
  restart: 'wivyn restart [--timeout ms]',
  status: 'wivyn status [--json]',
  logs: 'wivyn logs [-f] [-n N]',
  service: 'wivyn service <install | uninstall | status>',
  'service install': 'wivyn service install',
  'service uninstall': 'wivyn service uninstall',
  'service status': 'wivyn service status [--json]',
} as const;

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
  | {
      readonly ok: false;
      readonly error: string;
      readonly reason?: string | undefined;
      readonly usage?: string | undefined;
    };

function parsePositiveInt(
  raw: string,
  flag: string,
  usage: string,
): number | { readonly ok: false; readonly error: string; readonly reason: string; readonly usage: string } {
  if (!/^\d+$/.test(raw)) {
    return {
      ok: false,
      error: `Invalid value for \`${flag}\`: "${raw}"`,
      reason: 'expected a positive integer',
      usage,
    };
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value <= 0) {
    return {
      ok: false,
      error: `Invalid value for \`${flag}\`: "${raw}"`,
      reason: 'expected a positive integer greater than 0',
      usage,
    };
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
        else {
          return {
            ok: false,
            error: `Unknown flag for \`start\`: ${arg}`,
            reason: 'supported flags are --foreground (-f)',
            usage: COMMAND_USAGE.start,
          };
        }
      }
      return { ok: true, command: { kind: 'start', foreground } };
    }

    case 'stop':
    case 'restart': {
      const usage = COMMAND_USAGE[first];
      let timeoutMs: number | undefined;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        if (arg === '-h' || arg === '--help') return { ok: true, command: { kind: 'help' } };
        if (arg === '--timeout') {
          const next = rest[++i];
          if (!next) {
            return {
              ok: false,
              error: 'Missing value for `--timeout`',
              reason: 'expected a timeout in milliseconds (e.g. --timeout 5000)',
              usage,
            };
          }
          const parsed = parsePositiveInt(next, '--timeout', usage);
          if (typeof parsed !== 'number') return parsed;
          timeoutMs = parsed;
          continue;
        }
        if (arg.startsWith('--timeout=')) {
          const parsed = parsePositiveInt(arg.slice('--timeout='.length), '--timeout', usage);
          if (typeof parsed !== 'number') return parsed;
          timeoutMs = parsed;
          continue;
        }
        return {
          ok: false,
          error: `Unknown flag for \`${first}\`: ${arg}`,
          reason: 'supported flag is --timeout <ms>',
          usage,
        };
      }
      return { ok: true, command: { kind: first, timeoutMs } };
    }

    case 'status': {
      let json = false;
      for (const arg of rest) {
        if (arg === '--json') json = true;
        else if (arg === '-h' || arg === '--help') return { ok: true, command: { kind: 'help' } };
        else {
          return {
            ok: false,
            error: `Unknown flag for \`status\`: ${arg}`,
            reason: 'supported flag is --json',
            usage: COMMAND_USAGE.status,
          };
        }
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
          if (!next) {
            return {
              ok: false,
              error: `Missing value for \`${arg}\``,
              reason: 'expected a positive line count (e.g. -n 50)',
              usage: COMMAND_USAGE.logs,
            };
          }
          const parsed = parsePositiveInt(next, arg, COMMAND_USAGE.logs);
          if (typeof parsed !== 'number') return parsed;
          lines = parsed;
          continue;
        }
        if (arg.startsWith('--lines=')) {
          const parsed = parsePositiveInt(arg.slice('--lines='.length), '--lines', COMMAND_USAGE.logs);
          if (typeof parsed !== 'number') return parsed;
          lines = parsed;
          continue;
        }
        if (/^-n\d+$/.test(arg)) {
          const parsed = parsePositiveInt(arg.slice(2), '-n', COMMAND_USAGE.logs);
          if (typeof parsed !== 'number') return parsed;
          lines = parsed;
          continue;
        }
        return {
          ok: false,
          error: `Unknown flag for \`logs\`: ${arg}`,
          reason: 'supported flags are -f/--follow and -n/--lines <N>',
          usage: COMMAND_USAGE.logs,
        };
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
          error: `Unknown \`service\` subcommand: "${action}"`,
          reason: 'expected install, uninstall, or status',
          usage: COMMAND_USAGE.service,
        };
      }
      const usage = COMMAND_USAGE[`service ${action}`];
      let json = false;
      for (const arg of rest.slice(1)) {
        if (arg === '--json' && action === 'status') json = true;
        else if (arg === '-h' || arg === '--help') return { ok: true, command: { kind: 'help' } };
        else {
          return {
            ok: false,
            error: `Unknown flag for \`service ${action}\`: ${arg}`,
            reason: action === 'status' ? 'supported flag is --json' : 'this subcommand accepts no flags',
            usage,
          };
        }
      }
      return { ok: true, command: { kind: 'service', action, json } };
    }

    default:
      return {
        ok: false,
        error: `Unknown command: "${first}"`,
        reason: 'supported commands are start, stop, restart, status, logs, service',
        usage: COMMAND_USAGE.root,
      };
  }
}
