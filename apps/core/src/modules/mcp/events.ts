import { createHash } from 'node:crypto';
import { EVENT_ID_MAX_CHARS, ModuleError } from '@wivyn/protocol';
import { isSecretKey } from '../../runtime/mind-secrets.js';
import { canonical } from '../../runtime/mind-store.js';
import type { EventIngestResult, EventSink, EventSource, EventSourceContext, RoutineEvent } from '../automations/webhook.js';
import { SERVER_NAME_RE } from './config.js';
import {
  type ConnectorSecretBag,
  scrubConnectorText,
  scrubConnectorValue,
} from './secrets.js';
import type { ConnectorEventInput } from './types.js';

export const CONNECTOR_EVENT_BUFFER_MAX = 128;

const IGNORED_NOTIFICATION_METHODS = new Set([
  'notifications/progress',
  'notifications/cancelled',
  'notifications/message',
]);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deterministicEventId(
  connector: string,
  type: string,
  subject: string | null,
  payload: Record<string, unknown>,
): string {
  const digest = createHash('sha256')
    .update(canonical([connector, type, subject ?? '', payload]))
    .digest('hex')
    .slice(0, 24);
  const prefix = `connector:${connector}:${type}:sha256:`;
  const maxPrefix = EVENT_ID_MAX_CHARS - digest.length;
  return `${prefix.slice(0, maxPrefix)}${digest}`;
}

function sanitizeMetadata(
  raw: Record<string, unknown> | undefined,
  secrets?: ConnectorSecretBag,
): Record<string, string> | undefined {
  if (!raw) return undefined;
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (FORBIDDEN_KEYS.has(key) || isSecretKey(key)) continue;
    const scrubbedKey = scrubConnectorText(key, secrets);
    if (FORBIDDEN_KEYS.has(scrubbedKey)) continue;
    if (val === undefined || val === null) continue;
    const str = typeof val === 'string' ? val : JSON.stringify(val);
    if (!str) continue;
    out[scrubbedKey] = scrubConnectorText(str, secrets).slice(0, 500);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function extractExplicitEventId(params: Record<string, unknown>): string | undefined {
  const meta = isRecord(params._meta) ? params._meta : undefined;
  const candidates = [meta?.eventId, params.eventId, params.id];
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed) return trimmed;
    }
  }
  return undefined;
}

export type NormalizeNotificationOptions = {
  readonly nowMs: number;
  readonly secrets?: ConnectorSecretBag | undefined;
  readonly toolsChanged?: {
    readonly toolCount: number;
    readonly previousSchemaVersion: string | null;
    readonly schemaVersion: string | null;
  } | undefined;
};

/**
 * Normalizes an inbound MCP server notification into a secret-scrubbed `RoutineEvent`
 * ready for M4 `automations` ingestion. Returns `null` for ignored high-frequency methods.
 */
export function normalizeNotification(
  connector: string,
  method: string,
  rawParams: unknown,
  options: NormalizeNotificationOptions,
): RoutineEvent | null {
  if (!method.startsWith('notifications/') || IGNORED_NOTIFICATION_METHODS.has(method)) {
    return null;
  }
  const params = isRecord(rawParams) ? rawParams : {};
  const explicitRaw = extractExplicitEventId(params);
  const explicitScrubbed = explicitRaw
    ? scrubConnectorText(explicitRaw, options.secrets).trim()
    : undefined;
  const explicitEventId =
    explicitScrubbed && explicitScrubbed.length <= EVENT_ID_MAX_CHARS ? explicitScrubbed : undefined;

  const source = `connector:${connector}`;
  let type: string;
  let subject: string | null = null;
  let payload: Record<string, unknown>;
  let eventId: string;

  const rawMeta = isRecord(params._meta) ? params._meta : undefined;
  const rawMetadataParam = isRecord(params.metadata) ? params.metadata : undefined;
  const combinedMeta: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  if (rawMeta) {
    for (const [k, v] of Object.entries(rawMeta)) {
      if (k !== 'eventId' && !FORBIDDEN_KEYS.has(k)) combinedMeta[k] = v;
    }
  }
  if (rawMetadataParam) {
    for (const [k, v] of Object.entries(rawMetadataParam)) {
      if (!FORBIDDEN_KEYS.has(k)) combinedMeta[k] = v;
    }
  }
  const metadata = sanitizeMetadata(
    Object.keys(combinedMeta).length > 0 ? combinedMeta : undefined,
    options.secrets,
  );

  if (method === 'notifications/resources/updated') {
    type = 'resource.updated';
    const rawUri = typeof params.uri === 'string' ? params.uri : '';
    const uri = scrubConnectorText(rawUri, options.secrets);
    subject = uri ? uri.slice(0, 500) : null;
    const extra: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(params)) {
      if (key === 'uri' || key === '_meta' || key === 'metadata' || FORBIDDEN_KEYS.has(key)) continue;
      extra[key] = val;
    }
    const sanitizedExtra = scrubConnectorValue(extra, options.secrets, { redactSecretKeys: true });
    payload = { ...sanitizedExtra, connector, uri };
    eventId = explicitEventId ?? deterministicEventId(connector, type, subject, payload);
  } else if (method === 'notifications/resources/list_changed') {
    type = 'resources.list_changed';
    payload = { connector };
    eventId = explicitEventId ?? deterministicEventId(connector, type, subject, payload);
  } else if (method === 'notifications/tools/list_changed') {
    type = 'tools.list_changed';
    const prev = options.toolsChanged?.previousSchemaVersion ?? null;
    const next = options.toolsChanged?.schemaVersion ?? null;
    const toolCount = options.toolsChanged?.toolCount ?? 0;
    payload = {
      connector,
      toolCount,
      previousSchemaVersion: prev,
      schemaVersion: next,
    };
    const defaultId = `connector:${connector}:tools.list_changed:${prev ?? 'none'}->${next ?? 'none'}`;
    eventId =
      explicitEventId ??
      (defaultId.length <= EVENT_ID_MAX_CHARS
        ? defaultId
        : deterministicEventId(connector, type, subject, payload));
  } else {
    type = method.slice('notifications/'.length).replaceAll('/', '.').slice(0, 200);
    if (!type) return null;
    if (typeof params.subject === 'string' && params.subject.trim()) {
      subject = scrubConnectorText(params.subject.trim(), options.secrets).slice(0, 500);
    }
    const extra: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(params)) {
      if (key === '_meta' || key === 'metadata' || FORBIDDEN_KEYS.has(key)) continue;
      extra[key] = val;
    }
    const sanitizedExtra = scrubConnectorValue(extra, options.secrets, { redactSecretKeys: true });
    payload = { ...sanitizedExtra, connector };
    eventId = explicitEventId ?? deterministicEventId(connector, type, subject, payload);
  }

  return {
    source,
    type,
    eventId,
    subject,
    occurredAtMs: options.nowMs,
    payload,
    ...(metadata ? { metadata } : {}),
  };
}

