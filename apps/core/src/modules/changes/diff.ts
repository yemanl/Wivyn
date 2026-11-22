/**
 * Pure TypeScript, zero-dependency numbered diff generator.
 *
 * Outputs lines compatible with `DiffLine.parse` in WivynKit:
 * - `+12 text` for added lines (new-file 1-based line number)
 * - `-12 text` for removed lines (old-file 1-based line number)
 * - ` 12 text` for context lines (new-file 1-based line number)
 * - `   ...`   for gaps between hunks
 */

export const DIFF_LIMITS = {
  contextLines: 3,
  maxLines: 800,
  maxBytes: 128 * 1024,
} as const;

const MAX_LCS_CELLS = 4_000_000;

export type NumberedDiffResult = {
  diff: string;
  truncated: boolean;
};

export type NumberedDiffOptions = {
  contextLines?: number;
  maxLines?: number;
  maxBytes?: number;
};

type DiffOp =
  | { kind: 'equal'; oldLine: number; newLine: number; text: string }
  | { kind: 'remove'; oldLine: number; text: string }
  | { kind: 'add'; newLine: number; text: string };

/** Returns true if the buffer appears to be binary (contains a NUL byte in the first 8 KiB). */
export function isBinaryBuffer(bytes: Buffer): boolean {
  const limit = Math.min(bytes.byteLength, 8192);
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

function splitTextLines(text: string | null): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

function computeOps(oldLines: readonly string[], newLines: readonly string[]): DiffOp[] {
  const ops: DiffOp[] = [];

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  for (let i = 0; i < prefix; i++) {
    ops.push({ kind: 'equal', oldLine: i + 1, newLine: i + 1, text: oldLines[i]! });
  }

  const oldMidEnd = oldLines.length - suffix;
  const newMidEnd = newLines.length - suffix;
  const m = oldMidEnd - prefix;
  const n = newMidEnd - prefix;

  if (m === 0 && n > 0) {
    for (let j = 0; j < n; j++) {
      ops.push({ kind: 'add', newLine: prefix + j + 1, text: newLines[prefix + j]! });
    }
  } else if (n === 0 && m > 0) {
    for (let i = 0; i < m; i++) {
      ops.push({ kind: 'remove', oldLine: prefix + i + 1, text: oldLines[prefix + i]! });
    }
  } else if (m > 0 && n > 0) {
    if (m * n <= MAX_LCS_CELLS) {
      const stride = n + 1;
      const dp = new Uint32Array((m + 1) * stride);
      for (let i = m - 1; i >= 0; i--) {
        const row = i * stride;
        const nextRow = (i + 1) * stride;
        const oldLine = oldLines[prefix + i]!;
        for (let j = n - 1; j >= 0; j--) {
          if (oldLine === newLines[prefix + j]!) {
            dp[row + j] = dp[nextRow + j + 1]! + 1;
          } else {
            const down = dp[nextRow + j]!;
            const right = dp[row + j + 1]!;
            dp[row + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        if (oldLines[prefix + i] === newLines[prefix + j]) {
          ops.push({
            kind: 'equal',
            oldLine: prefix + i + 1,
            newLine: prefix + j + 1,
            text: oldLines[prefix + i]!,
          });
          i++;
          j++;
        } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + (j + 1)]!) {
          ops.push({ kind: 'remove', oldLine: prefix + i + 1, text: oldLines[prefix + i]! });
          i++;
        } else {
          ops.push({ kind: 'add', newLine: prefix + j + 1, text: newLines[prefix + j]! });
          j++;
        }
      }
      while (i < m) {
        ops.push({ kind: 'remove', oldLine: prefix + i + 1, text: oldLines[prefix + i]! });
        i++;
      }
      while (j < n) {
        ops.push({ kind: 'add', newLine: prefix + j + 1, text: newLines[prefix + j]! });
        j++;
      }
    } else {
      // Fallback for very large divergent regions: emit removals then additions.
      for (let i = 0; i < m; i++) {
        ops.push({ kind: 'remove', oldLine: prefix + i + 1, text: oldLines[prefix + i]! });
      }
      for (let j = 0; j < n; j++) {
        ops.push({ kind: 'add', newLine: prefix + j + 1, text: newLines[prefix + j]! });
      }
    }
  }

  for (let k = 0; k < suffix; k++) {
    const oldIdx = oldMidEnd + k;
    const newIdx = newMidEnd + k;
    ops.push({ kind: 'equal', oldLine: oldIdx + 1, newLine: newIdx + 1, text: oldLines[oldIdx]! });
  }

  return ops;
}

function formatOp(op: DiffOp): string {
  switch (op.kind) {
    case 'add':
      return `+${op.newLine} ${op.text}`;
    case 'remove':
      return `-${op.oldLine} ${op.text}`;
    case 'equal':
      return ` ${op.newLine} ${op.text}`;
  }
}

/**
 * Generates a numbered diff with context hunks and size/line caps.
 * Pass `before: null` for newly created files and `after: null` for deleted files.
 */
export function generateNumberedDiff(
  before: string | null,
  after: string | null,
  options: NumberedDiffOptions = {},
): NumberedDiffResult {
  const contextLines = options.contextLines ?? DIFF_LIMITS.contextLines;
  const maxLines = options.maxLines ?? DIFF_LIMITS.maxLines;
  const maxBytes = options.maxBytes ?? DIFF_LIMITS.maxBytes;

  const oldLines = splitTextLines(before);
  const newLines = splitTextLines(after);

  if (oldLines.length === 0 && newLines.length === 0) {
    return { diff: '', truncated: false };
  }

  const ops = computeOps(oldLines, newLines);

  // Find ranges of ops to display (each change expanded by `contextLines`).
  const ranges: { start: number; end: number }[] = [];
  for (let idx = 0; idx < ops.length; idx++) {
    if (ops[idx]!.kind === 'equal') continue;
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    const last = ranges.at(-1);
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
    } else {
      ranges.push({ start, end });
    }
  }

  if (ranges.length === 0) {
    return { diff: '', truncated: false };
  }

  const output: string[] = [];
  let usedBytes = 0;
  let truncated = false;

  const pushLine = (line: string): boolean => {
    if (output.length >= maxLines) {
      truncated = true;
      return false;
    }
    const lineBytes = Buffer.byteLength(line, 'utf8') + (output.length > 0 ? 1 : 0);
    if (usedBytes + lineBytes > maxBytes) {
      truncated = true;
      return false;
    }
    output.push(line);
    usedBytes += lineBytes;
    return true;
  };

  for (let r = 0; r < ranges.length; r++) {
    if (r > 0) {
      if (!pushLine('   ...')) break;
    }
    const { start, end } = ranges[r]!;
    for (let idx = start; idx <= end; idx++) {
      if (!pushLine(formatOp(ops[idx]!))) {
        return { diff: output.join('\n'), truncated: true };
      }
    }
  }

  return { diff: output.join('\n'), truncated };
}
