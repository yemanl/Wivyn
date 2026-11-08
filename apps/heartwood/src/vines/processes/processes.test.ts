import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { SubmissionSchema } from '@wivyn/accord';
import { gateway, openHeartwood, settled, streamed, toolCalls, until, type TestHeartwood } from '../../fixtures/heartwood.js';

type Body = { messages: { role: string; content: unknown }[] };

/** Records its own pid and its child's, then ticks until it is killed. */
const TICKER = 'echo $$ > leader.pid; sleep 1000 & echo $! > child.pid; i=0; while true; do i=$((i+1)); echo "tick $i"; sleep 0.1; done';

const submit = (heartwood: TestHeartwood, conversationId: string, message: string) =>
  heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message }));
const resultsOf = (body: Body) => body.messages.filter(message => message.role === 'tool').map(message => JSON.stringify(message.content));
const ticksOf = (text: string) => [...text.matchAll(/tick (\d+)/g)].map(match => Number(match[1]));
const pidIn = async (folder: string, name: string) => Number((await readFile(join(folder, name), 'utf8')).trim());

function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function project(root: string, heartwood: TestHeartwood) {
  const folder = join(root, 'project');
  await mkdir(folder);
  const conversationId = await heartwood.root();
  await heartwood.conversations.update({ action: 'project', conversationId, cwd: folder });
  return { folder, conversationId };
}

test('a background process runs while Wivyn reads its new output twice, and a kill ends it with everything it started', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-processes-'));
  const bodies: Body[] = [];
  const server = await gateway(async (body: Body, response) => {
    bodies.push(body);
    const results = resultsOf(body);
    const id = results[0] && /(p-[0-9a-f]{8})/.exec(results[0])?.[1];
    if (id) await pause(400);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (!id) response.end(toolCalls({ id: 'call_start', name: 'process_start', arguments: { command: TICKER } }));
    else if (results.length < 3) response.end(toolCalls({ id: `call_read_${results.length}`, name: 'process_output', arguments: { id } }));
    else if (results.length === 3) response.end(toolCalls({ id: 'call_kill', name: 'process_kill', arguments: { id } }));
    else response.end(streamed('Stopped.'));
  });
  const heartwood = await openHeartwood(root, { env: server.env() });
  try {
    const { folder, conversationId } = await project(root, heartwood);
    await submit(heartwood, conversationId, 'Start the ticker, watch it, then stop it.');
    await settled(heartwood, conversationId);

    const [started, first, second, killed] = resultsOf(bodies.at(-1)!);
    const id = /(p-[0-9a-f]{8})/.exec(started!)![1]!;
    assert.match(started!, new RegExp(`${id} is running`));
    const reads = [ticksOf(started!), ticksOf(first!), ticksOf(second!), ticksOf(killed!)];
    assert.ok(reads[1]!.length > 0 && reads[2]!.length > 0, `each read has new output: ${JSON.stringify(reads)}`);
    assert.deepEqual(reads.flat(), reads.flat().map((_, index) => index + 1), 'reads continue where the last one ended, nothing twice');
    assert.match(killed!, new RegExp(`${id} was killed`));
    assert.match(JSON.stringify(bodies[1]!.messages[0]!.content), new RegExp(`Running now:\\\\n- ${id}`), 'the prompt lists what runs');
    assert.doesNotMatch(JSON.stringify(bodies.at(-1)!.messages[0]!.content), /Running now/);

    const [listed] = (await heartwood.processes.list({ conversationId })).processes;
    assert.equal(listed?.id, id);
    assert.equal(listed?.status, 'killed');
    assert.equal(listed?.cwd, await realpath(folder));
    const output = await heartwood.processes.output({ conversationId, id });
    assert.deepEqual(ticksOf(output.text), reads.flat());
    assert.deepEqual(await heartwood.processes.output({ conversationId, id, after: output.next }), { id, text: '', skipped: 0, next: output.next });

    const [leader, child] = [await pidIn(folder, 'leader.pid'), await pidIn(folder, 'child.pid')];
    await until(() => !alive(leader) && !alive(child), 'the process or what it started is still running');
    assert.ok(heartwood.events.some(event => event.vine === 'processes' && event.event === 'output'));
    assert.ok(heartwood.events.some(event => event.vine === 'processes' && event.event === 'changed'));
  } finally {
    await heartwood.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('closing Heartwood ends every background process, and the next start ends what a crash left behind', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-processes-'));
  const ledger = join(root, 'home', 'vines', 'processes', 'running.json');
  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(resultsOf(body).length
      ? streamed('Running.')
      : toolCalls({ id: 'call_start', name: 'process_start', arguments: { command: 'echo $$ > leader.pid; sleep 1000 & echo $! > child.pid; wait' } }));
  });
  const strays = [0, 1].map(() => spawn('sleep', ['1000'], { detached: true, stdio: 'ignore' }));
  const [left, reused] = strays.map(stray => stray.pid!);
  let heartwood = await openHeartwood(root, { env: server.env() });
  try {
    const { folder, conversationId } = await project(root, heartwood);
    await submit(heartwood, conversationId, 'Start it.');
    await settled(heartwood, conversationId);
    assert.equal((await heartwood.processes.list({ conversationId })).processes[0]?.status, 'running');
    const [leader, child] = [await pidIn(folder, 'leader.pid'), await pidIn(folder, 'child.pid')];
    assert.ok(alive(leader) && alive(child));
    await until(async () => (await readFile(ledger, 'utf8').catch(() => '')).includes(String(leader)), 'the running group was not saved');

    await heartwood.close();
    await until(() => !alive(leader) && !alive(child), 'a background process outlived Heartwood');
    await assert.rejects(stat(ledger), { code: 'ENOENT' });

    // A Heartwood that died left `left` running; `reused` has a saved pid but started at another time.
    await writeFile(ledger, JSON.stringify([{ pid: left, startedAt: Date.now() }, { pid: reused, startedAt: Date.now() - 3_600_000 }]));
    heartwood = await openHeartwood(root, { env: server.env() });
    await until(() => !alive(left!), 'the leftover was not ended');
    assert.ok(alive(reused!), 'a process that only shares a saved pid is left alone');
  } finally {
    for (const stray of strays) stray.kill('SIGKILL');
    await heartwood.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
