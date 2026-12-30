import { createServer } from 'node:http';
import { performance } from 'node:perf_hooks';
import type { ProviderApi } from '@wivyn/protocol';
import { isMeteredRequest, usageOf } from '../../../apps/core/src/testing/eval.js';
export type LiveUsage = {
  kind: 'mind' | 'judge' | 'conversation';
  inputTokens: number | null;
  outputTokens: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  httpStatus?: number;
  elapsedMs?: number;
};
const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
function payloads(text: string) {
  const result: Record<string, unknown>[] = [];
  for (const raw of [
    text,
    ...text
      .split(/\r?\n/)
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trim()),
  ]) {
    try {
      const parsed = object(JSON.parse(raw));
      if (parsed) result.push(parsed);
    } catch {}
  }
  return result;
}
function cacheUsage(text: string) {
  let read: number | null = null;
  let write: number | null = null;
  for (const p of payloads(text)) {
    const usage =
      object(p.usage) ??
      object(object(p.response)?.usage) ??
      object(object(p.message)?.usage) ??
      object(p.usageMetadata);
    if (!usage) continue;
    const promptDetails = object(usage.prompt_tokens_details);
    const details = promptDetails ?? object(usage.input_tokens_details);
    read =
      number(usage.cache_read_input_tokens) ??
      number(details?.cached_tokens) ??
      number(usage.cachedContentTokenCount) ??
      read;
    write =
      number(usage.cache_creation_input_tokens) ??
      number(promptDetails?.cache_creation_input_tokens) ??
      number(promptDetails?.cache_write_tokens) ??
      number(details?.cache_creation_input_tokens) ??
      number(details?.cache_write_tokens) ??
      write;
  }
  return { cacheRead: read, cacheWrite: write };
}
const quotaPattern = /insufficient_quota|quota_exceeded|resource_exhausted/i;
const quotaError = (text: string) =>
  payloads(text).some(p => quotaPattern.test(JSON.stringify(p.error ?? object(p.response)?.error ?? null)));
export async function liveMeter(
  target: URL,
  api: ProviderApi,
  { stopOnLimit = false }: { stopOnLimit?: boolean } = {},
) {
  const calls: LiveUsage[] = [];
  let blocked: number | null = null;
  const active = new Set<AbortController>();
  const update = (call: LiveUsage | undefined, text: string, startedAt?: number) => {
    if (call) {
      const usage = usageOf(text, api);
      const elapsedMs =
        call.elapsedMs !== undefined
          ? call.elapsedMs
          : startedAt !== undefined
            ? Math.max(0, Math.round(performance.now() - startedAt))
            : undefined;
      Object.assign(call, {
        inputTokens: usage?.inputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        ...cacheUsage(text),
        ...(elapsedMs !== undefined ? { elapsedMs } : {}),
      });
    }
  };
  const server = createServer(async (request, response) => {
    let text = '';
    let status = 0;
    let call: LiveUsage | undefined;
    let controller: AbortController | undefined;
    let startedAt: number | undefined;
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks);
      if (stopOnLimit && blocked !== null) {
        response.writeHead(blocked);
        response.end('{}');
        return;
      }
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (typeof value === 'string' && !['host', 'connection', 'content-length', 'accept-encoding'].includes(name)) {
          headers.set(name, value);
        }
      }
      if (isMeteredRequest(request.method, request.url, api)) {
        const raw = body.toString('utf8');
        const kind = raw.includes('I review a settled batch')
          ? 'mind'
          : raw.includes('You evaluate a public synthetic memory test')
            ? 'judge'
            : 'conversation';
        startedAt = performance.now();
        call = { kind, inputTokens: null, outputTokens: null, cacheRead: null, cacheWrite: null };
        calls.push(call);
      }
      controller = new AbortController();
      active.add(controller);
      response.on('close', () => {
        if (!response.writableEnded) controller?.abort();
      });
      const upstream = await fetch(new URL(request.url ?? '/', target.origin), {
        method: request.method ?? 'GET',
        headers,
        ...(body.length ? { body } : {}),
        redirect: 'error',
        signal: controller.signal,
      });
      status = upstream.status;
      if (call) call.httpStatus = status;
      if ([402, 403, 429].includes(status)) blocked = status;
      response.writeHead(
        status,
        Object.fromEntries(
          [...upstream.headers].filter(
            ([name]) => !['content-encoding', 'content-length', 'transfer-encoding'].includes(name),
          ),
        ),
      );
      const decoder = new TextDecoder();
      if (upstream.body) {
        for await (const part of upstream.body) {
          response.write(part);
          text += decoder.decode(part, { stream: true });
          // Some gateways keep SSE open after DONE while the model client has already returned.
          if (text.includes('[DONE]')) update(call, text, startedAt);
        }
      }
      text += decoder.decode();
      response.end();
    } catch {
      if (!response.headersSent) response.writeHead(502);
      response.end();
    } finally {
      update(call, text, startedAt);
      if ((status >= 400 && quotaPattern.test(text)) || quotaError(text)) blocked = status || 502;
      if (controller) active.delete(controller);
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('meter_unavailable');
  return {
    calls,
    blocked: () => blocked,
    baseUrl: `http://127.0.0.1:${address.port}${target.pathname.replace(/\/$/, '')}`,
    async close() {
      for (const controller of active) controller.abort();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
