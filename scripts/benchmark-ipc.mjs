import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { setTimeout as pause } from 'node:timers/promises';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { cpus, freemem, loadavg, platform, release, tmpdir, totalmem, arch } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { DesktopResponseSchema } from '@wivyn/contracts/desktop';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
assert.ok(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === '--extended'), 'Usage: node scripts/benchmark-ipc.mjs [--extended]');
const extended = process.argv[2] === '--extended';
const output = join(root, 'docs/evidence/issue-9/ipc', ...(extended ? ['extended'] : []));
const startedAt = new Date().toISOString();
const initialLoad = loadavg();
const artifactHashes = Object.fromEntries(await Promise.all([
  'apps/engine/dist/desktop.js', 'apps/engine/dist/agent.js', 'packages/contracts/dist/desktop.js',
  'scripts/benchmark-ipc.mjs',
].map(async file => [file, createHash('sha256').update(await readFile(join(root, file))).digest('hex')])));
const rows = [];
const runs = [];
let errors = 0;
const percentile = (samples, quantile) => [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * quantile) - 1];

function engine(directory, provider = {}) {
  const child = spawn(process.execPath, [join(root, 'apps/engine/dist/desktop.js')], {
    cwd: root, env: { WIVYN_DATA_DIRECTORY: directory, ...provider }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let diagnostics = '';
  const pending = new Map();
  const exited = new Promise(resolveExit => child.once('exit', (code, signal) => resolveExit({ code, signal })));
  const reader = createInterface({ input: child.stdout });
  const rejectPending = error => {
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
    pending.clear();
  };
  child.stderr.on('data', chunk => { diagnostics += String(chunk); });
  child.stdin.on('error', rejectPending);
  child.once('error', rejectPending);
  child.once('exit', () => rejectPending(new Error('Engine ended before correlated response')));
  reader.on('line', line => {
    try {
      const response = DesktopResponseSchema.parse(JSON.parse(line));
      const entry = pending.get(response.requestId);
      assert.ok(entry, 'Unknown or duplicate response UUID');
      assert.equal(response.type, entry.type);
      if (response.type === 'health') assert.equal(response.payload.agent, provider.WIVYN_MODEL_ENABLED ? 'ready' : 'not_configured');
      if (response.type === 'snapshot') {
        assert.equal(response.payload.requests.length, entry.expectedRows);
        if (!provider.WIVYN_MODEL_ENABLED && entry.expectedRows > 0) {
          for (const row of response.payload.requests) {
            assert.equal(row.message, 'M'.repeat(1_000));
            assert.deepEqual(row.outcome, { status: 'answered', answer: 'A'.repeat(1_000) });
          }
        }
      }
      const elapsedMs = Number(process.hrtime.bigint() - entry.start) / 1e6;
      pending.delete(response.requestId);
      clearTimeout(entry.timer);
      entry.resolve({ elapsedMs, requestBytes: entry.requestBytes, responseBytes: Buffer.byteLength(line) + 1, response });
    } catch (error) { errors++; rejectPending(error); child.kill('SIGTERM'); }
  });
  const request = (type, payload = {}, expectedRows) => new Promise((resolveResponse, reject) => {
    const requestId = randomUUID();
    const frame = JSON.stringify({ schemaVersion: 1, requestId, type, payload }) + '\n';
    const start = process.hrtime.bigint();
    const timer = setTimeout(() => { errors++; rejectPending(new Error('IPC benchmark response timeout')); child.kill('SIGTERM'); }, 5_000);
    pending.set(requestId, { type, start, timer, resolve: resolveResponse, reject, expectedRows, requestBytes: Buffer.byteLength(frame) });
    child.stdin.write(frame);
  });
  return { request, async close(graceful = false) {
    if (child.exitCode === null && !child.killed) {
      if (graceful) await request('shutdown');
      else child.kill('SIGTERM');
    }
    const result = await exited;
    reader.close();
    if (graceful) { assert.deepEqual(result, { code: 0, signal: null }); assert.equal(diagnostics.includes('protocol or lifecycle failure'), false); }
  } };
}

const preparation = [];
async function prepareModerate(directory) {
  let providerCalls = 0;
  const gateway = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions' || request.headers.authorization !== 'Bearer synthetic-benchmark-key') {
      response.writeHead(403); response.end(); return;
    }
    for await (const _ of request) {} // Synthetic data only; never log prompts.
    providerCalls++;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const chunk = { id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta: { role: 'assistant', content: 'A'.repeat(1_000) }, finish_reason: null }] };
    response.end(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  gateway.requestTimeout = 5_000;
  gateway.headersTimeout = 5_000;
  await new Promise(resolveListen => gateway.listen(0, '127.0.0.1', resolveListen));
  const address = gateway.address();
  assert.ok(address && typeof address !== 'string');
  const client = engine(directory, { WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'synthetic-benchmark-key' });
  try {
    await client.request('handshake');
    const initial = await client.request('snapshot', {}, 0);
    const conversationId = initial.response.payload.conversationId;
    for (let index = 0; index < 32; index++) {
      await client.request('submit', { conversationId, message: 'M'.repeat(1_000) });
      let finished = false;
      for (let attempt = 0; attempt < 200; attempt++) {
        const result = await client.request('snapshot', {}, index + 1);
        if (result.response.payload.requests.every(row => row.outcome.status === 'answered' && row.outcome.answer === 'A'.repeat(1_000))) { finished = true; break; }
        await pause(10);
      }
      assert.ok(finished, 'Synthetic answer preparation failed');
    }
    assert.equal(providerCalls, 32);
    await client.close(true);
    return { rows: 32, inputCharactersPerRow: 1_000, answerCharactersPerRow: 1_000, providerCalls, preparationTimed: false, providerDuringMeasurement: false };
  } finally {
    await client.close();
    gateway.closeAllConnections();
    await new Promise(resolveClose => gateway.close(resolveClose));
  }
}