/** Normalizes and redacts a programmatic connector event for M4 `automations` ingestion. */
export function buildProgrammaticEvent(
  input: ConnectorEventInput,
  nowMs: number,
  secrets?: ConnectorSecretBag,
): RoutineEvent {
  const connector = input.connector.trim();
  const type = input.type.trim().slice(0, 200);
  if (!connector || !SERVER_NAME_RE.test(connector) || !type) {
    throw new ModuleError('invalid_connector_event');
  }
  if (input.eventId !== undefined && input.eventId.length > EVENT_ID_MAX_CHARS) {
    throw new ModuleError('invalid_event_id');
  }
  const subject =
    typeof input.subject === 'string' && input.subject.trim()
      ? scrubConnectorText(input.subject.trim(), secrets).slice(0, 500)
      : null;
  const sanitizedPayload = scrubConnectorValue(
    { ...(input.payload ?? {}), connector },
    secrets,
    { redactSecretKeys: true },
  );
  const metadata = sanitizeMetadata(input.metadata, secrets);
  const rawExplicitId = input.eventId?.trim();
  const explicitId = rawExplicitId ? scrubConnectorText(rawExplicitId, secrets).trim() : undefined;
  if (explicitId !== undefined && explicitId.length > EVENT_ID_MAX_CHARS) {
    throw new ModuleError('invalid_event_id');
  }
  const eventId =
    explicitId && explicitId.length > 0
      ? explicitId
      : deterministicEventId(connector, type, subject, sanitizedPayload);

  return {
    source: `connector:${connector}`,
    type,
    eventId,
    subject,
    occurredAtMs: input.occurredAtMs ?? nowMs,
    payload: sanitizedPayload,
    ...(metadata ? { metadata } : {}),
  };
}

type BufferedEntry = {
  readonly event: RoutineEvent;
  readonly wait: boolean;
  readonly resolve?: (result: EventIngestResult | null) => void;
  readonly reject?: (error: unknown) => void;
};

/**
 * `automations.eventSource` contribution bridging inbound MCP notifications and programmatic
 * connector events into M4 `automations`, with a bounded pre-ready FIFO buffer.
 */
export class ConnectorEventSource implements EventSource {
  readonly id = 'connector';
  readonly label = 'MCP Connector Events';

  private sink: EventSink | null = null;
  private stopped = false;
  private readonly buffer: BufferedEntry[] = [];

  async start(ctx: EventSourceContext): Promise<void> {
    this.stopped = false;
    const sink = ctx.sink;
    while (!this.stopped && this.buffer.length > 0) {
      const item = this.buffer.shift()!;
      try {
        const result = await sink.ingest(item.event, { wait: item.wait });
        item.resolve?.(result);
      } catch (error) {
        if (item.reject) item.reject(error);
      }
    }
    if (!this.stopped) {
      this.sink = sink;
    }
  }

  stop(): void {
    this.stopped = true;
    this.sink = null;
    const queued = this.buffer.splice(0, this.buffer.length);
    for (const item of queued) {
      item.resolve?.(null);
    }
  }

  async emit(
    event: RoutineEvent,
    options?: { readonly wait?: boolean },
  ): Promise<EventIngestResult | null> {
    if (this.stopped) return null;
    if (this.sink) {
      return this.sink.ingest(event, options);
    }
    if (this.buffer.length >= CONNECTOR_EVENT_BUFFER_MAX) {
      const dropped = this.buffer.shift();
      dropped?.resolve?.(null);
    }
    if (options?.wait) {
      return new Promise<EventIngestResult | null>((resolve, reject) => {
        this.buffer.push({ event, wait: true, resolve, reject });
      });
    }
    this.buffer.push({ event, wait: false });
    return null;
  }

  bufferedCount(): number {
    return this.buffer.length;
  }
}
