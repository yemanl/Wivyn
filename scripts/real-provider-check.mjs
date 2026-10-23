import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';

const root = fileURLToPath(new URL('../', import.meta.url));
const url = 'http://127.0.0.1:4318';
const marker = 'WIVYN_DURABLE_RESTART_OK';
assert.equal(process.env.WIVYN_MODEL_ENABLED, '1', 'Explicitly enable the real provider.');
assert.ok(process.env.WIVYN_MODEL_API_KEY?.trim(), 'Configure the engine key locally.');
const directory = await mkdtemp(join(tmpdir(), 'wivyn-real-check-'));
let running;

async function start() {
  const child = spawn(process.execPath, ['--import=tsx', '--conditions=development', 'apps/heartwood/src/main.ts'], {
    cwd: root, env: { ...process.env, WIVYN_DATA_DIRECTORY: directory }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  running = { child, closed };
  child.stderr.resume();
  let output = '';
  child.stdout.on('data', chunk => { output = `${output}${chunk}`.slice(-512); });
  for (let attempt = 0; attempt < 200; attempt++) {
    assert.equal(child.exitCode, null, 'Engine exited during startup.');
    if (output.includes('Wivyn engine listening')) {
      const health = await read('/health');
      assert.equal(health.agent, 'ready', 'Real provider must be configured.');
      return;
    }
    await pause(50);
  }
  assert.fail('Engine startup timed out.');
}

async function stop() {
  if (!running) return;
  const { child, closed } = running;
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
  try { assert.deepEqual(await closed, { code: 0, signal: null }, 'Engine must shut down cleanly.'); }
  finally { clearTimeout(timer); running = undefined; }
}

async function read(path) {
  const response = await fetch(`${url}${path}`, { signal: AbortSignal.timeout(5_000) });
  assert.equal(response.status, 200, 'Snapshot/health read failed.');
  return response.json();
}

async function submit(input) {
  const response = await fetch(`${url}/messages`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(response.status, 202, 'Durable admission failed.');
  const admission = await response.json();
  assert.equal(admission.durable, true);
  assert.equal(admission.requestId, input.requestId);
}

try {
  await start();
  const initial = await read('/conversation');
  const input = { schemaVersion: 1, conversationId: initial.conversationId, requestId: randomUUID(),
    message: `Reply with exactly ${marker}. This is a synthetic persistence diagnostic.` };
  await submit(input);
  let committed;
  for (let attempt = 0; attempt < 480; attempt++) {
    const snapshot = await read('/conversation');
    const turn = snapshot.turns.find(item => item.requestId === input.requestId);
    assert.notEqual(turn?.status, 'failed', 'Real provider returned a terminal failure.');
    if (turn?.status === 'answered') { committed = snapshot; break; }
    await pause(250);
  }
  assert.ok(committed, 'Real answer did not commit within 120 seconds.');
  assert.equal(committed.turns.length, 1);
  const answer = committed.items.filter(item => item.type === 'message' && item.role === 'wivyn').map(item => item.text).join('\n');
  assert.ok(answer.includes(marker), 'Real provider did not return the synthetic marker.');
  await stop();
  await start();
  const reopened = await read('/conversation');
  assert.equal(reopened.conversationId, initial.conversationId);
  assert.deepEqual([reopened.turns, reopened.items], [committed.turns, committed.items]);
  await submit(input);
  assert.deepEqual((await read('/conversation')).turns, committed.turns);
  await stop();
  process.stdout.write(`${JSON.stringify({ result: 'passed', conversationId: initial.conversationId,
    requestId: input.requestId, committedRequests: 1, restartIdentity: 'unchanged',
    restartAnswer: 'unchanged', duplicateRequest: 'unchanged',
    answerSha256: createHash('sha256').update(answer).digest('hex') }, null, 2)}\n`);
} finally {
  try { await stop(); } finally { await rm(directory, { recursive: true, force: true }); }
}
