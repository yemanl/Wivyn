import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { EventSchema, HealthSchema, MAX_BODY_BYTES, WEB_ORIGIN } from '@wivyn/contracts';
import { startEngine } from '../apps/engine/src/server.js';

export async function smoke() {
  const server = await startEngine({ port: 0 });
  try {
    const address = server.address();
    assert.ok(address !== null && typeof address !== 'string');
    assert.equal(address.address, '127.0.0.1');
    const base = `http://127.0.0.1:${address.port}`;
    const health = await fetch(`${base}/health`, { headers: { Origin: WEB_ORIGIN } });
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('Access-Control-Allow-Origin'), WEB_ORIGIN);
    assert.deepEqual(HealthSchema.parse(await health.json()), { schemaVersion: 1, service: 'wivyn-engine', status: 'ok', runtime: 'not-implemented' });
    const submission = { schemaVersion: 1, requestId: randomUUID(), conversationId: randomUUID(), message: 'Smoke test' };
    const response = await fetch(`${base}/messages`, { method: 'POST', headers: { Origin: WEB_ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify(submission) });
    assert.equal(response.status, 501);
    const event = EventSchema.parse(await response.json());
    assert.equal(event.requestId, submission.requestId);
    assert.equal(event.conversationId, submission.conversationId);
    assert.equal(event.durable, false);
    assert.equal(event.payload.code, 'runtime_unavailable');
    assert.equal((await fetch(`${base}/health`, { headers: { Origin: 'https://untrusted.example' } })).status, 403);
    assert.equal((await fetch(`${base}/messages`, { method: 'POST', headers: { Origin: 'null', 'Content-Type': 'application/json' }, body: JSON.stringify(submission) })).status, 403);
    assert.equal(await new Promise<number | undefined>((resolve, reject) => {
      const req = request(`${base}/health`, { headers: { Host: `rebind.example:${address.port}` } }, res => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject); req.end();
    }), 403);
    const preflight = await fetch(`${base}/messages`, { method: 'OPTIONS', headers: { Origin: WEB_ORIGIN, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), 'POST');
    for (const [body, status] of [['{', 400], ['{}', 400], ['x'.repeat(MAX_BODY_BYTES + 1), 413]] satisfies [string, number][]) {
      assert.equal((await fetch(`${base}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).status, status);
    }
    assert.equal((await fetch(`${base}/messages`, { method: 'POST', body: '{}' })).status, 415);
    assert.equal((await fetch(`${base}/missing`)).status, 404);
    assert.equal((await fetch(`${base}/health`, { method: 'POST' })).status, 404);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

if (process.argv[1]?.endsWith('/smoke.ts')) {
  await smoke();
  process.stdout.write('API smoke passed. Health, unavailable runtime, validation, CORS, Host, body limits, and loopback binding verified.\n');
}
