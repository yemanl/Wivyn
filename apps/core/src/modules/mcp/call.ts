import { createHash } from 'node:crypto';
import {
  InsufficientScopeError,
  ProtocolError,
  SdkHttpError,
  UnauthorizedError,
  specTypeSchemas,
  type Client,
  type Tool,
} from '@modelcontextprotocol/client';
import type { McpServer, McpServerStatus } from '@wivyn/protocol';
import { canonical } from '../../runtime/mind-store.js';
import {
  boundMetadataString,
  countLines,
  enforceJsonOutputEnvelope,
  PI_MAX_TOOL_OUTPUT_BYTES,
  PI_MAX_TOOL_OUTPUT_LINES,
  spillAndTruncate,
  truncateHeadTail,
} from '../../runtime/tool-output.js';
import {
  type ConnectorSecretBag,
  type TextRange,
  resolveServerEntry,
  scrubConnectorJsonBlock,
  scrubConnectorText,
  scrubConnectorTextWithEdits,
  scrubConnectorValue,
} from './secrets.js';
import type {
  ConnectorCallDetails,
  ConnectorCallErrorKind,
  ConnectorCallOutcome,
  ConnectorToolOutput,
  ServerEntry,
} from './types.js';
import { validateJsonSchema } from './validate.js';

export const MIN_CALL_TIMEOUT_MS = 1_000;
export const MAX_CALL_TIMEOUT_MS = 300_000;
export const MAX_CALL_OUTPUT_CHARS = 32_000;
export const MAX_SCHEMA_MISMATCH_INPUT_SCHEMA_CHARS = 8_000;
export const MAX_CALL_IMAGES = 4;
export const MAX_CALL_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_SUMMARY_PARAM_KEYS = 64;

const AUTH_ERROR_RE = new RegExp(
  '\\b(?:' +
    [
      'http(?:\\s+status)?\\s*(?:401|403)',
      'status(?:\\s+code)?\\s*(?:401|403)',
      '(?:401|403)\\s+(?:unauthorized|forbidden)',
      'unauthorized',
      'unauthenticated',
      'invalid_token',
      'expired_token',
      'authentication required',
      'oauth2?\\s+(?:error|failed|failure|required|expired|invalid|unauthorized|token\\b)',
      'missing api key',
      'invalid api key',
    ].join('|') +
    ')\\b',
  'i',
);
const TRANSPORT_DROP_RE =
  /\b(?:connection closed|transport closed|not connected|broken pipe|econnreset|epipe|socket hang up|stream destroyed|unexpected eof)\b/i;

type CallToolResultShape = {
  content?: ReadonlyArray<{ type: string; text?: string; data?: string; mimeType?: string }>;
  structuredContent?: unknown;
  isError?: boolean;
};

export function computeSchemaVersion(tools: readonly Tool[]): string {
  const normalized = [...tools]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(tool => ({
      name: tool.name,
      description: tool.description ?? '',
      inputSchema: tool.inputSchema ?? null,
      annotations: tool.annotations ?? null,
    }));
  return createHash('sha256').update(canonical(normalized)).digest('hex').slice(0, 16);
}

export function isReadOnlyTool(tool: Tool | undefined): boolean {
  return Boolean(tool?.annotations?.readOnlyHint === true && tool?.annotations?.destructiveHint !== true);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  return String(error ?? '');
}

export function formatSafeError(
  error: unknown,
  secrets: ConnectorSecretBag | readonly ConnectorSecretBag[],
  maxLen = 500,
): string {
  const raw = errorMessage(error).replace(/\s+/g, ' ').trim();
  const scrubbed = scrubConnectorText(raw, secrets);
  return scrubbed.slice(0, maxLen);
}

export function isAuthError(error: unknown): boolean {
  if (error instanceof UnauthorizedError || error instanceof InsufficientScopeError) return true;
  if (error instanceof SdkHttpError) {
    const status = (error as { data?: { status?: number } }).data?.status;
    if (status === 401 || status === 403) return true;
  }
  if (error && typeof error === 'object') {
    const obj = error as { status?: unknown; statusCode?: unknown; data?: { status?: unknown } };
    if (obj.status === 401 || obj.status === 403 || obj.statusCode === 401 || obj.statusCode === 403) {
      return true;
    }
    if (obj.data && (obj.data.status === 401 || obj.data.status === 403)) return true;
  }
  return AUTH_ERROR_RE.test(errorMessage(error));
}

export function isSchemaOrMethodRejection(error: unknown): boolean {
  if (error instanceof ProtocolError && (error.code === -32601 || error.code === -32602)) {
    return true;
  }
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (code === -32601 || code === -32602) return true;
  }
  return false;
}

