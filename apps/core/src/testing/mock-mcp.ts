import type { JSONRPCMessage, Tool, Transport, TransportSendOptions } from '@modelcontextprotocol/client';
import type { ConnectorTransportFactory, ResolvedServerEntry } from '../modules/mcp/index.js';

export type MockToolCallResult = {
  readonly content?: ReadonlyArray<
    | { readonly type: 'text'; readonly text: string }
    | { readonly type: 'image'; readonly data: string; readonly mimeType: string }
    | { readonly type: string; readonly [key: string]: unknown }
  >;
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
  readonly _meta?: Record<string, unknown>;
};

export type MockToolCallAction =
  | { readonly kind: 'result'; readonly result: MockToolCallResult }
  | { readonly kind: 'jsonrpc_error'; readonly code: number; readonly message: string }
  | { readonly kind: 'drop_transport'; readonly error?: string }
  | { readonly kind: 'hang' };

export type MockMcpServerConfig = {
  readonly serverInfo?: {
    readonly name: string;
    readonly version: string;
    readonly description?: string;
    readonly websiteUrl?: string;
    readonly icons?: readonly { readonly src: string; readonly mimeType?: string }[];
  };
  readonly tools: Tool[];
  readonly failConnect?: Error | (() => Error | undefined);
  readonly failToolsList?: Error | (() => Error | undefined);
  readonly pageSize?: number;
  readonly onCall?: (params: {
    readonly name: string;
    readonly arguments: Record<string, unknown>;
    readonly entry: ResolvedServerEntry;
    readonly attempt: number;
  }) => MockToolCallAction | MockToolCallResult | Promise<MockToolCallAction | MockToolCallResult>;
};

class InMemoryMockTransport implements Transport {
  onclose?: (() => void) | undefined;
  onerror?: ((error: Error) => void) | undefined;
  onmessage?: (<T extends JSONRPCMessage>(message: T) => void) | undefined;

  private closed = false;

  constructor(
    private readonly server: MockMcpServer,
    private readonly entry: ResolvedServerEntry,
  ) {}

  async start(): Promise<void> {
    this.closed = false;
    this.server.attachTransport(this);
  }

  async send(message: JSONRPCMessage, _options?: TransportSendOptions): Promise<void> {
    if (this.closed) {
      throw new Error('Transport closed');
    }
    void this.server.handleClientMessage(this, this.entry, message);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.server.detachTransport(this);
    this.onclose?.();
  }

  deliverToClient(message: JSONRPCMessage): void {
    if (this.closed) return;
    this.onmessage?.(message);
  }

  simulateDrop(reason = 'Connection closed by remote server'): void {
    if (this.closed) return;
    this.closed = true;
    this.server.detachTransport(this);
    this.onerror?.(new Error(reason));
    this.onclose?.();
  }
}

/**
 * Deterministic, zero-socket, zero-subprocess in-memory MCP server + transport helper
 * for unit tests and offline evaluations.
 */
export class MockMcpServer {
  readonly serverInfo: NonNullable<MockMcpServerConfig['serverInfo']>;
  tools: Tool[];
  failConnect?: MockMcpServerConfig['failConnect'] | undefined;
  failToolsList?: MockMcpServerConfig['failToolsList'] | undefined;
  pageSize?: number | undefined;
  onCall?: MockMcpServerConfig['onCall'] | undefined;

  connectCount = 0;
  listCount = 0;
  readonly callLog: Array<{ name: string; arguments: Record<string, unknown>; entry: ResolvedServerEntry }> = [];
  readonly lastEntryByConnect: ResolvedServerEntry[] = [];

  private activeTransports = new Set<InMemoryMockTransport>();

  constructor(config: MockMcpServerConfig) {
    this.serverInfo = config.serverInfo ?? { name: 'mock-mcp', version: '1.0.0' };
    this.tools = [...config.tools];
    this.failConnect = config.failConnect;
    this.failToolsList = config.failToolsList;
    this.pageSize = config.pageSize;
    this.onCall = config.onCall;
  }

  createTransport(entry: ResolvedServerEntry): Transport {
    this.connectCount += 1;
    this.lastEntryByConnect.push(entry);
    const err = typeof this.failConnect === 'function' ? this.failConnect() : this.failConnect;
    if (err) {
      throw err;
    }
    return new InMemoryMockTransport(this, entry);
  }

  attachTransport(transport: InMemoryMockTransport): void {
    this.activeTransports.add(transport);
  }

  detachTransport(transport: InMemoryMockTransport): void {
    this.activeTransports.delete(transport);
  }

