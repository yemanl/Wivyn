/**
 * Architectural terminal UI primitives for the `wivyn` CLI.
 * Color tokens are derived directly from `apps/macos/Wivyn/Theme.swift` (OKLCH -> sRGB):
 * - wisteria     (Palette.wisteria dark: 0.660, 0.090, 295) -> rgb(150, 135, 196) / #9687c4
 * - wisteriaDeep (Palette.mist dark:     0.600, 0.180, 293) -> rgb(135, 101, 224) / #8765e0
 * - moss         (Palette.moss dark:     0.680, 0.064, 160) -> rgb(117, 165, 139) / #75a58b
 * - fog          (Palette.fog dark:      0.680, 0.048, 275) -> rgb(143, 150, 183) / #8f96b7
 * - rose         (Palette.rose dark:     0.675, 0.100, 10)  -> rgb(204, 124, 137) / #cc7c89
 * - muted        (Palette.ink3 dark:     0.558, 0.021, 300) -> rgb(118, 113, 127) / #76717f
 */

export type ColorLevel = 'none' | 'basic' | '256' | 'truecolor';

export type PaletteToken = {
  readonly rgb: readonly [number, number, number];
  readonly hex: string;
  readonly ansi256: number;
  readonly ansi16: number;
};

export const WIVYN_PALETTE = {
  wisteria: { rgb: [150, 135, 196] as const, hex: '#9687c4', ansi256: 140, ansi16: 35 },
  wisteriaDeep: { rgb: [135, 101, 224] as const, hex: '#8765e0', ansi256: 141, ansi16: 95 },
  moss: { rgb: [117, 165, 139] as const, hex: '#75a58b', ansi256: 108, ansi16: 32 },
  fog: { rgb: [143, 150, 183] as const, hex: '#8f96b7', ansi256: 103, ansi16: 36 },
  rose: { rgb: [204, 124, 137] as const, hex: '#cc7c89', ansi256: 174, ansi16: 31 },
  muted: { rgb: [118, 113, 127] as const, hex: '#76717f', ansi256: 244, ansi16: 90 },
} as const satisfies Record<string, PaletteToken>;

const TRUECOLOR_PROGRAMS = new Set([
  'iTerm.app',
  'WezTerm',
  'Ghostty',
  'Hyper',
  'WarpTerminal',
  'vscode',
  'Alacritty',
  'kitty',
]);

export function detectColorLevel(options: {
  readonly isTTY?: boolean | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
}): ColorLevel {
  const env = options.env ?? process.env;
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return 'none';
  if (env.TERM === 'dumb') return 'none';

  const force = env.FORCE_COLOR?.trim().toLowerCase();
  if (force !== undefined) {
    if (force === '0' || force === 'false') return 'none';
    if (force === '3') return 'truecolor';
    if (force === '2') return '256';
    if (force === '1' || force === 'true' || force === '') {
      return inferDepthFromEnv(env);
    }
  }

  if (!options.isTTY) return 'none';
  return inferDepthFromEnv(env);
}

function inferDepthFromEnv(env: NodeJS.ProcessEnv): Exclude<ColorLevel, 'none'> {
  const colorterm = env.COLORTERM ?? '';
  if (/truecolor|24bit/i.test(colorterm)) return 'truecolor';
  if (env.TERM_PROGRAM && TRUECOLOR_PROGRAMS.has(env.TERM_PROGRAM)) return 'truecolor';
  const term = env.TERM ?? '';
  if (term.includes('256color') || env.TERM_PROGRAM === 'Apple_Terminal') return '256';
  return 'basic';
}

export function stripAnsi(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional ANSI CSI escape stripping
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

export function createTerminalUi(level: ColorLevel) {
  const fg = (token: PaletteToken, text: string, bold = false): string => {
    if (level === 'none') return text;
    const prefix = bold ? '\x1b[1m' : '';
    if (level === 'truecolor') {
      const [r, g, b] = token.rgb;
      return `${prefix}\x1b[38;2;${r};${g};${b}m${text}\x1b[0m`;
    }
    if (level === '256') {
      return `${prefix}\x1b[38;5;${token.ansi256}m${text}\x1b[0m`;
    }
    return `${prefix}\x1b[${token.ansi16}m${text}\x1b[0m`;
  };

  const bold = (text: string): string => (level === 'none' ? text : `\x1b[1m${text}\x1b[0m`);
  const wisteria = (text: string, isBold = false) => fg(WIVYN_PALETTE.wisteria, text, isBold);
  const accent = (text: string, isBold = false) => fg(WIVYN_PALETTE.wisteriaDeep, text, isBold);
  const ok = (text: string, isBold = false) => fg(WIVYN_PALETTE.moss, text, isBold);
  const warn = (text: string, isBold = false) => fg(WIVYN_PALETTE.fog, text, isBold);
  const error = (text: string, isBold = false) => fg(WIVYN_PALETTE.rose, text, isBold);
  const muted = (text: string) => fg(WIVYN_PALETTE.muted, text, false);

  const dot = (state: 'running' | 'stopped' | 'accent' | 'warn' | 'error'): string => {
    switch (state) {
      case 'running':
        return ok('●');
      case 'stopped':
        return muted('○');
      case 'accent':
        return accent('◆');
      case 'warn':
        return warn('▲');
      case 'error':
        return error('×');
    }
  };

  const header = (brand: string, meta?: string): string => {
    const title = wisteria(brand, true);
    return meta ? `${title}  ${muted(meta)}` : title;
  };

  const section = (title: string): string => `  ${wisteria(title)}`;

  const keyValues = (
    rows: ReadonlyArray<readonly [string, string]>,
    indent = '    ',
    minWidth = 0,
  ): string[] => {
    const width = rows.reduce((max, [key]) => Math.max(max, key.length), minWidth);
    return rows.map(([key, value]) => `${indent}${muted(key.padEnd(width))}  ${value}`);
  };

  const commandRows = (
    rows: ReadonlyArray<readonly [string, string]>,
    indent = '  ',
  ): string[] => {
    const width = rows.reduce((max, [cmd]) => Math.max(max, cmd.length), 0);
    return rows.map(([cmd, desc]) => `${indent}${wisteria(cmd.padEnd(width))}  ${desc}`);
  };

  const hint = (label: string, command: string): string =>
    `  ${muted(label)}  ${wisteria(command)}`;

  const errorBlock = (
    message: string,
    options?:
      | { readonly label: string; readonly command: string }
      | {
          readonly reason?: string | undefined;
          readonly nextStep?: { readonly label: string; readonly command: string } | undefined;
        },
  ): string => {
    const lines = [`${dot('error')} ${error(message)}`];
    if (options) {
      if ('command' in options) {
        lines.push(hint(options.label, options.command));
      } else {
        const width =
          options.reason && options.nextStep
            ? Math.max('Reason:'.length, options.nextStep.label.length)
            : 0;
        if (options.reason) {
          lines.push(`  ${muted('Reason:'.padEnd(width))}  ${options.reason}`);
        }
        if (options.nextStep) {
          lines.push(hint(options.nextStep.label.padEnd(width), options.nextStep.command));
        }
      }
    }
    return lines.join('\n');
  };

  return {
    level,
    bold,
    wisteria,
    accent,
    ok,
    warn,
    error,
    muted,
    dot,
    header,
    section,
    keyValues,
    commandRows,
    hint,
    errorBlock,
  };
}

export type TerminalUi = ReturnType<typeof createTerminalUi>;
