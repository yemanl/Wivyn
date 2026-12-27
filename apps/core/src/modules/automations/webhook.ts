import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { EVENT_ID_MAX_CHARS, EVENT_INGEST_RESULT_LIMIT, ModuleError } from '@wivyn/protocol';
import { z } from 'zod';
import { isSecretKey } from './filter.js';
import type { AutomationEventDecision, AutomationRun } from './schema.js';

export type RoutineEvent = {
  readonly source: string;
  readonly type: string;
  readonly eventId: string;
  readonly subject?: string | null;
  readonly occurredAtMs: number;
  readonly payload: Record<string, unknown>;
  readonly metadata?: Record<string, string>;
};

export type EventIngestResult = {
  readonly decisions: readonly AutomationEventDecision[];
  readonly runs: readonly AutomationRun[];
  readonly deferredCount?: number;
  readonly cancelledCount?: number;
};

export type EventSink = {
  ingest(event: RoutineEvent, options?: { wait?: boolean }): Promise<EventIngestResult>;
};

export type EventSourceContext = {
  readonly now: () => number;
  readonly sink: EventSink;
  getCursor(sourceId: string): string | null;
  setCursor(sourceId: string, cursor: string | null): void;
};

export interface EventSource {
  readonly id: string;
  readonly label: string;
  start(ctx: EventSourceContext): Promise<void> | void;
  stop(): Promise<void> | void;
  poll?(): Promise<void>;
}

declare module '../../runtime/module.js' {
  interface ContributionPoints {
    'automations.eventSource': EventSource;
  }
}

export const MAX_WEBHOOK_BODY_BYTES = 64 * 1024;
const MAX_WEBHOOK_RESPONSE_BYTES = 512 * 1024;
const LOOPBACK_HOST = '127.0.0.1';
const RESERVED_METADATA_KEYS = new Set(['route']);

const WebhookRouteSchema = z.strictObject({
  secret: z.string().min(1).max(500).optional(),
  defaultEventType: z.string().min(1).max(200).optional(),
});

export const WebhookConfigSchema = z.strictObject({
  enabled: z.boolean().optional(),
  host: z.string().min(1).max(100).optional(),
  port: z.number().int().min(0).max(65_535).optional(),
  routes: z.record(z.string().min(1).max(100), WebhookRouteSchema).optional(),
});

export type WebhookRouteConfig = z.infer<typeof WebhookRouteSchema>;
export type WebhookConfig = z.infer<typeof WebhookConfigSchema>;

function singleHeader(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name.toLowerCase()];
  if (typeof value === 'string') return value.trim() || undefined;
  if (Array.isArray(value) && value.length > 0) return value[0]?.trim() || undefined;
  return undefined;
}

function verifyHmacSha256(secret: string, rawBody: Buffer, signatureHeader: string | undefined): boolean {
  if (!signatureHeader) return false;
  const normalized = signatureHeader.startsWith('sha256=')
    ? signatureHeader.slice('sha256='.length).trim()
    : signatureHeader.trim();
  if (!/^[0-9a-fA-F]{64}$/.test(normalized)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const actual = Buffer.from(normalized, 'hex');
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

function sanitizeWebhookMetadata(req: IncomingMessage, route: string): Record<string, string> {
  const metadata: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(req.headers)) {
    const key = rawKey.toLowerCase();
    if (RESERVED_METADATA_KEYS.has(key) || isSecretKey(key)) continue;
    if (rawVal === undefined) continue;
    const val = Array.isArray(rawVal) ? rawVal.join(', ') : rawVal;
    if (val) metadata[key] = val.slice(0, 500);
  }
  metadata.route = route;
  return metadata;
}

function readBoundedBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      total += buf.length;
      if (total > maxBytes) {
        settled = true;
        reject(new Error('payload_too_large'));
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });
    req.on('error', err => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  if (res.writableEnded) return;
  const text = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    ...extraHeaders,
  });
  res.end(text);
}

/**
 * Built-in loopback-only webhook EventSource configured via `<home>/webhooks.json` (or injected config in tests).
 * Disabled by default when `<home>/webhooks.json` does not exist or `enabled !== true`.
 */