export function isTimeoutOrAbortError(
  error: unknown,
  callerSignal?: AbortSignal,
): { isTimeout: boolean; isCallerAbort: boolean } {
  if (callerSignal?.aborted) {
    return { isTimeout: true, isCallerAbort: true };
  }
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return { isTimeout: true, isCallerAbort: false };
  }
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (code === -32001 || code === 'RequestTimeout') {
      return { isTimeout: true, isCallerAbort: false };
    }
  }
  return { isTimeout: false, isCallerAbort: false };
}

export function isTransportDropError(error: unknown, clientClosed = false): boolean {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (
      code === 'ECONNRESET' ||
      code === 'EPIPE' ||
      code === 'ECONNREFUSED' ||
      code === 'ERR_STREAM_DESTROYED'
    ) {
      return true;
    }
    if (code === -32000 && clientClosed) {
      return true;
    }
  }
  return TRANSPORT_DROP_RE.test(errorMessage(error));
}

export function buildAuthHint(
  error: unknown,
  secrets: ConnectorSecretBag | readonly ConnectorSecretBag[],
): string {
  const safe = formatSafeError(error, secrets, 240);
  return (safe ? `Authentication required: ${safe}` : 'Authentication required. Check connector credentials.').slice(0, 300);
}

function truncateParamName(text: string, maxChars: number): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxChars) return compact;
  return `${compact.slice(0, Math.max(0, maxChars - 3))}...`;
}

export function summarizeSchemaParameters(inputSchema: unknown): {
  required: string[];
  properties: string[];
} {
  if (!inputSchema || typeof inputSchema !== 'object' || Array.isArray(inputSchema)) {
    return { required: [], properties: [] };
  }
  const obj = inputSchema as { required?: unknown; properties?: unknown };
  const required = Array.isArray(obj.required)
    ? obj.required
        .filter((item): item is string => typeof item === 'string')
        .slice(0, MAX_SUMMARY_PARAM_KEYS)
        .map(k => truncateParamName(k, 100))
    : [];
  const properties =
    obj.properties && typeof obj.properties === 'object' && !Array.isArray(obj.properties)
      ? Object.keys(obj.properties as Record<string, unknown>)
          .slice(0, MAX_SUMMARY_PARAM_KEYS)
          .map(k => truncateParamName(k, 100))
      : [];
  return { required, properties };
}

function boundedSchemaPayload(
  rawSchema: unknown,
  secrets: ConnectorSecretBag | readonly ConnectorSecretBag[],
): {
  readonly inputSchema: unknown;
  readonly inputSchemaTruncated?: boolean;
  readonly parameters?: { readonly required: string[]; readonly properties: string[] };
} {
  if (!rawSchema) return { inputSchema: null };
  const scrubbed = scrubConnectorValue(rawSchema, secrets);
  if (JSON.stringify(scrubbed).length <= MAX_SCHEMA_MISMATCH_INPUT_SCHEMA_CHARS) {
    return { inputSchema: scrubbed };
  }
  return {
    inputSchema: null,
    inputSchemaTruncated: true,
    parameters: summarizeSchemaParameters(scrubbed),
  };
}

