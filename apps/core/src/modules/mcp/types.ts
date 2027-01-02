import type { Transport } from '@modelcontextprotocol/client';
import type { McpServer, McpTransportKind } from '@wivyn/protocol';
import type { EventIngestResult } from '../automations/webhook.js';

export type StdioServerEntry = {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Record<string, string>;
  readonly cwd?: string | undefined;
  readonly description?: string | undefined;
};

export type HttpServerEntry = {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly description?: string | undefined;
};

export type ServerEntry = StdioServerEntry | HttpServerEntry;

export type McpConfig = {
  readonly mcpServers: Record<string, ServerEntry>;
};

export type ResolvedStdioServerEntry = {
  readonly kind: 'stdio';
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Record<string, string>;
  readonly cwd?: string | undefined;
};

export type ResolvedHttpServerEntry = {
  readonly kind: 'http';
  readonly url: string;
  readonly headers: Record<string, string>;
};

export type ResolvedServerEntry = ResolvedStdioServerEntry | ResolvedHttpServerEntry;

export type ConnectorTransportFactory = (params: {
  readonly name: string;
  readonly entry: ResolvedServerEntry;
  readonly onStderr?: ((chunk: string) => void) | undefined;
}) => Transport | Promise<Transport>;

export type ConnectorCallErrorKind =
  | 'needs_auth'
  | 'not_connected'
  | 'schema_mismatch'
  | 'tool_error'
  | 'timeout';

export type ConnectorEventInput = {
  readonly connector: string;
  readonly type: string;
  readonly eventId?: string | undefined;
  readonly subject?: string | null | undefined;
  readonly occurredAtMs?: number | undefined;
  readonly payload?: Record<string, unknown> | undefined;
  readonly metadata?: Record<string, string> | undefined;
};

export type ConnectorHealthIssue = {
  readonly name: string;
  readonly status: 'needs_auth' | 'degraded' | 'error';
  readonly toolCount: number;
  readonly lastError: string | null;
  readonly authHint: string | null;
  readonly lastCheckedAt: string | null;
};

export type McpApi = {
  list(): readonly McpServer[];
  get(name: string): McpServer | undefined;
  totalToolCount(): number;
  unhealthyConnectors(): readonly ConnectorHealthIssue[];
  refresh(name?: string): Promise<readonly McpServer[]>;
  emitEvent(
    input: ConnectorEventInput,
    options?: { wait?: boolean },
  ): Promise<EventIngestResult | null>;
  /** Redact all active connector secrets plus Tier A credential patterns from `text`. */
  redactText(text: string, generatedNumbers?: readonly { start: number; end: number }[]): string;
  /** Redact all active connector secrets plus Tier A credential patterns recursively from `value`. */
  redactValue<T>(value: T): T;
};

export type McpModuleOptions = {
  readonly env?: NodeJS.ProcessEnv | (() => NodeJS.ProcessEnv) | undefined;
  readonly transportFactory?: ConnectorTransportFactory | undefined;
  readonly connectTimeoutMs?: number | undefined;
  readonly defaultCallTimeoutMs?: number | undefined;
  readonly listChangedDebounceMs?: number | undefined;
};

export type ConnectorToolOutput =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly data: string; readonly mimeType: string };

export type ConnectorCallDetails = {
  readonly connector: string;
  readonly tool: string;
  readonly ok: boolean;
  readonly errorKind?: ConnectorCallErrorKind;
  readonly latencyMs: number;
  readonly truncated?: boolean;
  readonly originalChars?: number;
  readonly spillPath?: string;
  readonly spillError?: string;
  readonly schemaVersion: string | null;
  readonly ambiguousMidFlight?: boolean;
};

export type ConnectorCallOutcome = {
  readonly output: ConnectorToolOutput[];
  readonly isError?: boolean;
  readonly details: ConnectorCallDetails;
};

export type ConnectorTransportInfo = {
  readonly transport: McpTransportKind;
};

declare module '../../runtime/module.js' {
  interface ModuleApis {
    mcp: McpApi;
  }
}
