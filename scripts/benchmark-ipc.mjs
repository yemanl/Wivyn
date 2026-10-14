import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { cpus, freemem, loadavg, platform, release, tmpdir, totalmem, arch } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { DesktopResponseSchema } from '@wivyn/contracts/desktop';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = join(root, 'docs/evidence/issue-9/ipc');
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

for (let repeat = 1; repeat <= 3; repeat++) {
  for (const count of [100, 1_000]) {
    const directory = await mkdtemp(join(tmpdir(), 'wivyn-ipc-benchmark-'));
    const child = spawn(process.execPath, [join(root, 'apps/engine/dist/desktop.js')], {
      cwd: root, env: { WIVYN_DATA_DIRECTORY: directory }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let diagnostics = '';
    child.stderr.on('data', chunk => { diagnostics += String(chunk); });
    child.stdin.on('error', () => {});
    const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
    const reader = createInterface({ input: child.stdout });
    const iterator = reader[Symbol.asyncIterator]();
    const request = async type => {
      const requestId = randomUUID();
      const frame = JSON.stringify({ schemaVersion: 1, requestId, type, payload: {} }) + '\n';
      let timer;
      const start = process.hrtime.bigint();
      try {
        child.stdin.write(frame);
        const line = await Promise.race([iterator.next(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('IPC benchmark response timeout')), 5_000); })]);
        assert.equal(line.done, false, 'Engine ended before correlated response');
        const response = DesktopResponseSchema.parse(JSON.parse(line.value));
        assert.equal(response.requestId, requestId);
        assert.equal(response.type, type);
        if (response.type === 'health') assert.equal(response.payload.agent, 'not_configured');
        const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
        return { elapsedMs, requestBytes: Buffer.byteLength(frame), responseBytes: Buffer.byteLength(line.value) + 1 };
      } catch (error) { errors++; throw error; }
      finally { clearTimeout(timer); }
    };
    try {
      await request('handshake');
      for (let warmup = 0; warmup < 10; warmup++) await request('health');
      const runStartedAt = new Date().toISOString();
      for (let sample = 1; sample <= count; sample++) {
        const result = await request('health');
        rows.push({ count, repeat, sample, ...result });
      }
      const times = rows.filter(row => row.count === count && row.repeat === repeat).map(row => row.elapsedMs);
      runs.push({ count, repeat, runStartedAt, runEndedAt: new Date().toISOString(),
        p50Ms: percentile(times, 0.5), p95Ms: percentile(times, 0.95), minMs: Math.min(...times), maxMs: Math.max(...times), errors: 0 });
      await request('shutdown');
      assert.deepEqual(await exited, { code: 0, signal: null });
      assert.equal(diagnostics.includes('protocol or lifecycle failure'), false);
    } finally {
      if (child.exitCode === null && !child.killed) { child.kill('SIGTERM'); await exited; }
      reader.close();
      await rm(directory, { recursive: true, force: true });
    }
  }
}

await mkdir(output, { recursive: true });
await writeFile(join(output, 'measurements.csv'), 'count,repeat,sample,rtt_ms,request_bytes,response_bytes\n' + rows.map(row => `${row.count},${row.repeat},${row.sample},${row.elapsedMs.toFixed(6)},${row.requestBytes},${row.responseBytes}`).join('\n') + '\n');
const osBuild = platform() === 'darwin' ? execFileSync('/usr/bin/sw_vers', ['-buildVersion'], { encoding: 'utf8' }).trim() : null;
await writeFile(join(output, 'platform.json'), JSON.stringify({ startedAt, endedAt: new Date().toISOString(),
  node: process.version, os: platform(), arch: arch(), kernelRelease: release(), osBuild,
  artifactSha256: artifactHashes,
  cpu: cpus()[0]?.model, logicalCpus: cpus().length, totalMemoryBytes: totalmem(), freeMemoryBytesAtEnd: freemem(),
  loadAverageStart: initialLoad, loadAverageEnd: loadavg(),
  engine: 'Built TypeScript Node adapter, real Pi Durable 1.2.0, isolated keyless SQLite',
  measuredPath: 'Node load generator write to stdin, engine validated health response, client parse/schema/UUID/type/readiness validation',
  warmupPerChild: 10, concurrentRequests: 1, repetitionsPerCount: 3, recordedSamples: rows.length, errors,
  powerState: 'Not measured', backgroundLoad: 'Concurrent native PoC build/test work may affect timing. No performance comparison is claimed.',
}, null, 2) + '\n');
await writeFile(join(output, 'summary.json'), JSON.stringify({ runs, errors, recordedSamples: rows.length }, null, 2) + '\n');
console.log(JSON.stringify({ recordedSamples: rows.length, errors, runs }, null, 2));
