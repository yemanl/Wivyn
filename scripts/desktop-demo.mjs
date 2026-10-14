import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { access, mkdtemp, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const binary = join(root, 'apps/desktop/target/release/wivyn-desktop');
const temporaryRoot = await realpath(tmpdir());
const argumentsList = process.argv.slice(2);
let requestedData;
let duration;
while (argumentsList.length) {
  const option = argumentsList.shift();
  const value = argumentsList.shift();
  assert.ok(value, 'Usage: node scripts/desktop-demo.mjs [--data DIRECTORY] [--duration-ms INTEGER]');
  if (option === '--data') requestedData = value;
  else if (option === '--duration-ms') {
    assert.match(value, /^[1-9][0-9]{0,6}$/);
    duration = value;
  } else assert.fail('Unknown demo option');
}
await access(binary);
await access(join(root, 'apps/engine/dist/desktop.js'));
const data = requestedData ? await realpath(resolve(requestedData)) : await mkdtemp(join(temporaryRoot, 'wivyn-desktop-demo-'));
assert.equal(dirname(data), temporaryRoot, 'Demo data must remain in the system temporary directory');
assert.ok(data.startsWith(join(temporaryRoot, 'wivyn-desktop-demo-')), 'Only marked synthetic demo directories are accepted');
const marker = join(data, 'synthetic-demo.json');
if (requestedData) assert.deepEqual(JSON.parse(await readFile(marker, 'utf8')), { schemaVersion: 1, synthetic: true, purpose: 'wivyn-desktop-offline-demo' });
else await writeFile(marker, JSON.stringify({ schemaVersion: 1, synthetic: true, purpose: 'wivyn-desktop-offline-demo' }) + '\n', { mode: 0o600 });
try { await access(join(data, 'engine.lock')); assert.fail('Data ownership lock exists. Stop its owner or follow manual stale-lock recovery. The demo never clears a lock.'); }
catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }

let calls = 0;
const gateway = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions' || request.headers.authorization !== 'Bearer offline-demo-key') {
    response.writeHead(403); response.end(); return;
  }
  let bytes = 0;
  try {
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes > 1_048_576) { response.writeHead(413); response.end(); return; }
    }
    calls++;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const chunk = { id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta: { role: 'assistant', content: 'Synthetic IPC answer.' }, finish_reason: null }] };
    response.end(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  } catch { response.destroy(); }
});
gateway.requestTimeout = 5_000;
gateway.headersTimeout = 5_000;
await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve));
const address = gateway.address();
assert.ok(address && typeof address !== 'string');
const envFile = join(data, 'synthetic-engine.env');
try {
  await writeFile(envFile, `WIVYN_MODEL_ENABLED=1\nWIVYN_MODEL_BASE_URL=http://127.0.0.1:${address.port}/v1\nWIVYN_MODEL_ID=offline\nWIVYN_MODEL_API_KEY=offline-demo-key\n`, { mode: 0o600, flag: 'wx' });
} catch (error) {
  gateway.closeAllConnections();
  await new Promise(resolveClose => gateway.close(resolveClose));
  throw error;
}
console.log(`Synthetic data retained at ${data}`);
console.log('Submit synthetic text with the native Send button. Expect Synthetic IPC answer. Restart Engine preserves committed history.');
const child = spawn(binary, [], { cwd: root, env: {
  PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
  LANG: process.env.LANG ?? 'en_US.UTF-8', WIVYN_POC_NODE: await realpath(process.execPath),
  WIVYN_POC_DATA: data, WIVYN_POC_ENGINE_ENV: envFile,
  ...(duration ? { WIVYN_POC_EXIT_AFTER_MS: duration } : {}),
}, stdio: ['ignore', 'inherit', 'inherit'] });
const exited = new Promise((resolveExit, reject) => { child.once('exit', (code, signal) => resolveExit({ code, signal })); child.once('error', reject); });
let ownedEngine;
function processIdentity(pid) {
  try {
    const row = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'ppid=,lstart='], { encoding: 'utf8' }).trim();
    const match = row.match(/^(\d+)\s+(.+)$/);
    return match ? { parent: Number(match[1]), started: match[2] } : undefined;
  } catch { return undefined; }
}
const ownershipPoll = setInterval(async () => {
  try {
    const pid = Number((await readFile(join(data, 'engine.lock/owner'), 'utf8')).trim());
    if (!Number.isInteger(pid) || pid <= 0) return;
    const identity = processIdentity(pid);
    if (identity?.parent === child.pid) ownedEngine = { pid, started: identity.started };
  } catch {}
}, 100);
let requestedStop = false;
const stop = () => { requestedStop = true; child.kill('SIGTERM'); };
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
try {
  const result = await exited;
  if (!requestedStop && result.code !== 0) process.exitCode = 1;
} finally {
  clearInterval(ownershipPoll);
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
  if (ownedEngine && processIdentity(ownedEngine.pid)?.started === ownedEngine.started) {
    process.kill(ownedEngine.pid, 'SIGTERM');
    for (let attempt = 0; attempt < 60 && processIdentity(ownedEngine.pid)?.started === ownedEngine.started; attempt++) await pause(100);
    if (processIdentity(ownedEngine.pid)?.started === ownedEngine.started) {
      process.stderr.write('Owned Engine did not stop within six seconds. Its lock is retained for safe manual recovery.\n');
      process.exitCode = 1;
    }
  }
  gateway.closeAllConnections();
  await new Promise(resolveClose => gateway.close(resolveClose));
  await unlink(envFile);
  console.log(`Offline provider stopped. Synthetic model calls: ${calls}. Data retained for --data restart.`);
}
