export const DEFAULT_LOG_LINES = 50;
export const FEISHU_CHAT_ID_RE = /^[a-zA-Z0-9_-]{1,100}$/;

export const COMMAND_USAGE = {
  root: 'wivyn --help',
  start: 'wivyn start [--foreground]',
  stop: 'wivyn stop [--timeout ms]',
  restart: 'wivyn restart [--timeout ms]',
  status: 'wivyn status [--json]',
  logs: 'wivyn logs [-f] [-n N]',
  feishu: 'wivyn feishu <pair | status | allow-group | remove-group>',
  'feishu pair': 'wivyn feishu pair [--json]',
  'feishu status': 'wivyn feishu status [--json]',
  'feishu allow-group': 'wivyn feishu allow-group <chat_id> [--json]',
  'feishu remove-group': 'wivyn feishu remove-group <chat_id> [--json]',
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
  | { readonly kind: 'feishu'; readonly action: 'pair'; readonly json: boolean }
  | { readonly kind: 'feishu'; readonly action: 'status'; readonly json: boolean }
  | { readonly kind: 'feishu'; readonly action: 'allow-group'; readonly chatId: string; readonly json: boolean }
  | { readonly kind: 'feishu'; readonly action: 'remove-group'; readonly chatId: string; readonly json: boolean }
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

    case 'feishu': {
      const action = rest[0];
      if (!action || action === '-h' || action === '--help') {
        return { ok: true, command: { kind: 'help' } };
      }
      if (action === 'pair' || action === 'status') {
        const usage = COMMAND_USAGE[`feishu ${action}`];
        let json = false;
        for (const arg of rest.slice(1)) {
          if (arg === '--json') json = true;
          else if (arg === '-h' || arg === '--help') return { ok: true, command: { kind: 'help' } };
          else {
            return {
              ok: false,
              error: `Unknown flag for \`feishu ${action}\`: ${arg}`,
              reason: 'supported flag is --json',
              usage,
            };
          }
        }
        return { ok: true, command: { kind: 'feishu', action, json } };
      }
      if (action === 'allow-group' || action === 'remove-group') {
        const usage = COMMAND_USAGE[`feishu ${action}`];
        let json = false;
        let chatId: string | undefined;
        for (const arg of rest.slice(1)) {
          if (arg === '-h' || arg === '--help') return { ok: true, command: { kind: 'help' } };
          if (arg === '--json') {
            json = true;
            continue;
          }
          if (arg.startsWith('-')) {
            return {
              ok: false,
              error: `Unknown flag for \`feishu ${action}\`: ${arg}`,
              reason: 'supported flag is --json',
              usage,
            };
          }
          if (chatId !== undefined) {
            return {
              ok: false,
              error: `Unexpected extra argument for \`feishu ${action}\`: ${arg}`,
              reason: 'expected a single Feishu group <chat_id>',
              usage,
            };
          }
          chatId = arg;
        }
        if (!chatId) {
          return {
            ok: false,
            error: `Missing required argument for \`feishu ${action}\`: <chat_id>`,
            reason: 'provide a Feishu group chat ID (e.g. oc_...)',
            usage,
          };
        }
        if (!FEISHU_CHAT_ID_RE.test(chatId)) {
          return {
            ok: false,
            error: `Invalid Feishu chat ID: "${chatId}"`,
            reason: 'expected 1-100 ASCII letters, digits, "_" or "-" (e.g. oc_...)',
            usage,
          };
        }
        return { ok: true, command: { kind: 'feishu', action, chatId, json } };
      }
      return {
        ok: false,
        error: `Unknown \`feishu\` subcommand: "${action}"`,
        reason: 'expected pair, status, allow-group, or remove-group',
        usage: COMMAND_USAGE.feishu,
      };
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
        reason: 'supported commands are start, stop, restart, status, logs, feishu, service',
        usage: COMMAND_USAGE.root,
      };
  }
}
