import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { gateway, openCore, settled, streamed, toolCalls } from '../../testing/core.js';
import { emptyMindReply, offlineModelsWithMind } from '../../testing/mind-replies.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';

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
  const bodies: Body[] = [],
    sideRequests: Body[] = [],
    unexpected: string[] = [];
  const server = await gateway((body, response) => {
    if (body.model === 'mind') {
      sideRequests.push(structuredClone(body) as Body);
      const answer = emptyMindReply(body.messages[0]?.content);
      if (answer === undefined) unexpected.push('Unknown mind prompt');
      response.writeHead(answer === undefined ? 500 : 200, { 'Content-Type': 'text/event-stream' });
      response.end(answer === undefined ? '{}' : streamed(answer));
      return;
    }
    if (body.model !== 'offline') unexpected.push('Unexpected foreground model');
    bodies.push(structuredClone(body) as Body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const last = body.messages.at(-1)!;
    const asked = last.role === 'user' && JSON.stringify(last.content).includes('read data.txt');
    response.end(
      asked
        ? toolCalls({ id: 'call-read', name: 'read', arguments: { path: 'data.txt' } })
        : streamed('Done.'),
    );
  });
  let context!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    now: () => time,
    extra: [
      defineModule(ctx => ({
        name: 'fixture-prefix-jobs',
        start() {
          context = ctx;
        },
      })),
    ],
  });
  try {
    await core.models.save(offlineModelsWithMind(server.port));
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });
    const send = async (message: string, files: string[] = []) => {
      await core.conversations.submit(
        SubmissionSchema.parse({
          schemaVersion: 1,
          conversationId,
          requestId: randomUUID(),
          message,
          ...(files.length ? { files } : {}),
        }),
      );
      await settled(core, conversationId);
    };

    await send('Hello.');
    await send('Look at @notes.md', ['notes.md']);
    await send('Please read data.txt');
    assert.equal(bodies.length, 4, 'three turns, the last with a tool round');
    assert.ok(JSON.stringify(bodies[1]).includes('MENTIONED'), 'the mention reached the model');
    assert.ok(JSON.stringify(bodies[3]).includes('READ_BY_TOOL'), 'the tool result reached the model');
    for (let at = 1; at < bodies.length; at++)
      assert.equal(divergence(bodies[at - 1]!, bodies[at]!), -1, `request ${at + 1} breaks the prefix`);

    time += DAY;
    // Force the same interleaving as the real worker, rather than relying on a one-second timer winning a race.
    await context.use('pulse').drainDue();
    await send('A new day.');
    await send('And again.');
    assert.equal(bodies.length, 6);
    assert.ok(sideRequests.length > 0, 'due pulse work used the separate mind model');
    assert.deepEqual(unexpected, []);
    assert.ok(
      JSON.stringify(bodies[4]).includes('Date: 2026-11-15'),
      'the environment section follows the clock',
    );
    assert.notEqual(divergence(bodies[3]!, bodies[4]!), -1, 'the date turning over is the one expected miss');
    assert.equal(divergence(bodies[4]!, bodies[5]!), -1, 'the prefix is stable again after the new date');
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('three frozen inner turns preserve prefix bytes and stay out of ledger transcript search and Activity', async () => {
  const { defineModule, BACKGROUND_CONTEXT } = await import('../../runtime/module.js');
  const { Admissions } = await import('./registry.js');
  const { memoryOp } = await import('../memory/store.js');
  const { nodeRow } = await import('../../testing/memory-node.js');
  const { DatabaseSync } = await import('node:sqlite');
  const root = await mkdtemp(join(tmpdir(), 'wivyn-inner-prefix-'));
  const bodies: Body[] = [];
  const server = await gateway((body, res) => {
    bodies.push(structuredClone(body) as Body);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(streamed('Done.'));
  });
  let pulse!: import('../pulse/types.js').PulseApi;
  let context!: import('../../runtime/module.js').ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    now: () => Date.UTC(2026, 10, 14, 12),
    extra: [
      defineModule(ctx => ({
        name: 'fixture-inner',
        start() {
          context = ctx;
          pulse = ctx.use('pulse');
        },
      })),
    ],
  });
  try {
    const conversationId = await core.root();
    const words = ['orchid', 'rivulet', 'quartz'];
    await pulse.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Synthetic memories',
      ops: words.map((word, i) =>
        memoryOp(
          'nodes',
          nodeRow(word, {
            title: word,
            when_to_recall: word,
            content: `INNER_PRIVATE_SYNTHETIC_${i}: I recorded ${word}.`,
          }),
        ),
      ),
    });
    const stream = await core.activity.attach({ conversationId });
    for (const word of words) {
      await core.conversations.submit(
        SubmissionSchema.parse({
          schemaVersion: 1,
          conversationId,
          requestId: randomUUID(),
          message: `Recall ${word}`,
        }),
      );
      await settled(core, conversationId);
      const current = bodies.at(-1)!;
      assert.ok(JSON.stringify(current.messages.at(-1)).includes('<inner>'));
      const snapshot = await core.conversations.snapshot({ conversationId });
      assert.ok(!JSON.stringify(snapshot).includes('<inner>'));
      assert.ok(!JSON.stringify(snapshot).includes('INNER_PRIVATE_SYNTHETIC'));
      const activity = await core.activity.poll({ streamId: stream.streamId });
      assert.ok(!JSON.stringify(activity).includes('<inner>'));
    }
    assert.equal(bodies.length, 3);
    assert.equal(divergence(bodies[0]!, bodies[1]!), -1);
    assert.equal(divergence(bodies[1]!, bodies[2]!), -1);
    const native = await context.use('conversations').resolve(conversationId);
    const ledger = await context.harness().snapshot(Admissions, native.id, BACKGROUND_CONTEXT);
    assert.ok(!JSON.stringify(ledger).includes('<inner>'));
    assert.ok(
      !JSON.stringify(await context.use('conversations').messages(conversationId)).includes(
        'INNER_PRIVATE_SYNTHETIC',
      ),
    );
    assert.equal((await context.use('memory').search('INNER_PRIVATE_SYNTHETIC')).sessions.length, 0);
    const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    const rows = db.prepare('SELECT * FROM injections WHERE tokens>0').all();
    assert.equal(rows.length, 3);
    assert.ok(rows.every(row => Number(row.tokens) <= 400));
    assert.equal(new Set(rows.flatMap(row => JSON.parse(String(row.node_ids)))).size, 3);
    db.close();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'Unrelated zebras',
      }),
    );
    await settled(core, conversationId);
    assert.ok(!JSON.stringify(bodies.at(-1)!.messages.at(-1)).includes('<inner>'));
    await core.activity.detach({ streamId: stream.streamId });
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
