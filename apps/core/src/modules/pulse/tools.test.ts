import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { defineModule } from '../../runtime/module.js';
import { gateway, streamed, toolCalls, openCore, settled } from '../../testing/core.js';
import type { MemoryApi } from '../memory/types.js';

test('explicit remember, recall and revise tools require durable exact evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-memory-tools-'));
  let now = 1000;
  let memory!: MemoryApi;
  let expected = {
    name: 'memory_remember',
    arguments: {
      title: 'Drink preference',
      content: 'The owner drinks tea.',
      whenToRecall: 'Choosing a drink',
      quote: 'Remember that I drink tea.',
    } as object,
  };
  const results: string[] = [];
  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (body.messages.at(-1)?.role === 'user') response.end(toolCalls({ id: 'synthetic_call', ...expected }));
    else {
      results.push(JSON.stringify(body.messages.at(-1)?.content));
      response.end(streamed('Done.'));
    }
  });
  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(ctx => ({
        name: 'fixture-memory-tools',
        start() {
          memory = ctx.use('memory');
        },
      })),
    ],
  });
  const db = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite'));
  const log = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  const id = await core.root();
  const send = async (message: string) => {
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: id,
      requestId: randomUUID(),
      message,
    });
    await settled(core, id);
    now += 1000;
  };
  try {
    await send('Remember that I drink tea.');
    const original = db.prepare("SELECT * FROM nodes WHERE content='The owner drinks tea.'").get()!;
    assert.ok(original);
    assert.equal(db.prepare('SELECT count(*) AS n FROM evidence').get()!.n, 1);
    expected = { name: 'memory_recall', arguments: { query: 'Choosing a drink' } };
    await send('Recall my drink preference.');
    assert.match(results.at(-1)!, /The owner drinks tea/);
    expected = {
      name: 'memory_revise',
      arguments: {
        target: original.id,
        title: 'Drink preference',
        content: 'The owner now drinks coffee.',
        whenToRecall: 'Choosing a drink',
        quote: 'Correction: I now drink coffee.',
      },
    };
    await send('Correction: I now drink coffee.');
    assert.equal(memory.nodes([String(original.id)])[0]!.status, 'superseded');
    assert.equal(
      db
        .prepare(
          "SELECT count(*) AS n FROM nodes WHERE content='The owner now drinks coffee.' AND status='active'",
        )
        .get()!.n,
      1,
    );
    expected = {
      name: 'memory_remember',
      arguments: {
        title: 'Forged',
        content: 'Invented evidence',
        whenToRecall: 'Never',
        quote: 'Not the owner message',
      },
    };
    await send('Do not invent supporting quotes.');
    assert.equal(db.prepare("SELECT count(*) AS n FROM nodes WHERE title='Forged'").get()!.n, 0);
    assert.match(
      String(
        log.prepare("SELECT rejected FROM changesets WHERE origin='tool' ORDER BY seq DESC LIMIT 1").get()!
          .rejected,
      ),
      /quote_not_exact/,
    );
    assert.equal(log.prepare("SELECT count(*) AS n FROM changesets WHERE origin='tool'").get()!.n, 3);
  } finally {
    await core.close();
    db.close();
    log.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