const workloads = extended ? [
  { name: 'health-small', type: 'health', concurrency: 8, snapshotRows: 0 },
  { name: 'snapshot-small', type: 'snapshot', concurrency: 8, snapshotRows: 0 },
  { name: 'snapshot-moderate', type: 'snapshot', concurrency: 8, snapshotRows: 32 },
] : [{ name: 'health-small', type: 'health', concurrency: 1, snapshotRows: 0 }];
for (const workload of workloads) {
  for (let repeat = 1; repeat <= 3; repeat++) {
    for (const count of [100, 1_000]) {
      const directory = await mkdtemp(join(tmpdir(), 'wivyn-ipc-benchmark-'));
      let client;
      try {
        if (workload.snapshotRows) preparation.push({ workload: workload.name, count, repeat, ...await prepareModerate(directory) });
        client = engine(directory);
        await client.request('handshake');
        for (let warmup = 0; warmup < 10; warmup++) await client.request(workload.type, {}, workload.snapshotRows);
        const runStartedAt = new Date().toISOString();
        const runRows = [];
        let next = 1;
        await Promise.all(Array.from({ length: workload.concurrency }, async () => {
          while (next <= count) {
            const sample = next++;
            const result = await client.request(workload.type, {}, workload.snapshotRows);
            const row = { workload: workload.name, concurrency: workload.concurrency, count, repeat, sample,
              elapsedMs: result.elapsedMs, requestBytes: result.requestBytes, responseBytes: result.responseBytes };
            rows.push(row); runRows.push(row);
          }
        }));
        const times = runRows.map(row => row.elapsedMs);
        const responseSizes = [...new Set(runRows.map(row => row.responseBytes))];
        assert.equal(runRows.length, count);
        runs.push({ workload: workload.name, concurrency: workload.concurrency, snapshotRows: workload.snapshotRows,
          count, repeat, runStartedAt, runEndedAt: new Date().toISOString(), responseSizesBytes: responseSizes,
          p50Ms: percentile(times, 0.5), p95Ms: percentile(times, 0.95), minMs: Math.min(...times), maxMs: Math.max(...times), errors: 0, errorRate: 0 });
        await client.close(true);
      } finally {
        if (client) await client.close();
        await rm(directory, { recursive: true, force: true });
      }
    }
  }
}

await mkdir(output, { recursive: true });
await writeFile(join(output, 'measurements.csv'), (extended ? 'workload,concurrency,' : '') + 'count,repeat,sample,rtt_ms,request_bytes,response_bytes\n' + rows.map(row => `${extended ? `${row.workload},${row.concurrency},` : ''}${row.count},${row.repeat},${row.sample},${row.elapsedMs.toFixed(6)},${row.requestBytes},${row.responseBytes}`).join('\n') + '\n');
const osBuild = platform() === 'darwin' ? execFileSync('/usr/bin/sw_vers', ['-buildVersion'], { encoding: 'utf8' }).trim() : null;
await writeFile(join(output, 'platform.json'), JSON.stringify({ startedAt, endedAt: new Date().toISOString(),
  node: process.version, os: platform(), arch: arch(), kernelRelease: release(), osBuild,
  artifactSha256: artifactHashes,
  cpu: cpus()[0]?.model, logicalCpus: cpus().length, totalMemoryBytes: totalmem(), freeMemoryBytesAtEnd: freemem(),
  loadAverageStart: initialLoad, loadAverageEnd: loadavg(),
  engine: 'Built TypeScript Node adapter, real Pi Durable 1.2.0, isolated keyless SQLite',
  measuredPath: 'Node load generator write to stdin, engine response, client parse/schema/UUID/type/readiness or snapshot row-count validation',
  warmupPerChild: 10, concurrentRequests: extended ? 8 : 1, workloads, repetitionsPerCount: 3, recordedSamples: rows.length, errors, preparation,
  powerState: 'Not measured', backgroundLoad: 'Concurrent native PoC build/test work may affect timing. No performance comparison is claimed.',
}, null, 2) + '\n');
await writeFile(join(output, 'summary.json'), JSON.stringify({ runs, errors, errorRate: errors / rows.length, recordedSamples: rows.length }, null, 2) + '\n');
console.log(JSON.stringify({ recordedSamples: rows.length, errors, runs }, null, 2));