function approxBase64Bytes(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

export type FormatCallSpillOptions = {
  readonly dataDirectory?: string | undefined;
  readonly conversationId?: string | number | undefined;
  readonly keyPrefix?: string | undefined;
  readonly nowMs?: number | undefined;
  /** When set and the response has `isError: true`, budgets account for the JSON tool_error envelope. */
  readonly errorEnvelope?: { readonly connector: string; readonly tool: string } | undefined;
};

export async function formatCallOutput(
  raw: unknown,
  secrets: ConnectorSecretBag | readonly ConnectorSecretBag[],
  spill?: FormatCallSpillOptions,
): Promise<{
  output: ConnectorToolOutput[];
  isError: boolean;
  truncated: boolean;
  originalChars: number;
  spillPath?: string | undefined;
  spillError?: string | undefined;
}> {
  const result = (raw && typeof raw === 'object' ? raw : {}) as CallToolResultShape;
  const isError = Boolean(result.isError);
  type RawBlock =
    | { readonly type: 'image'; readonly data: string; readonly mimeType: string }
    | {
        readonly type: 'text';
        readonly text: string;
        readonly protectedRanges?: readonly TextRange[];
        readonly skipTierA?: boolean;
      };

  const rawBlocks: RawBlock[] = [];
  let imageCount = 0;

  for (const item of result.content ?? []) {
    if (item.type === 'text' && typeof item.text === 'string') {
      rawBlocks.push({ type: 'text', text: item.text });
    } else if (
      item.type === 'image' &&
      typeof item.data === 'string' &&
      typeof item.mimeType === 'string'
    ) {
      if (imageCount < MAX_CALL_IMAGES && approxBase64Bytes(item.data) <= MAX_CALL_IMAGE_BYTES) {
        rawBlocks.push({ type: 'image', data: item.data, mimeType: item.mimeType });
        imageCount++;
      } else {
        rawBlocks.push({
          type: 'text',
          text: '[Image omitted: exceeds maximum image count or 4 MB size limit]',
        });
      }
    } else {
      const jsonBlock = scrubConnectorJsonBlock(item, secrets);
      rawBlocks.push({
        type: 'text',
        text: jsonBlock.text,
        protectedRanges: jsonBlock.protectedRanges,
        skipTierA: true,
      });
    }
  }

  if (result.structuredContent !== undefined) {
    const jsonBlock = scrubConnectorJsonBlock(result.structuredContent, secrets);
    rawBlocks.push({
      type: 'text',
      text: jsonBlock.text,
      protectedRanges: jsonBlock.protectedRanges,
      skipTierA: true,
    });
  }

  if (rawBlocks.length === 0) {
    const fallback =
      raw && typeof raw === 'object' && !Array.isArray(raw)
        ? Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter(([k]) => k !== '_meta'))
        : raw;
    const jsonBlock = scrubConnectorJsonBlock(fallback, secrets);
    rawBlocks.push({
      type: 'text',
      text: jsonBlock.text,
      protectedRanges: jsonBlock.protectedRanges,
      skipTierA: true,
    });
  }

  const imageBlocks: ConnectorToolOutput[] = [];
  const textEntries: Array<{
    readonly rawBlockIndex: number;
    readonly text: string;
    readonly start: number;
    readonly end: number;
  }> = [];
  const protectedRanges: TextRange[] = [];
  const skipTierARanges: TextRange[] = [];
  const textParts: string[] = [];
  let offset = 0;

  for (let i = 0; i < rawBlocks.length; i++) {
    const block = rawBlocks[i]!;
    if (block.type === 'image') {
      imageBlocks.push(block);
      continue;
    }
    if (textParts.length > 0) offset += 1; // '\n' separator
    const start = offset;
    const end = start + block.text.length;
    textEntries.push({ rawBlockIndex: i, text: block.text, start, end });
    textParts.push(block.text);
    if (block.protectedRanges) {
      for (const r of block.protectedRanges) {
        protectedRanges.push({ start: start + r.start, end: start + r.end });
      }
    }
    if (block.skipTierA && end > start) {
      skipTierARanges.push({ start, end });
    }
    offset = end;
  }

  // Strictly post-redaction: run ONE single-pass span-based assembly-level redaction pass over the
  // full joined text (both exact secrets + Tier A patterns against original content) BEFORE size
  // checks or spilling, without rewriting already-rendered markers from structured blocks.
  const joinedRawText = textParts.join('\n');
  const assembly = scrubConnectorTextWithEdits(joinedRawText, secrets, protectedRanges, skipTierARanges);
  const redactedFullText = assembly.text;
  const originalChars = redactedFullText.length;

  const jsonEncoded = isError && Boolean(spill?.errorEnvelope);
  const errorEnvelopeBytes =
    jsonEncoded && spill?.errorEnvelope
      ? Buffer.byteLength(
          JSON.stringify({
            errorKind: 'tool_error',
            connector: boundMetadataString(spill.errorEnvelope.connector, 256),
            tool: boundMetadataString(spill.errorEnvelope.tool, 256),
            message: '',
          }),
          'utf8',
        )
      : 0;
  const maxBytes = Math.max(0, PI_MAX_TOOL_OUTPUT_BYTES - errorEnvelopeBytes);
  const maxLines = PI_MAX_TOOL_OUTPUT_LINES;

  const fitsUntruncated = (() => {
    if (jsonEncoded) {
      const encoded = JSON.stringify(redactedFullText);
      const innerChars = encoded.length - 2;
      const innerBytes = Buffer.byteLength(encoded, 'utf8') - 2;
      return innerChars <= MAX_CALL_OUTPUT_CHARS && innerBytes <= maxBytes;
    }
    return (
      redactedFullText.length <= MAX_CALL_OUTPUT_CHARS &&
      Buffer.byteLength(redactedFullText, 'utf8') <= maxBytes &&
      countLines(redactedFullText) <= maxLines
    );
  })();

  if (fitsUntruncated) {
    if (textEntries.length === 0) {
      return { output: imageBlocks, isError, truncated: false, originalChars };
    }
    // Both blocks and edits are ordered. An edit spanning a separator
    // requires returning the redacted assembly as one text block.
    const perBlockText = new Map<number, string>();
    let nextEdit = 0;
    for (const entry of textEntries) {
      let out = '';
      let cursor = entry.start;
      while (nextEdit < assembly.edits.length) {
        const edit = assembly.edits[nextEdit]!;
        if (edit.start >= entry.end) break;
        if (edit.start < entry.start || edit.end > entry.end) {
          return {
            output: [...imageBlocks, { type: 'text', text: redactedFullText }],
            isError,
            truncated: false,
            originalChars,
          };
        }
        out += joinedRawText.slice(cursor, edit.start) + edit.replacement;
        cursor = edit.end;
        nextEdit++;
      }
      out += joinedRawText.slice(cursor, entry.end);
      perBlockText.set(entry.rawBlockIndex, out);
    }
    const rebuilt: ConnectorToolOutput[] = rawBlocks.map((block, idx) =>
      block.type === 'image' ? block : { type: 'text', text: perBlockText.get(idx) ?? '' },
    );
    return { output: rebuilt, isError, truncated: false, originalChars };
  }

  try {
    const spilled = await spillAndTruncate({
      text: redactedFullText,
      maxChars: MAX_CALL_OUTPUT_CHARS,
      maxBytes,
      maxLines,
      jsonStringEncoded: jsonEncoded,
      dataDirectory: spill?.dataDirectory,
      conversationId: spill?.conversationId,
      keyPrefix: spill?.keyPrefix ?? 'connector-call',
      nowMs: spill?.nowMs,
    });
    return {
      output: [...imageBlocks, { type: 'text', text: spilled.text }],
      isError,
      truncated: true,
      originalChars,
      ...(spilled.spillPath ? { spillPath: spilled.spillPath } : {}),
    };
  } catch (spillErr) {
    // Isolate local persistence failures: keep the already-completed remote result bounded
    // without advertising a nonexistent recovery path.
    const safeSpillErr = formatSafeError(spillErr, secrets, 200) || 'local disk write failed';
    const failNotice = `\n[local spill failed (${safeSpillErr}); full output not saved to disk]`;
    const fallbackTruncated = truncateHeadTail(redactedFullText, MAX_CALL_OUTPUT_CHARS, {
      maxBytes,
      maxLines,
      reservedSuffix: failNotice,
      jsonStringEncoded: jsonEncoded,
    });
    const combined = `${fallbackTruncated.text}${failNotice}`;
    const combinedFits = jsonEncoded
      ? JSON.stringify(combined).length - 2 <= MAX_CALL_OUTPUT_CHARS &&
        Buffer.byteLength(JSON.stringify(combined), 'utf8') - 2 <= maxBytes
      : combined.length <= MAX_CALL_OUTPUT_CHARS &&
        Buffer.byteLength(combined, 'utf8') <= maxBytes &&
        countLines(combined) <= maxLines;
    return {
      output: [...imageBlocks, { type: 'text', text: combinedFits ? combined : fallbackTruncated.text }],
      isError,
      truncated: true,
      originalChars,
      spillError: safeSpillErr,
    };
  }
}