export class WebhookEventSource implements EventSource {
  readonly id = 'webhook';
  readonly label = 'Local Webhook Listener';

  private server: Server | null = null;
  private boundAddress: { host: string; port: number } | null = null;
  private stopping = false;
  private readonly inFlightRequests = new Set<Promise<void>>();
  private readonly configPath?: string;
  private readonly explicitConfig?: WebhookConfig;

  constructor(options: { home?: string; config?: WebhookConfig } = {}) {
    if (options.config) {
      this.explicitConfig = options.config;
    } else if (options.home) {
      this.configPath = join(options.home, 'webhooks.json');
    }
  }

  address(): { host: string; port: number } | null {
    return this.boundAddress;
  }

  private async loadConfig(): Promise<WebhookConfig | null> {
    if (this.explicitConfig) {
      return WebhookConfigSchema.parse(this.explicitConfig);
    }
    if (!this.configPath || !existsSync(this.configPath)) return null;
    try {
      const raw = await readFile(this.configPath, 'utf8');
      return WebhookConfigSchema.parse(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  async start(ctx: EventSourceContext): Promise<void> {
    if (this.server) return;
    const config = await this.loadConfig();
    if (!config || !config.enabled) return;

    const host = config.host ?? LOOPBACK_HOST;
    if (host !== LOOPBACK_HOST) {
      throw new Error(`webhook_non_loopback_host_rejected: ${host}`);
    }
    const port = config.port ?? 0;
    const routes = config.routes ?? {};

    this.stopping = false;
    const server = createServer((req, res) => {
      const task = this.handleRequest(req, res, routes, ctx).catch(error => {
        if (
          error instanceof ModuleError &&
          (error.code === 'automations_stopping' ||
            error.code === 'automation_deferred_queue_full' ||
            error.code === 'automation_busy')
        ) {
          sendJson(res, 503, { error: error.code, retryable: true }, { 'Retry-After': '1' });
          return;
        }
        if (error instanceof ModuleError && error.code === 'invalid_event_id') {
          sendJson(res, 400, { error: 'event_id_too_long' });
          return;
        }
        sendJson(res, 500, { error: 'internal_error' });
      });
      this.inFlightRequests.add(task);
      void task.finally(() => {
        this.inFlightRequests.delete(task);
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, LOOPBACK_HOST, () => {
        server.off('error', reject);
        resolve();
      });
    });

    const addr = server.address();
    if (!addr || typeof addr !== 'object' || addr.address !== LOOPBACK_HOST) {
      await new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      throw new Error(`webhook_non_loopback_host_rejected: ${typeof addr === 'object' && addr ? addr.address : 'unknown'}`);
    }
    this.boundAddress = { host: addr.address, port: addr.port };
    this.server = server;
  }

  stopAccepting(): void {
    this.stopping = true;
    const server = this.server;
    if (server) {
      try {
        server.close();
      } catch {
        // Ignore if already closing.
      }
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const server = this.server;
    this.server = null;
    this.boundAddress = null;
    if (!server) return;
    const closed = new Promise<void>(resolve => {
      server.close(() => resolve());
    });
    if (this.inFlightRequests.size > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const grace = new Promise<void>(resolve => {
        timer = setTimeout(resolve, 1_500);
        timer.unref?.();
      });
      try {
        await Promise.race([Promise.allSettled([...this.inFlightRequests]), grace]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
    await closed;
  }

  private async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
    routes: Record<string, WebhookRouteConfig>,
    ctx: EventSourceContext,
  ): Promise<void> {
    if (this.stopping) {
      sendJson(res, 503, { error: 'automations_stopping', retryable: true }, { 'Retry-After': '1' });
      return;
    }
    const urlPath = (req.url ?? '').split('?')[0] ?? '';
    const match = /^\/hooks\/([^/]+)$/.exec(urlPath);
    if (!match) {
      sendJson(res, 404, { error: 'not_found' });
      return;
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'method_not_allowed' });
      return;
    }

    let route: string;
    try {
      route = decodeURIComponent(match[1]!);
    } catch {
      sendJson(res, 400, { error: 'invalid_route' });
      return;
    }

    if (!Object.hasOwn(routes, route)) {
      sendJson(res, 404, { error: 'unknown_route' });
      return;
    }
    const routeConfig = routes[route]!;

    let rawBody: Buffer;
    try {
      rawBody = await readBoundedBody(req, MAX_WEBHOOK_BODY_BYTES);
    } catch (error) {
      if (error instanceof Error && error.message === 'payload_too_large') {
        sendJson(res, 413, { error: 'payload_too_large' }, { Connection: 'close' });
        req.resume();
        return;
      }
      sendJson(res, 400, { error: 'body_read_failed' });
      return;
    }

    if (routeConfig.secret) {
      const signature =
        singleHeader(req, 'x-wivyn-signature-256') ?? singleHeader(req, 'x-hub-signature-256');
      if (!verifyHmacSha256(routeConfig.secret, rawBody, signature)) {
        sendJson(res, 401, { error: 'invalid_signature' });
        return;
      }
    }

    let parsedBody: unknown;
    try {
      parsedBody = rawBody.length === 0 ? {} : JSON.parse(rawBody.toString('utf8'));
    } catch {
      sendJson(res, 400, { error: 'invalid_json' });
      return;
    }
    if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
      sendJson(res, 400, { error: 'json_object_required' });
      return;
    }
    const payload = parsedBody as Record<string, unknown>;

    const bodyType = typeof payload.type === 'string' && payload.type.trim() ? payload.type.trim() : undefined;
    const type = (
      singleHeader(req, 'x-wivyn-event-type') ??
      singleHeader(req, 'x-github-event') ??
      bodyType ??
      routeConfig.defaultEventType ??
      route
    ).slice(0, 200);

    const headerEventId =
      singleHeader(req, 'x-wivyn-event-id') ??
      singleHeader(req, 'x-github-delivery') ??
      singleHeader(req, 'idempotency-key');
    if (headerEventId !== undefined && headerEventId.length > EVENT_ID_MAX_CHARS) {
      sendJson(res, 400, { error: 'event_id_too_long' });
      return;
    }
    const eventId =
      headerEventId ??
      `sha256:${createHash('sha256').update(route).update('\0').update(type).update('\0').update(rawBody).digest('hex')}`;

    const subject = typeof payload.subject === 'string' ? payload.subject.slice(0, 500) : null;
    const metadata = sanitizeWebhookMetadata(req, route);

    const event: RoutineEvent = {
      source: this.id,
      type,
      eventId,
      subject,
      occurredAtMs: ctx.now(),
      payload,
      metadata,
    };

    const result = await ctx.sink.ingest(event, { wait: false });
    const totalDecisions = result.decisions.length;
    const deferredCount = result.deferredCount ?? 0;
    const boundedDecisions: Array<{
      automationId: string;
      decision: AutomationEventDecision['decision'];
      reason: string;
      runId: string | null;
    }> = [];
    let usedBytes = Buffer.byteLength(
      JSON.stringify({
        accepted: true,
        eventId,
        type,
        totalDecisions,
        ...(deferredCount > 0 ? { deferredCount } : {}),
        truncated: true,
        decisions: [],
      }),
      'utf8',
    );
    for (const d of result.decisions) {
      if (boundedDecisions.length >= EVENT_INGEST_RESULT_LIMIT) break;
      const summary = {
        automationId: d.automationId,
        decision: d.decision,
        reason: d.reason,
        runId: d.runId,
      };
      const entryBytes = Buffer.byteLength(JSON.stringify(summary), 'utf8') + 1;
      if (usedBytes + entryBytes > MAX_WEBHOOK_RESPONSE_BYTES) break;
      boundedDecisions.push(summary);
      usedBytes += entryBytes;
    }
    const truncated = boundedDecisions.length < totalDecisions;
    sendJson(res, 202, {
      accepted: true,
      eventId,
      type,
      totalDecisions,
      ...(deferredCount > 0 ? { deferredCount } : {}),
      truncated,
      decisions: boundedDecisions,
    });
  }
}
