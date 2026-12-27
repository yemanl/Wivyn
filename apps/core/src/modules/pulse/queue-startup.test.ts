import { LOG_SCHEMA, KIND_SCHEMA } from './log.js';
import { REWIND_SCHEMA } from './rewind.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mindQueue, QUEUE_SCHEMA } from './queue.js';
import type { ModuleContext } from '../../runtime/module.js';

test('a recovered run settling during the initial history scan is not lost', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const root = await mkdtemp(join(tmpdir(), 'wivyn-startup-settlement-')),
    db = new DatabaseSync(join(root, 'pulse.sqlite'));
  db.exec(LOG_SCHEMA + KIND_SCHEMA + QUEUE_SCHEMA + REWIND_SCHEMA);
  let now = 1000,
    initial = true,
    handled = 0,
    listener: ((id: string, working: boolean) => void) | undefined;
  const run = {
    requestId: 'synthetic-request',
    entry: 1,
    throughEntry: 2,
    tokens: 1,
    owner: 'Synthetic',
    wivyn: 'Answer',
    text: 'Synthetic answer',
    attachments: false,
          origin: 'owner',
  };
  const conversations = {
    workspaces: async () => [{ conversationId: 'session' }],
    onWorking(fn: typeof listener) {
      listener = fn;
      return () => {
        listener = undefined;
      };
    },
    async settledRuns() {
      if (initial) {
        initial = false;
        listener?.('session', false);
        return [];
      }
      return [run];
    },
  };
  const ctx = {
    now: () => now,
    has: (name: string) => name === 'conversations',
    use: () => conversations,
    contributions: () => [],
  } as unknown as ModuleContext;
  const queue = mindQueue(db, ctx, [
    {
      kind: 'introspect',
      async run() {
        handled++;
      },
    },
  ]);
  try {
    await queue.start();
    await queue.drainDue();
    now = 31000;
    await queue.drainDue();
    assert.equal(handled, 1);
    assert.equal(
      db.prepare('SELECT introspected_entry FROM watermarks WHERE conversation_id=?').get('session')!
        .introspected_entry,
      2,
    );
  } finally {
    await queue.stop();
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
