import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { defineModule } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, toolCalls } from '../../testing/core.js';
import type { MemoryApi } from '../memory/types.js';

test('explicit memory_write, memory_recall and memory_forget tools enforce exact quotes and temporal history', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-memory-tools-'));
  let now = Date.UTC(2026, 9, 25, 10, 0, 0);
  let memory!: MemoryApi;
  let expected = {
    name: 'memory_write',
    arguments: {
      type: 'user_profile',
      fact: 'The owner drinks oolong tea.',
      meta: { quote: 'Remember that I drink oolong tea.' },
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
    await send('Remember that I drink oolong tea.');
    const original = db.prepare("SELECT * FROM memory_facts WHERE fact='The owner drinks oolong tea.'").get()!;
    assert.ok(original);
    assert.equal(db.prepare('SELECT count(*) AS n FROM memory_fact_evidence').get()!.n, 1);

    expected = { name: 'memory_recall', arguments: { query: 'oolong tea' } };
    await send('Recall my drink preference.');
    assert.match(results.at(-1)!, /oolong tea/);

    expected = {
      name: 'memory_forget',
      arguments: {
        type: 'user_profile',
        fact: 'The owner drinks oolong tea.',
        meta: { reason: 'Owner switched to coffee' },
      },
    };
    await send('Actually I stopped drinking oolong tea.');
    assert.equal(memory.recall({ path: 'user_profile/owner' }).hits.length, 0);
    assert.equal(
      db.prepare("SELECT status FROM memory_facts WHERE id=?").get(String(original.id))!.status,
      'forgotten',
    );

    expected = {
      name: 'memory_write',
      arguments: {
        type: 'user_profile',
        fact: 'The owner invented a forged fact.',
        meta: { quote: 'Not the owner message' },
      },
    };
    await send('Do not invent supporting quotes.');
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM memory_facts WHERE fact='The owner invented a forged fact.'").get()!.n,
      0,
    );
    assert.match(results.at(-1)!, /quote_not_exact/);
  } finally {
    await core.close();
    db.close();
    log.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
