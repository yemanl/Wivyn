import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { SubmissionSchema } from '@wivyn/protocol';
import { gateway, openCore, settled, streamed, toolCalls, until, type TestCore } from '../../testing/core.js';

type Body = { messages: { role: string; content: unknown }[] };

/** Records its own pid and its child's, then ticks until it is killed. */
const TICKER = 'echo $$ > leader.pid; sleep 1000 & echo $! > child.pid; i=0; while true; do i=$((i+1)); echo "tick $i"; sleep 0.1; done';

const submit = (core: TestCore, conversationId: string, message: string) =>
  core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message }));
const resultsOf = (body: Body) => body.messages.filter(message => message.role === 'tool').map(message => JSON.stringify(message.content));
const ticksOf = (text: string) => [...text.matchAll(/tick (\d+)/g)].map(match => Number(match[1]));
const pidIn = async (folder: string, name: string) => Number((await readFile(join(folder, name), 'utf8')).trim());

function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function project(root: string, core: TestCore) {
  const folder = join(root, 'project');
  await mkdir(folder);
  const conversationId = await core.root();
  await core.conversations.update({ action: 'project', conversationId, cwd: folder });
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
  const core = await openCore(root, { env: server.env() });
  try {
    const { folder, conversationId } = await project(root, core);
    await submit(core, conversationId, 'Start the ticker, watch it, then stop it.');
    await settled(core, conversationId);

    const [started, first, second, killed] = resultsOf(bodies.at(-1)!);
    const id = /(p-[0-9a-f]{8})/.exec(started!)![1]!;
    assert.match(started!, new RegExp(`${id} is running`));
    const reads = [ticksOf(started!), ticksOf(first!), ticksOf(second!), ticksOf(killed!)];
    assert.ok(reads[1]!.length > 0 && reads[2]!.length > 0, `each read has new output: ${JSON.stringify(reads)}`);
    assert.deepEqual(reads.flat(), reads.flat().map((_, index) => index + 1), 'reads continue where the last one ended, nothing twice');
    assert.match(killed!, new RegExp(`${id} was killed`));
    const systemMessagesOf = (body: Body) => JSON.stringify(body.messages.filter(m => m.role === 'system'));
    assert.doesNotMatch(systemMessagesOf(bodies[1]!), /Running now/, 'volatile running jobs stay out of all system messages');
    assert.equal(
      systemMessagesOf(bodies[0]!),
      systemMessagesOf(bodies[1]!),
      'all system messages stay cache-stable when a background process starts',
    );
    assert.equal(
      systemMessagesOf(bodies[1]!),
      systemMessagesOf(bodies.at(-1)!),
      'all system messages stay cache-stable when a background process stops',
    );

    const [listed] = (await core.processes.list({ conversationId })).processes;
    assert.equal(listed?.id, id);
    assert.equal(listed?.status, 'killed');
    assert.equal(listed?.cwd, await realpath(folder));
    const output = await core.processes.output({ conversationId, id });
    assert.deepEqual(ticksOf(output.text), reads.flat());
    assert.deepEqual(await core.processes.output({ conversationId, id, after: output.next }), { id, text: '', skipped: 0, next: output.next });

    const [leader, child] = [await pidIn(folder, 'leader.pid'), await pidIn(folder, 'child.pid')];
    await until(() => !alive(leader) && !alive(child), 'the process or what it started is still running');
    assert.ok(core.events.some(event => event.module === 'processes' && event.event === 'output'));
    assert.ok(core.events.some(event => event.module === 'processes' && event.event === 'changed'));
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('closing the core ends every background process, and the next start ends what a crash left behind', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-processes-'));
  const ledger = join(root, 'data', 'modules', 'processes', 'running.json');
  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(resultsOf(body).length
      ? streamed('Running.')
      : toolCalls({ id: 'call_start', name: 'process_start', arguments: { command: 'echo $$ > leader.pid; sleep 1000 & echo $! > child.pid; wait' } }));
  });
  const strays = [0, 1].map(() => spawn('sleep', ['1000'], { detached: true, stdio: 'ignore' }));
  const [left, reused] = strays.map(stray => stray.pid!);
  let core = await openCore(root, { env: server.env() });
  try {
    const { folder, conversationId } = await project(root, core);
    await submit(core, conversationId, 'Start it.');
    await settled(core, conversationId);
    assert.equal((await core.processes.list({ conversationId })).processes[0]?.status, 'running');
    const [leader, child] = [await pidIn(folder, 'leader.pid'), await pidIn(folder, 'child.pid')];
    assert.ok(alive(leader) && alive(child));
    await until(async () => (await readFile(ledger, 'utf8').catch(() => '')).includes(String(leader)), 'the running group was not saved');

    await core.close();
    await until(() => !alive(leader) && !alive(child), 'a background process outlived the core');
    await assert.rejects(stat(ledger), { code: 'ENOENT' });

    // A the core that died left `left` running; `reused` has a saved pid but started at another time.
    await writeFile(ledger, JSON.stringify([{ pid: left, startedAt: Date.now() }, { pid: reused, startedAt: Date.now() - 3_600_000 }]));
    core = await openCore(root, { env: server.env() });
    await until(() => !alive(left!), 'the leftover was not ended');
    assert.ok(alive(reused!), 'a process that only shares a saved pid is left alone');
  } finally {
    for (const stray of strays) stray.kill('SIGKILL');
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('write_stdin reuses a real terminal and foreground bash reaps a silent TERM-resistant descendant', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-terminal-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let results: string[] = [];
  const server = await gateway((body: Body, response) => {
    results = resultsOf(body);
    const id = results[0]?.match(/p-[0-9a-f]{8}/)?.[0];
    const calls = [
      { name: 'process_start', arguments: { command: 'bash --noprofile --norc -i', tty: true, yield_time_ms: 0 } },
      { name: 'write_stdin', arguments: { id, chars: 'cd ..; export SESSION_VALUE=kept\n', yield_time_ms: 50 } },
      { name: 'write_stdin', arguments: { id, chars: 'test -t 0 && echo "$PWD:$SESSION_VALUE:$TERM:$PAGER:$GIT_PAGER:$NO_COLOR"; exit 17\n', yield_time_ms: 3000 } },
      { name: 'bash', arguments: { command: "(trap '' TERM; echo ready > ready; exec sleep 60) & echo $! > silent.pid; until test -f ready; do sleep 0.01; done" } },
    ];
    const call = calls[results.length];
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(call ? toolCalls({ id: 'terminal_' + results.length, ...call }) : streamed('Done.'));
  });
  t.after(() => server.close());
  const core = await openCore(root, { env: server.env() });
  t.after(() => core.close());
  const { conversationId, folder } = await project(root, core);
  await submit(core, conversationId, 'Interact with the terminal, then run the cleanup check.');
  await settled(core, conversationId);
  assert.ok(results[2]?.includes(await realpath(root) + ':kept:dumb:cat:cat:1'), JSON.stringify(results));
  assert.match(results[2]!, /exited with code 17/);
  const pid = await pidIn(folder, 'silent.pid');
  t.after(() => { if (alive(pid)) process.kill(pid, 'SIGKILL'); });
  await until(() => !alive(pid), 'foreground command leaked a silent descendant');
});
