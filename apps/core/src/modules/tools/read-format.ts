import type { ModuleTool } from '../../runtime/module.js';
import {
  clampSurrogateEnd,
  PI_MAX_TOOL_OUTPUT_BYTES,
  PI_MAX_TOOL_OUTPUT_LINES,
} from '../../runtime/tool-output.js';

type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
type JsonObject = { [key: string]: JsonValue };

/**
 * Prefix every line of `text` with its 1-based line number (`12| code`), right-aligned to the widest line number
 * in the slice. Empty text stays empty; a single trailing newline does not produce a phantom blank line.
 */
export function formatNumberedLines(text: string, startLine = 1): string {
  if (!text) return text;
  const start = Number.isFinite(startLine) && startLine >= 1 ? Math.trunc(startLine) : 1;
  const lines = (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
  const width = String(start + lines.length - 1).length;
  return lines.map((line, index) => `${String(start + index).padStart(width)}| ${line}`).join('\n');
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

function formatLimit(bytes: number): string {
  return bytes % 1024 === 0 && bytes >= 1024 ? `${bytes / 1024}KB` : formatSize(bytes);
}

function sliceUtf8Prefix(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || !text) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const rawMid = Math.ceil((low + high) / 2);
    const mid = clampSurrogateEnd(text, rawMid);
    if (mid <= low) {
      const next = rawMid + 1 <= high ? clampSurrogateEnd(text, rawMid + 1) : low;
      if (next > low && Buffer.byteLength(text.slice(0, next), 'utf8') <= maxBytes) {
        low = next;
      }
      break;
    }
    if (Buffer.byteLength(text.slice(0, mid), 'utf8') <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return text.slice(0, low);
}

export type NumberedReadFit = {
  readonly text: string;
  readonly trimmed: boolean;
  readonly returnedLines: number;
  readonly rawLineCount: number;
  readonly singleLineTrimmedBytes?: number | undefined;
};

/**
 * Formats `rawText` with 1-based line numbers while guaranteeing the UTF-8 byte length stays strictly
 * within `maxBytes` (and line count within `maxLines`), preventing Pi Durable's `ToolTask` `boundOutput`
 * from silently re-truncating lines after numbering and breaking `offset=` continuation hints.
 */
export function fitNumberedReadOutput(
  rawText: string,
  startLine = 1,
  maxBytes = PI_MAX_TOOL_OUTPUT_BYTES,
  maxLines = PI_MAX_TOOL_OUTPUT_LINES,
): NumberedReadFit {
  if (!rawText) {
    return { text: '', trimmed: false, returnedLines: 0, rawLineCount: 0 };
  }
  const start = Number.isFinite(startLine) && startLine >= 1 ? Math.trunc(startLine) : 1;
  const rawLines = (rawText.endsWith('\n') ? rawText.slice(0, -1) : rawText).split('\n');
  const formatSlice = (count: number) => {
    const width = String(start + count - 1).length;
    const out: string[] = new Array(count);
    for (let i = 0; i < count; i++) {
      out[i] = `${String(start + i).padStart(width)}| ${rawLines[i]!}`;
    }
    return out.join('\n');
  };

  const fullCount = Math.min(rawLines.length, Math.max(1, maxLines));
  const fullFormatted = formatSlice(fullCount);
  if (fullCount === rawLines.length && Buffer.byteLength(fullFormatted, 'utf8') <= maxBytes) {
    return {
      text: fullFormatted,
      trimmed: false,
      returnedLines: rawLines.length,
      rawLineCount: rawLines.length,
    };
  }

  // Binary search for the largest complete-line prefix that fits within `maxBytes`.
  let low = 0;
  let high = fullCount;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(formatSlice(mid), 'utf8') <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }

  if (low >= 1) {
    return {
      text: formatSlice(low),
      trimmed: true,
      returnedLines: low,
      rawLineCount: rawLines.length,
    };
  }

  // Even line 1 alone exceeded `maxBytes` after adding its `"N| "` prefix: clip line 1 on a clean UTF-8 boundary.
  const prefix = `${start}| `;
  const prefixBytes = Buffer.byteLength(prefix, 'utf8');
  const slicedLine = sliceUtf8Prefix(rawLines[0] ?? '', Math.max(0, maxBytes - prefixBytes));
  const keptBytes = Buffer.byteLength(slicedLine, 'utf8');
  return {
    text: `${prefix}${slicedLine}`,
    trimmed: true,
    returnedLines: 1,
    rawLineCount: rawLines.length,
    singleLineTrimmedBytes: keptBytes,
  };
}

type ToolDiagnostic = {
  readonly severity: 'info' | 'warn' | 'error';
  readonly code?: string;
  readonly message: string;
};

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function inferTotalFileLines(
  startLine: number,
  rawLineCount: number,
  details: unknown,
  diagnostics: readonly ToolDiagnostic[] | undefined,
): number {
  const trunc = isJsonObject(details) && isJsonObject(details.truncation) ? details.truncation : undefined;
  if (typeof trunc?.totalLines === 'number' && Number.isFinite(trunc.totalLines)) {
    return trunc.totalLines;
  }
  for (const diag of diagnostics ?? []) {
    const showingMatch = diag.message.match(/Showing lines \d+-\d+ of (\d+)/);
    if (showingMatch) return Number(showingMatch[1]);
    const moreMatch = diag.message.match(/^(\d+) more lines in file\./);
    if (moreMatch) return startLine + rawLineCount - 1 + Number(moreMatch[1]);
  }
  return startLine + rawLineCount - 1;
}

/**
 * Wrap Pi Durable's `read` tool so text reads return 1-based line numbers while staying strictly
 * inside `outputLimits` (keeping continuation `offset=` diagnostics exact) and leaving image reads,
 * empty files, and errors untouched.
 */
export function wrapReadTool(tool: ModuleTool): ModuleTool {
  const maxBytes = tool.outputLimits?.maxBytes ?? PI_MAX_TOOL_OUTPUT_BYTES;
  const maxLines = tool.outputLimits?.maxLines ?? PI_MAX_TOOL_OUTPUT_LINES;
  return {
    ...tool,
    description: `${tool.description} Text lines are prefixed with 1-based line numbers (e.g. "12| code").`,
    async execute(args, api, context) {
      const result = await tool.execute(args, api, context);
      if (result.kind === 'sleep' || result.kind === 'wait') return result;
      if (result.isError || !Array.isArray(result.output) || result.output.length === 0) return result;
      if (result.output.some(part => part.type !== 'text')) return result;
      const rawOffset = args && typeof args === 'object' ? (args as { offset?: unknown }).offset : undefined;
      const startLine = typeof rawOffset === 'number' && Number.isFinite(rawOffset) && rawOffset >= 1 ? Math.trunc(rawOffset) : 1;

      const joinedRaw = result.output.map(part => (part.type === 'text' ? part.text : '')).join('');
      const fitted = fitNumberedReadOutput(joinedRaw, startLine, maxBytes, maxLines);
      // Keep `structuredOutput` aligned with numbered `output` so `codemode` scripts (`tools.read(...)`)
      // receive the same 1-based line numbers and byte-bounded slice as direct `read` tool calls.
      const nextStructuredOutput =
        typeof result.structuredOutput === 'string' ? { structuredOutput: fitted.text } : {};

      if (!fitted.trimmed) {
        return {
          ...result,
          output: [{ type: 'text' as const, text: fitted.text }],
          ...nextStructuredOutput,
        };
      }

      const existingDiagnostics = (result.diagnostics ?? []) as readonly ToolDiagnostic[];
      const existingDetails: JsonObject = isJsonObject(result.details) ? result.details : {};
      const prevTrunc: JsonObject = isJsonObject(existingDetails.truncation) ? existingDetails.truncation : {};

      if (fitted.singleLineTrimmedBytes !== undefined) {
        const keptBytes = fitted.singleLineTrimmedBytes;
        const updatedDiagnostics = existingDiagnostics.map(diag => {
          if (diag.code !== 'truncated') return diag;
          return {
            ...diag,
            message: diag.message
              .replace(/showing its first [0-9.]+[KMG]?B/i, `showing its first ${formatSize(keptBytes)}`)
              .replace(/tail -c \+\d+/, `tail -c +${keptBytes + 1}`),
          };
        });
        const hasTruncDiag = updatedDiagnostics.some(diag => diag.code === 'truncated');
        const nextDiagnostics: ToolDiagnostic[] = hasTruncDiag
          ? updatedDiagnostics
          : [
              ...updatedDiagnostics,
              {
                severity: 'warn',
                code: 'truncated',
                message: `Line ${startLine} exceeds the ${formatLimit(maxBytes)} limit after line numbering; showing its first ${formatSize(keptBytes)}.`,
              },
            ];
        const nextDetails: Record<string, JsonValue> = {
          ...existingDetails,
          truncation: {
            ...prevTrunc,
            truncated: true,
            truncatedBy: 'bytes',
            firstLineExceedsLimit: true,
            outputLines: 1,
            outputBytes: keptBytes,
            maxBytes,
            maxLines,
          },
        };
        return {
          ...result,
          output: [{ type: 'text' as const, text: fitted.text }],
          ...nextStructuredOutput,
          diagnostics: nextDiagnostics,
          details: nextDetails,
        };
      }

      const totalLines = inferTotalFileLines(startLine, fitted.rawLineCount, result.details, existingDiagnostics);
      const endLine = startLine + fitted.returnedLines - 1;
      const nextOffset = endLine + 1;
      const filteredDiagnostics = existingDiagnostics.filter(
        diag => diag.code !== 'truncated' && !/^\d+ more lines in file\./.test(diag.message),
      );
      const nextDiagnostics: ToolDiagnostic[] = [
        ...filteredDiagnostics,
        {
          severity: 'info',
          code: 'truncated',
          message: `Showing lines ${startLine}-${endLine} of ${totalLines} (${formatLimit(maxBytes)} limit). Use offset=${nextOffset} to continue.`,
        },
      ];
      const nextDetails: Record<string, JsonValue> = {
        ...existingDetails,
        truncation: {
          ...prevTrunc,
          truncated: true,
          truncatedBy: 'bytes',
          firstLineExceedsLimit: false,
          totalLines,
          outputLines: fitted.returnedLines,
          outputBytes: Buffer.byteLength(fitted.text, 'utf8'),
          maxBytes,
          maxLines,
        },
      };

      return {
        ...result,
        output: [{ type: 'text' as const, text: fitted.text }],
        ...nextStructuredOutput,
        diagnostics: nextDiagnostics,
        details: nextDetails,
      };
    },
  };
}
