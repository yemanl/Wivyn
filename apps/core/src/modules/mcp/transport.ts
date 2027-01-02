import { StreamableHTTPClientTransport, type Transport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { type ConnectorSecretBag, scrubConnectorText } from './secrets.js';
import type { ResolvedServerEntry } from './types.js';

export const DEFAULT_STDERR_MAX_BYTES = 8 * 1024;
export const DEFAULT_STDERR_MAX_LINES = 50;

/**
 * Bounded tail ring buffer for MCP stdio `stderr` output.
 * Retains only the most recent lines within both line and UTF-8 byte limits so noisy servers
 * cannot leak memory while startup/crash diagnostics remain available.
 */
export class StderrTailBuffer {
  private readonly maxBytes: number;
  private readonly maxLines: number;
  private text = '';

  constructor(options: { readonly maxBytes?: number; readonly maxLines?: number } = {}) {
    this.maxBytes = Math.max(64, options.maxBytes ?? DEFAULT_STDERR_MAX_BYTES);
    this.maxLines = Math.max(1, options.maxLines ?? DEFAULT_STDERR_MAX_LINES);
  }

  append(chunk: string): void {
    if (!chunk) return;
    const normalized = chunk.replace(/\r\n?/g, '\n');
    this.text = this.trimToBounds(this.text + normalized);
  }

  clear(): void {
    this.text = '';
  }

  tail(options: { readonly maxLines?: number; readonly maxChars?: number } = {}): string {
    const rawLines = this.text
      .split('\n')
      .map(line => line.trimEnd())
      .filter(line => line.trim().length > 0);
    if (rawLines.length === 0) return '';
    const lineLimit = options.maxLines ?? this.maxLines;
    const sliced = rawLines.length > lineLimit ? rawLines.slice(-lineLimit) : rawLines;
    const joined = sliced.join('\n');
    if (options.maxChars !== undefined && joined.length > options.maxChars) {
      return joined.slice(-options.maxChars).trimStart();
    }
    return joined;
  }

  private trimToBounds(input: string): string {
    let current = input;
    if (Buffer.byteLength(current, 'utf8') > this.maxBytes) {
      const buf = Buffer.from(current, 'utf8');
      let start = buf.byteLength - this.maxBytes;
      // Advance past any UTF-8 continuation bytes (0b10xxxxxx) so slicing stays valid UTF-8.
      while (start < buf.byteLength && (buf[start]! & 0xc0) === 0x80) {
        start++;
      }
      current = buf.subarray(start).toString('utf8');
      const firstNewline = current.indexOf('\n');
      if (firstNewline >= 0 && firstNewline < current.length - 1) {
        current = current.slice(firstNewline + 1);
      }
    }

    const lines = current.split('\n');
    if (lines.length > this.maxLines) {
      current = lines.slice(-this.maxLines).join('\n');
    }
    return current;
  }
}

/**
 * Redacts secrets from captured stdio `stderr` tail and formats a bounded single-line suffix
 * onto `baseError` within `maxLen` (preserving the most recent stderr lines).
 */
export function appendRedactedStderr(
  baseError: string,
  stderrTail: StderrTailBuffer,
  secrets: ConnectorSecretBag | readonly ConnectorSecretBag[],
  maxLen = 500,
): string {
  const cleanBase = baseError.trim();
  const rawTail = stderrTail.tail({ maxLines: 6, maxChars: 600 });
  if (!rawTail) return cleanBase.slice(0, maxLen);

  const compactTail = scrubConnectorText(rawTail, secrets)
    .split('\n')
    .map(line => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' | ');
  if (!compactTail) return cleanBase.slice(0, maxLen);

  const prefix = ' (stderr: ';
  const suffix = ')';
  const minStderrBudget = Math.min(compactTail.length, 160);
  const maxBaseBudget = Math.max(0, maxLen - prefix.length - suffix.length - minStderrBudget);
  const keptBase = cleanBase.length > maxBaseBudget ? cleanBase.slice(0, maxBaseBudget).trimEnd() : cleanBase;
  const remainingForStderr = maxLen - keptBase.length - prefix.length - suffix.length;
  if (remainingForStderr <= 0) return cleanBase.slice(0, maxLen);

  const keptTail =
    compactTail.length > remainingForStderr
      ? `...${compactTail.slice(-(Math.max(1, remainingForStderr - 3)))}`
      : compactTail;
  return `${keptBase}${prefix}${keptTail}${suffix}`.slice(0, maxLen);
}

export type CreateTransportParams = {
  readonly name: string;
  readonly entry: ResolvedServerEntry;
  readonly onStderr?: ((chunk: string) => void) | undefined;
};

/** Creates a production MCP transport (stdio or Streamable HTTP) from a resolved server entry. */
export function createDefaultTransport({ entry, onStderr }: CreateTransportParams): Transport {
  if (entry.kind === 'http') {
    return new StreamableHTTPClientTransport(new URL(entry.url), {
      requestInit: { headers: entry.headers },
    });
  }
  const transport = new StdioClientTransport({
    command: entry.command,
    args: [...entry.args],
    env: entry.env,
    ...(entry.cwd ? { cwd: entry.cwd } : {}),
    stderr: 'pipe',
  });
  transport.stderr?.on('data', (chunk: Buffer | string) => {
    onStderr?.(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
  });
  return transport;
}