export type CallRuntimeHandle = {
  readonly name: string;
  readonly entry: ServerEntry;
  status: McpServerStatus;
  toolCount: number;
  schemaVersion: string | null;
  lastCheckedAt: string | null;
  lastLatencyMs: number | null;
  lastError: string | null;
  authHint: string | null;
  needsAuthReason: 'missing_env' | 'remote_auth' | null;
  lastCredentialDigest: string | null;
  generation: number;
  client: Client | null;
  tools: Map<string, Tool>;
  secrets: ConnectorSecretBag;
};

export type ExecuteCallHost = {
  readonly now: () => number;
  readonly isoNow: () => string;
  readonly currentEnv: () => NodeJS.ProcessEnv;
  readonly defaultCallTimeoutMs: number;
  readonly dataDirectory?: string | undefined;
  readonly connectorNames: () => string[];
  readonly isAttached: (rt: CallRuntimeHandle) => boolean;
  readonly ownsGeneration: (rt: CallRuntimeHandle, generation: number) => boolean;
  readonly canJoinReconnect: (rt: CallRuntimeHandle, generation: number) => boolean;
  readonly toWireServer: (rt: CallRuntimeHandle) => McpServer;
  readonly connect: (rt: CallRuntimeHandle, options?: { readonly fromMidFlightDrop?: boolean }) => Promise<boolean>;
  readonly joinReconnect: (rt: CallRuntimeHandle, generation: number) => Promise<boolean>;
  readonly refreshTools: (rt: CallRuntimeHandle) => Promise<{ readonly ok: boolean }>;
  readonly closeClient: (rt: CallRuntimeHandle) => Promise<void>;
  readonly notifyChanged: () => void;
};