  /** Pushes an inbound JSON-RPC notification from the mock server to all connected clients. */
  notify(method: string, params?: Record<string, unknown>): void {
    const msg: JSONRPCMessage = {
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    };
    for (const transport of [...this.activeTransports]) {
      transport.deliverToClient(msg);
    }
  }

  /** Simulates an unexpected mid-flight transport drop on all open client connections. */
  dropAllConnections(reason = 'ECONNRESET: connection dropped'): void {
    for (const transport of [...this.activeTransports]) {
      transport.simulateDrop(reason);
    }
  }

  /** Replaces the exposed tool list and optionally notifies connected clients. */
  setTools(tools: Tool[], emitListChanged = false): void {
    this.tools = [...tools];
    if (emitListChanged) {
      this.notify('notifications/tools/list_changed', {});
    }
  }

  async handleClientMessage(
    transport: InMemoryMockTransport,
    entry: ResolvedServerEntry,
    message: JSONRPCMessage,
  ): Promise<void> {
    if (!('method' in message) || !('id' in message) || message.id === undefined) {
      return;
    }
    const id = message.id;
    const method = message.method;
    const params = (message.params ?? {}) as Record<string, unknown>;

    const sendResult = (result: Record<string, unknown>) => {
      queueMicrotask(() => {
        transport.deliverToClient({ jsonrpc: '2.0', id, result });
      });
    };
    const sendError = (code: number, msg: string) => {
      queueMicrotask(() => {
        transport.deliverToClient({ jsonrpc: '2.0', id, error: { code, message: msg } });
      });
    };

    if (method === 'server/discover') {
      sendResult({
        supportedVersions: ['2026-07-28'],
        capabilities: { tools: { listChanged: true }, resources: { subscribe: true, listChanged: true } },
        ttlMs: 0,
        cacheScope: 'private',
        _meta: { 'io.modelcontextprotocol/serverInfo': this.serverInfo },
      });
      return;
    }

    if (method === 'initialize') {
      sendResult({
        protocolVersion: '2025-11-25',
        capabilities: { tools: { listChanged: true }, resources: { subscribe: true, listChanged: true } },
        serverInfo: this.serverInfo,
      });
      return;
    }

    if (method === 'tools/list') {
      this.listCount += 1;
      const err = typeof this.failToolsList === 'function' ? this.failToolsList() : this.failToolsList;
      if (err) {
        sendError(-32000, err.message);
        return;
      }
      if (this.pageSize && this.pageSize > 0) {
        const start = typeof params.cursor === 'string' ? Number(params.cursor) : 0;
        const slice = this.tools.slice(start, start + this.pageSize);
        const nextIndex = start + slice.length;
        sendResult({
          resultType: 'complete',
          ttlMs: 0,
          cacheScope: 'private',
          tools: slice,
          ...(nextIndex < this.tools.length ? { nextCursor: String(nextIndex) } : {}),
        });
      } else {
        sendResult({
          resultType: 'complete',
          ttlMs: 0,
          cacheScope: 'private',
          tools: this.tools,
        });
      }
      return;
    }

    if (method === 'tools/call') {
      const toolName = typeof params.name === 'string' ? params.name : '';
      const toolArgs =
        params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      const attempt = this.callLog.length + 1;
      this.callLog.push({ name: toolName, arguments: toolArgs, entry });

      if (!this.onCall) {
        sendResult({
          resultType: 'complete',
          content: [{ type: 'text', text: JSON.stringify({ tool: toolName, arguments: toolArgs }) }],
        });
        return;
      }

      try {
        const raw = await this.onCall({ name: toolName, arguments: toolArgs, entry, attempt });
        if ('kind' in raw) {
          if (raw.kind === 'hang') return;
          if (raw.kind === 'drop_transport') {
            queueMicrotask(() => transport.simulateDrop(raw.error ?? 'ECONNRESET: dropped mid-flight'));
            return;
          }
          if (raw.kind === 'jsonrpc_error') {
            sendError(raw.code, raw.message);
            return;
          }
          sendResult({ resultType: 'complete', ...raw.result });
          return;
        }
        sendResult({ resultType: 'complete', ...raw });
      } catch (error) {
        sendError(-32000, error instanceof Error ? error.message : String(error));
      }
      return;
    }

    sendError(-32601, `Unknown method: ${method}`);
  }
}

/** Creates a `ConnectorTransportFactory` routing connector names to in-memory `MockMcpServer` instances. */
export function createMockMcpTransportFactory(
  servers: Readonly<Record<string, MockMcpServer>>,
): ConnectorTransportFactory {
  return ({ name, entry }) => {
    const server = servers[name];
    if (!server) {
      throw new Error(`No mock MCP server registered for "${name}"`);
    }
    return server.createTransport(entry);
  };
}
