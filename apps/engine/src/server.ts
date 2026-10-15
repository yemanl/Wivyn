import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { HealthSchema, MAX_BODY_BYTES, SubmissionSchema, WEB_ORIGIN } from '@wivyn/contracts';
import { AdmissionError, openAgent, PrivateTransportRequiredError } from './agent.js';
import type { Agent } from './agent.js';

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(JSON.stringify(body));
}

async function handle(request: IncomingMessage, response: ServerResponse, port: number, agent: Agent) {
  if (await agent.requiresPrivateTransport()) { json(response, 403, { error: 'private_transport_required' }); return; }
  if (request.headers.host !== `127.0.0.1:${port}`) {
    json(response, 403, { error: 'untrusted_host' });
    return;
  }
  const origin = request.headers.origin;
  if (origin !== undefined && origin !== WEB_ORIGIN) {
    json(response, 403, { error: 'untrusted_origin' });
    return;
  }
  if (origin === WEB_ORIGIN) {
    response.setHeader('Access-Control-Allow-Origin', WEB_ORIGIN);
    response.setHeader('Vary', 'Origin');
  }
  if (request.method === 'OPTIONS' && request.url === '/messages') {
    response.setHeader('Access-Control-Allow-Methods', 'POST');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.method === 'GET' && request.url === '/health') {
    json(response, 200, HealthSchema.parse({ schemaVersion: 1, service: 'wivyn-engine', status: 'ok', runtime: 'pi-durable', agent: agent.readiness() }));
    return;
  }
  if (request.method === 'GET' && request.url === '/conversation') {
    try {
      const snapshot = await agent.snapshot();
      if (await agent.requiresPrivateTransport()) json(response, 403, { error: 'private_transport_required' });
      else json(response, 200, snapshot);
    }
    catch { json(response, 503, { error: 'runtime_unavailable' }); }
    return;
  }
  if (request.method !== 'POST' || request.url !== '/messages') {
    json(response, 404, { error: 'not_found' });
    return;
  }
  if (request.headers['content-type']?.split(';')[0]?.trim() !== 'application/json') {
    json(response, 415, { error: 'json_required' });
    return;
  }
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > MAX_BODY_BYTES) {
      json(response, 413, { error: 'body_too_large' });
      return;
    }
    chunks.push(buffer);
  }
  let input: unknown;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    json(response, 400, { error: 'invalid_json' });
    return;
  }
  const submission = SubmissionSchema.safeParse(input);
  if (!submission.success) {
    json(response, 400, { error: 'invalid_submission' });
    return;
  }
  try {
    if (await agent.requiresPrivateTransport()) { json(response, 403, { error: 'private_transport_required' }); return; }
    if (agent.readiness() === 'ready' && submission.data.conversationId !== (await agent.snapshot()).conversationId) throw new AdmissionError(404, 'unknown_conversation');
    json(response, 202, await agent.submit(submission.data, 'http'));
  } catch (error) {
    if (error instanceof AdmissionError) json(response, error.status, { error: error.code });
    else json(response, 503, { error: 'runtime_unavailable' });
  }
}

export async function startEngine({ port = 4318, agent: suppliedAgent, dataDirectory }: { port?: number; agent?: Agent; dataDirectory?: string } = {}) {
  const agent = suppliedAgent ?? await openAgent({ transport: 'http', ...(dataDirectory === undefined ? {} : { dataDirectory }) });
  try {
    if (await agent.requiresPrivateTransport() !== false) throw new PrivateTransportRequiredError();
  } catch (error) { await agent.close(); throw error; }
  const server = createServer((request, response) => {
    const address = server.address();
    if (address === null || typeof address === 'string') return;
    void handle(request, response, address.port, agent).catch(() => {
      if (!response.headersSent) json(response, 400, { error: 'request_failed' });
      else response.destroy();
    });
  });
  server.requestTimeout = 5_000;
  server.headersTimeout = 5_000;
  server.maxHeadersCount = 32;
  try { await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  }); } catch (error) { await agent.close(); throw error; }
  server.once('close', () => { void agent.close(); });
  return Object.assign(server, { async shutdown() {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await agent.close();
  } });
}