function makeErrorOutcome(
  connector: string,
  tool: string,
  errorKind: ConnectorCallErrorKind,
  payload: Record<string, unknown>,
  startMs: number,
  now: () => number,
  schemaVersion: string | null,
  extraDetails?: Partial<ConnectorCallDetails>,
): ConnectorCallOutcome {
  const latencyMs = Math.max(0, Math.round(now() - startMs));
  const safeConnector = boundMetadataString(connector, 256);
  const safeTool = boundMetadataString(tool, 256);
  const serialized = enforceJsonOutputEnvelope(
    { errorKind, connector: safeConnector, tool: safeTool, ...payload },
    () => ({
      errorKind,
      connector: boundMetadataString(connector, 128),
      tool: boundMetadataString(tool, 128),
      message:
        typeof payload.message === 'string'
          ? boundMetadataString(payload.message, 512)
          : 'Connector error exceeded output envelope.',
      ...(extraDetails?.spillPath ? { spillPath: extraDetails.spillPath } : {}),
      ...(extraDetails?.originalChars !== undefined ? { originalChars: extraDetails.originalChars } : {}),
      ...(extraDetails?.spillError ? { spillError: boundMetadataString(extraDetails.spillError, 128) } : {}),
    }),
  );
  return {
    isError: true,
    output: [{ type: 'text', text: serialized }],
    details: {
      connector,
      tool,
      ok: false,
      errorKind,
      latencyMs,
      schemaVersion,
      ...extraDetails,
    },
  };
}

/**
 * Executes a `connector_call` enforcing the ADR-0037 §1.3 safe single-retry matrix,
 * live JSON Schema argument validation, error classification, redaction, and output bounds.
 */
