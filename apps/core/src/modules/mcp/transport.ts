import { StreamableHTTPClientTransport, type Transport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { ResolvedServerEntry } from './types.js';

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
