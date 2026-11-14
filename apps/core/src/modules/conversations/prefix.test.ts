import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { gateway, openCore, settled, streamed, toolCalls } from '../../testing/core.js';

type Body = { messages: unknown[]; [field: string]: unknown };

/**
 * Where request `next` stops repeating request `previous`: the index of the first message that differs, or -1 when
 * `next` starts with every message of `previous` byte for byte and every other field is the same. A provider's prompt
 * cache only reads back a repeated prefix, so anything but -1 means the cache was lost.
 */
function divergence(previous: Body, next: Body): number {
  const { messages: before, ...restBefore } = previous;
  const { messages: after, ...restAfter } = next;
  if (JSON.stringify(restBefore) !== JSON.stringify(restAfter)) return 0;
  const index = before.findIndex((message, at) => JSON.stringify(message) !== JSON.stringify(after[at]));
  return index;
}

const DAY = 86_400_000;

test('each request repeats the previous request byte for byte, until the date turns over once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-prefix-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'notes.md'), 'MENTIONED\n');
  await writeFile(join(project, 'data.txt'), 'READ_BY_TOOL\n');
  // Midday UTC, so the turns of one day never cross midnight however slow the machine.
  let time = Date.UTC(2026, 10, 14, 12);
  const bodies: Body[] = [];
  const server = await gateway((body, response) => {
    bodies.push(structuredClone(body) as Body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const last = body.messages.at(-1)!;
    const asked = last.role === 'user' && JSON.stringify(last.content).includes('read data.txt');
    response.end(asked ? toolCalls({ id: 'call-read', name: 'read', arguments: { path: 'data.txt' } }) : streamed('Done.'));
  });
  const core = await openCore(root, { env: server.env(), now: () => time });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });
    const send = async (message: string, files: string[] = []) => {
      await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message, ...(files.length ? { files } : {}) }));
      await settled(core, conversationId);
    };

    await send('Hello.');
    await send('Look at @notes.md', ['notes.md']);
    await send('Please read data.txt');
    assert.equal(bodies.length, 4, 'three turns, the last with a tool round');
    assert.ok(JSON.stringify(bodies[1]).includes('MENTIONED'), 'the mention reached the model');
    assert.ok(JSON.stringify(bodies[3]).includes('READ_BY_TOOL'), 'the tool result reached the model');
    for (let at = 1; at < bodies.length; at++) assert.equal(divergence(bodies[at - 1]!, bodies[at]!), -1, `request ${at + 1} breaks the prefix`);

    time += DAY;
    await send('A new day.');
    await send('And again.');
    assert.equal(bodies.length, 6);
    assert.ok(JSON.stringify(bodies[4]).includes('Date: 2026-11-15'), 'the environment section follows the clock');
    assert.notEqual(divergence(bodies[3]!, bodies[4]!), -1, 'the date turning over is the one expected miss');
    assert.equal(divergence(bodies[4]!, bodies[5]!), -1, 'the prefix is stable again after the new date');
  } finally { await core.close(); await server.close(); await rm(root, { recursive: true, force: true }); }
});