export async function executeConnectorCall(
  host: ExecuteCallHost,
  rt: CallRuntimeHandle | undefined,
  params: {
    readonly connector: string;
    readonly tool: string;
    readonly arguments?: Record<string, unknown> | undefined;
    readonly timeoutMs?: number | undefined;
    readonly abortSignal?: AbortSignal | undefined;
    readonly conversationId?: string | number | undefined;
    readonly requireReadOnly?: boolean | undefined;
  },
): Promise<ConnectorCallOutcome> {
  const { connector, tool: toolName, abortSignal } = params;
  const args = params.arguments ?? {};
  const timeoutMs = Math.min(
    Math.max(params.timeoutMs ?? host.defaultCallTimeoutMs, MIN_CALL_TIMEOUT_MS),
    MAX_CALL_TIMEOUT_MS,
  );
  const startMs = host.now();
  const fail = (
    kind: ConnectorCallErrorKind,
    payload: Record<string, unknown>,
    schemaVersion: string | null,
    extra?: Partial<ConnectorCallDetails>,
  ) => makeErrorOutcome(connector, toolName, kind, payload, startMs, host.now, schemaVersion, extra);

  if (!rt) {
    return fail('not_connected', {
      message: `Unknown connector "${connector}".`,
      availableConnectors: host.connectorNames(),
    }, null);
  }

  let retried = false;

  // Case C: Pre-dispatch unhealthy / disconnected connector (zero bytes sent over wire).
  if (rt.status !== 'connected' || !rt.client) {
    let shouldReconnect = host.isAttached(rt);
    if (shouldReconnect && rt.status === 'needs_auth') {
      const probe = resolveServerEntry(rt.entry, host.currentEnv());
      if (!probe.ok) {
        shouldReconnect = false;
      } else if (
        rt.needsAuthReason === 'remote_auth' &&
        rt.lastCredentialDigest !== null &&
        probe.credentialDigest === rt.lastCredentialDigest
      ) {
        shouldReconnect = false;
      }
    }
    if (shouldReconnect) {
      retried = true;
      await host.connect(rt);
    }
    if (rt.status !== 'connected' || !rt.client) {
      const wire = host.toWireServer(rt);
      const kind: ConnectorCallErrorKind = wire.status === 'needs_auth' ? 'needs_auth' : 'not_connected';
      return fail(kind, {
        status: wire.status,
        message: wire.lastError ?? `Connector "${connector}" is ${wire.status}.`,
        authHint: wire.authHint,
      }, wire.schemaVersion);
    }
  }

  // Case A: Pre-dispatch local miss or JSON Schema validation failure (zero bytes sent over wire).
  let toolDef = rt.tools.get(toolName);
  let validationErrors = toolDef
    ? validateJsonSchema(toolDef.inputSchema, args)
    : [`Tool "${toolName}" is not in the cached catalog for connector "${connector}".`];

  if (!toolDef || validationErrors.length > 0) {
    if (!retried) {
      retried = true;
      const refreshed = await host.refreshTools(rt);
      if (!refreshed.ok) {
        const wire = host.toWireServer(rt);
        const kind: ConnectorCallErrorKind = wire.status === 'needs_auth' ? 'needs_auth' : 'not_connected';
        return fail(kind, {
          status: wire.status,
          message: wire.lastError ?? `Connector "${connector}" refresh failed.`,
          authHint: wire.authHint,
        }, wire.schemaVersion);
      }
      toolDef = rt.tools.get(toolName);
      validationErrors = toolDef
        ? validateJsonSchema(toolDef.inputSchema, args)
        : [`Tool "${toolName}" does not exist on connector "${connector}".`];
    }

    if (!toolDef || validationErrors.length > 0) {
      return fail('schema_mismatch', {
        message: !toolDef
          ? `Tool "${toolName}" was not found on connector "${connector}".`
          : `Arguments failed schema validation for "${connector}.${toolName}".`,
        validationErrors: validationErrors.slice(0, 20).map(e => scrubConnectorText(e, rt.secrets).slice(0, 500)),
        ...boundedSchemaPayload(toolDef?.inputSchema, rt.secrets),
        schemaVersion: rt.schemaVersion,
        ...(!toolDef ? { availableTools: [...rt.tools.keys()].sort().slice(0, 20) } : {}),
      }, rt.schemaVersion);
    }
  }

  const dispatchOnce = async (currentTool: Tool, allowMidFlightRetry: boolean): Promise<ConnectorCallOutcome> => {
    // H7: Re-validate the planning read-only constraint against the actual refreshed tool definition
    // immediately before EVERY wire dispatch (including pre-dispatch reconnects, schema refreshes,
    // and mid-flight reconnects).
    if (params.requireReadOnly && !isReadOnlyTool(currentTool)) {
      return fail('schema_mismatch', {
        message:
          `Not while planning: connector tool "${connector}.${toolName}" is not read-only in the current catalog.`,
        schemaVersion: rt.schemaVersion,
      }, rt.schemaVersion);
    }

    const client = rt.client;
    if (!client) {
      const wire = host.toWireServer(rt);
      return fail(wire.status === 'needs_auth' ? 'needs_auth' : 'not_connected', {
        status: wire.status,
        message: wire.lastError ?? `Connector "${connector}" is not connected.`,
        authHint: wire.authHint,
      }, wire.schemaVersion);
    }

    const dispatchedGen = rt.generation;
    const dispatchedSecrets = rt.secrets;
    const dispatchedSchemaVersion = rt.schemaVersion;
    const wasReadOnly = isReadOnlyTool(currentTool);
    const attemptStartMs = host.now();
    const timeoutController = new AbortController();
    const onCallerAbort = () => timeoutController.abort(abortSignal?.reason);
    if (abortSignal) {
      if (abortSignal.aborted) timeoutController.abort(abortSignal.reason);
      else abortSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
    const timer = setTimeout(() => {
      timeoutController.abort(new Error(`Connector call timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();

    const activeSecrets = () =>
      dispatchedSecrets === rt.secrets ? rt.secrets : [dispatchedSecrets, rt.secrets];

    let raw: unknown;
    let resultSchemaVersion: string | null = dispatchedSchemaVersion;
    try {
      raw = await client.request(
        { method: 'tools/call', params: { name: toolName, arguments: args } },
        specTypeSchemas.CallToolResult,
        { timeout: timeoutMs, signal: timeoutController.signal },
      );
      const ownsOnResolve = host.ownsGeneration(rt, dispatchedGen) && rt.client === client;
      if (ownsOnResolve) {
        rt.lastCheckedAt = host.isoNow();
        rt.lastLatencyMs = Math.max(0, Math.round(host.now() - attemptStartMs));
      }
      resultSchemaVersion = ownsOnResolve ? rt.schemaVersion : dispatchedSchemaVersion;
    } catch (error) {
      const ownsConnection = host.ownsGeneration(rt, dispatchedGen);
      const clientClosed = rt.client !== client;
      const secretsForError = activeSecrets();
      const errorSchemaVersion = ownsConnection ? rt.schemaVersion : dispatchedSchemaVersion;

      if (ownsConnection) {
        rt.lastCheckedAt = host.isoNow();
        rt.lastLatencyMs = Math.max(0, Math.round(host.now() - attemptStartMs));
      }

      // Case E (local signal): Caller abort or local timeout timer — ALWAYS first, NEVER retry.
      if (abortSignal?.aborted || timeoutController.signal.aborted) {
        const isCallerAbort = Boolean(abortSignal?.aborted);
        if (!isCallerAbort && ownsConnection) {
          rt.status = 'degraded';
          rt.lastError = `Call to ${toolName} timed out after ${timeoutMs}ms.`;
          host.notifyChanged();
        }
        return fail('timeout', {
          message: isCallerAbort
            ? 'Connector call was aborted by caller.'
            : `Call to "${connector}.${toolName}" timed out after ${timeoutMs}ms. Not retried.`,
          timeoutMs,
        }, errorSchemaVersion);
      }

      // Case B: Exact JSON-RPC pre-execution rejection (-32601 / -32602) — check BEFORE regex heuristics.
      if (isSchemaOrMethodRejection(error)) {
        if (!retried && ownsConnection) {
          retried = true;
          await host.refreshTools(rt);
        }
        const stillOwnsAfterRefresh = host.ownsGeneration(rt, dispatchedGen);
        const updatedTool = stillOwnsAfterRefresh ? rt.tools.get(toolName) : currentTool;
        const schemaVer = stillOwnsAfterRefresh ? rt.schemaVersion : dispatchedSchemaVersion;
        return fail('schema_mismatch', {
          message: formatSafeError(error, secretsForError, 500) || 'Remote server rejected tool name or arguments.',
          ...boundedSchemaPayload(updatedTool?.inputSchema, secretsForError),
          schemaVersion: schemaVer,
          ...(stillOwnsAfterRefresh && !updatedTool
            ? { availableTools: [...rt.tools.keys()].sort().slice(0, 20) }
            : {}),
        }, schemaVer);
      }

      // Case E (protocol/SDK timeout or AbortError) — NEVER retry, even for read-only tools.
      const timeoutInfo = isTimeoutOrAbortError(error, abortSignal);
      if (timeoutInfo.isTimeout) {
        if (!timeoutInfo.isCallerAbort && ownsConnection) {
          rt.status = 'degraded';
          rt.lastError = `Call to ${toolName} timed out after ${timeoutMs}ms.`;
          host.notifyChanged();
        }
        return fail('timeout', {
          message: timeoutInfo.isCallerAbort
            ? 'Connector call was aborted by caller.'
            : `Call to "${connector}.${toolName}" timed out after ${timeoutMs}ms. Not retried.`,
          timeoutMs,
        }, errorSchemaVersion);
      }

      // Case F: Auth failure — NEVER retry.
      if (isAuthError(error)) {
        const safeAuthErr = formatSafeError(error, secretsForError, 500) || 'Authentication required.';
        const safeAuthHint = buildAuthHint(error, secretsForError);
        if (ownsConnection) {
          const authGen = rt.generation + 1;
          rt.generation = authGen;
          await host.closeClient(rt);
          if (host.ownsGeneration(rt, authGen)) {
            rt.tools.clear();
            rt.toolCount = 0;
            rt.schemaVersion = null;
            rt.status = 'needs_auth';
            rt.needsAuthReason = 'remote_auth';
            rt.lastError = safeAuthErr;
            rt.authHint = safeAuthHint;
            host.notifyChanged();
          }
        }
        return fail('needs_auth', {
          status: 'needs_auth',
          message: safeAuthErr,
          authHint: safeAuthHint,
        }, null);
      }

      // Case D: Mid-flight transport drop after dispatch.
      if (isTransportDropError(error, clientClosed) || (ownsConnection && !rt.client)) {
        const canJoinSiblingReconnect =
          !ownsConnection &&
          wasReadOnly &&
          allowMidFlightRetry &&
          !retried &&
          host.canJoinReconnect(rt, dispatchedGen);
        if (wasReadOnly && allowMidFlightRetry && !retried && (ownsConnection || canJoinSiblingReconnect)) {
          retried = true;
          if (ownsConnection) {
            await host.connect(rt, { fromMidFlightDrop: true });
          } else {
            await host.joinReconnect(rt, dispatchedGen);
          }
          if (host.isAttached(rt) && rt.status === 'connected' && rt.client) {
            const freshTool = rt.tools.get(toolName);
            const freshErrors = freshTool ? validateJsonSchema(freshTool.inputSchema, args) : ['Tool missing after reconnect'];
            if (freshTool && isReadOnlyTool(freshTool) && freshErrors.length === 0) {
              return dispatchOnce(freshTool, false);
            }
            return fail('schema_mismatch', {
              message: 'Connector reconnected, but tool schema or read-only annotation changed.',
              validationErrors: freshErrors.map(e => scrubConnectorText(e, rt.secrets).slice(0, 500)),
              ...boundedSchemaPayload(freshTool?.inputSchema, rt.secrets),
              schemaVersion: rt.schemaVersion,
            }, rt.schemaVersion);
          }
          const wire = host.toWireServer(rt);
          return fail(wire.status === 'needs_auth' ? 'needs_auth' : 'not_connected', {
            status: wire.status,
            message: wire.lastError ?? `Connector "${connector}" failed to reconnect.`,
            authHint: wire.authHint,
          }, wire.schemaVersion);
        }

        if (!ownsConnection) {
          return fail('not_connected', {
            status: 'disconnected',
            ...(wasReadOnly ? {} : { ambiguousMidFlight: true }),
            message: `Connector "${connector}" connection was replaced or removed while call was in flight.`,
          }, null, wasReadOnly ? undefined : { ambiguousMidFlight: true });
        }

        // Non-read-only, unannotated, destructive, or already retried: NEVER retry.
        rt.status = 'degraded';
        rt.lastError = formatSafeError(error, secretsForError, 500) || 'Connection dropped mid-flight.';
        if (!rt.client) {
          rt.tools.clear();
          rt.toolCount = 0;
          rt.schemaVersion = null;
        }
        host.notifyChanged();
        return fail('not_connected', {
          status: rt.status,
          ambiguousMidFlight: true,
          message:
            'Transport dropped mid-flight after request dispatch. Because this tool is not explicitly declared read-only, the call was NOT retried; remote execution state is unknown.',
          lastError: rt.lastError,
        }, rt.schemaVersion, { ambiguousMidFlight: true });
      }

      // Other non-auth runtime fault.
      const safeErr = formatSafeError(error, secretsForError, 500) || 'Connector call failed.';
      if (ownsConnection) {
        rt.status = 'degraded';
        rt.lastError = safeErr;
        host.notifyChanged();
      }
      return fail('tool_error', {
        status: ownsConnection ? rt.status : 'disconnected',
        message: safeErr,
      }, errorSchemaVersion);
    } finally {
      clearTimeout(timer);
      if (abortSignal) abortSignal.removeEventListener('abort', onCallerAbort);
    }

    // Remote invocation succeeded; local formatting/spilling runs strictly outside the remote error handler
    // so local disk failures never degrade a healthy connector or misreport remote execution status.
    const formatted = await formatCallOutput(raw, activeSecrets(), {
      dataDirectory: host.dataDirectory,
      conversationId: params.conversationId,
      keyPrefix: `connector-${connector}-${toolName}`,
      nowMs: host.now(),
      errorEnvelope: { connector, tool: toolName },
    });

    // Case F: Tool-level error (`isError === true`) — never retry.
    if (formatted.isError) {
      const textSummary = formatted.output
        .filter((b): b is { readonly type: 'text'; readonly text: string } => b.type === 'text')
        .map(b => b.text)
        .join('\n');
      return fail(
        'tool_error',
        {
          message: textSummary || 'Connector tool returned an error.',
        },
        resultSchemaVersion,
        formatted.truncated || formatted.spillError
          ? {
              ...(formatted.truncated ? { truncated: true, originalChars: formatted.originalChars } : {}),
              ...(formatted.spillPath ? { spillPath: formatted.spillPath } : {}),
              ...(formatted.spillError ? { spillError: formatted.spillError } : {}),
            }
          : undefined,
      );
    }

    return {
      output: formatted.output,
      details: {
        connector,
        tool: toolName,
        ok: true,
        latencyMs: Math.max(0, Math.round(host.now() - startMs)),
        ...(formatted.truncated
          ? {
              truncated: true,
              originalChars: formatted.originalChars,
              ...(formatted.spillPath ? { spillPath: formatted.spillPath } : {}),
            }
          : {}),
        ...(formatted.spillError ? { spillError: formatted.spillError } : {}),
        schemaVersion: resultSchemaVersion,
      },
    };
  };

  return dispatchOnce(toolDef, !retried);
}
