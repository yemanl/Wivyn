import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, until } from '../../testing/core.js';
import { memoryOp } from '../memory/store.js';
import { nodeRow } from '../../testing/memory-node.js';

test('sqlite3 truth edits are visible before sleep and at startup, deduplicated and never repaired', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-digest-tamper-'));
  let now = 1000,
    ctx!: ModuleContext;
  const options = {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-digest',
        start() {
          ctx = c;
        },
      })),
    ],
  };
  let core = await openCore(root, options);
  const path = (name: string) => join(root, `data/modules/${name}/${name}.sqlite`);
  try {
    await ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Synthetic truth',
        ops: [
          memoryOp('nodes', nodeRow('a')),
          memoryOp('nodes', nodeRow('b')),
          memoryOp('edges', { src: 'a', dst: 'b', kind: 'relates_to', weight: 0.4, updated_at: now }),
          {
            module: 'pulse',
            op: 'curiosities',
            id: '["curious"]',
            before: null,
            after: {
              id: 'curious',
              question: 'Original question',
              origin_conversation: null,
              origin_request: null,
              intensity: 0.2,
              status: 'open',
              exploration: null,
              created_at: now,
              updated_at: now,
            },
          },
        ],
      });
    for (const [name, sql] of [
      ['memory', 'UPDATE edges SET weight=0.7'],
      ['emotion', 'UPDATE mood SET valence=0.1'],
      ['self', "UPDATE relationship SET summary='Outside edit'"],
      ['pulse', "UPDATE curiosities SET question='Outside question'"],
    ])
      execFileSync('sqlite3', [path(name!), sql!]);
    await core.close();
    core = await openCore(root, options);
    await ctx.use('pulse').whenReady();
    const db = new DatabaseSync(path('pulse'));
    const events = () => db.prepare("SELECT detail FROM events WHERE kind='tamper'").all();
    assert.equal(events().length, 4);
    assert.deepEqual(
      new Set(events().map(row => JSON.parse(String(row.detail)).module)),
      new Set(['memory', 'emotion', 'self', 'pulse']),
    );
    await core.close();
    core = await openCore(root, options);
    await ctx.use('pulse').whenReady();
    assert.equal(events().length, 4);
    ctx.use('models').complete = async () => '{"concerns":[],"curiosity":null,"presence":null}';
    now += 86400000;
    await ctx.use('pulse').drainDue();
    assert.equal(events().length, 4);
    const memory = new DatabaseSync(path('memory'));
    assert.equal(memory.prepare('SELECT weight FROM edges').get()!.weight, 0.7);
    memory.close();
    execFileSync('sqlite3', [path('emotion'), 'UPDATE mood SET valence=0.2']);
    now += 86400000;
    await ctx.use('pulse').drainDue();
    assert.equal(events().length, 5);
    // A derived cue edit is intentionally outside the truth digest.
    execFileSync('sqlite3', [
      path('memory'),
      "INSERT INTO cue_embeddings VALUES ('a','synthetic',1,X'00000000',X'00')",
    ]);
    now += 86400000;
    await ctx.use('pulse').drainDue();
    assert.equal(events().length, 5);
    db.close();
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('crash replay converges without digest false positives and runtime edits remain excluded', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-digest-replay-'));
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--import', 'tsx', '--conditions=development', 'apps/core/src/testing/digest-crash.ts', root],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let errors = '';
      child.stderr.on('data', data => {
        errors += data;
      });
      child.on('error', reject);
      child.on('exit', (code, signal) =>
        signal === 'SIGKILL' ? resolve() : reject(new Error(`${code}: ${errors}`)),
      );
    });
    for (let restart = 0; restart < 2; restart++) {
      let ctx!: ModuleContext;
      const core = await openCore(root, {
        env: {},
        now: () => 1000,
        extra: [
          defineModule(c => ({
            name: 'fixture-replay-observer',
            start() {
              ctx = c;
            },
          })),
        ],
      });
      try {
        await ctx.use('pulse').whenReady();
        const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
        assert.equal(db.prepare("SELECT count(*) AS n FROM events WHERE kind='tamper'").get()!.n, 0);
        assert.equal(ctx.use('memory').nodes(['crash-tail']).length, 1);
        assert.deepEqual(
          new Set(ctx.contributions('pulse.participant').map(p => p.appliedThrough())),
          new Set([2]),
        );
        db.prepare("INSERT OR REPLACE INTO workspace VALUES ('runtime','Synthetic scene',1000)").run();
        db.prepare(
          "INSERT OR REPLACE INTO injections (conversation_id,request_id,node_ids,tokens,mood,created_at,epoch,mood_written,content) VALUES ('runtime','request','[]',0,'{}',1000,0,0,'')",
        ).run();
        for (const p of ctx.contributions('pulse.participant')) assert.equal(await p.checkDigest?.(), null);
        db.close();
      } finally {
        await core.close();
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('startup admits protocol reads while tool and owner writes wait in the pulse FIFO', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-digest-barrier-'));
  let ctx!: ModuleContext, release!: () => void, entered!: () => void;
  const held = new Promise<void>(resolve => {
      release = resolve;
    }),
    began = new Promise<void>(resolve => {
      entered = resolve;
    });
  const core = await openCore(root, {
    env: {},
    now: () => 1000,
    extra: [
      defineModule(c => ({
        name: 'fixture-digest-barrier',
        start() {
          ctx = c;
          const participant = c.contributions('pulse.participant').find(p => p.name === 'memory')!;
          const check = participant.checkDigest!.bind(participant);
          participant.checkDigest = async initial => {
            if (initial) {
              entered();
              await held;
            }
            return check(initial);
          };
        },
      })),
    ],
  });
  try {
    await began;
    const id = await core.root();
    assert.ok(id);
    const conversations = ctx.use('conversations');
    conversations.activeTurnOf = async () => ({ rootConversationId: id, rootRequestId: 'synthetic', origin: 'owner' });
    conversations.evidenceTurns = async () => [
      { requestId: 'synthetic', entry: 1, owner: 'Remember this synthetic fact.', wivyn: '' },
    ];
    let completed = false;
    const tool = ctx.tool('memory_remember')!;
    const write = tool.execute!(
      {
        title: 'Synthetic fact',
        content: 'A synthetic fact.',
        whenToRecall: 'Synthetic',
        quote: 'Remember this synthetic fact.',
      },
      { conversationId: 'synthetic', taskId: 'task', callId: 'call' } as never,
      {} as never,
    ).then(value => {
      completed = true;
      return value;
    });
    // Let the tool finish its evidence reads and enter the same gate as all other writers.
    await new Promise<void>(resolve => setImmediate(resolve));
    const owner = ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'After tool',
        ops: [memoryOp('nodes', nodeRow('after-tool'))],
      });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(completed, false);
    const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    assert.equal(db.prepare('SELECT count(*) AS n FROM changesets').get()!.n, 0);
    release();
    await write;
    assert.deepEqual((await owner).rejected, []);
    assert.deepEqual(
      db
        .prepare('SELECT origin FROM changesets ORDER BY seq')
        .all()
        .map(row => row.origin),
      ['tool', 'owner'],
    );
    for (const participant of ctx.contributions('pulse.participant'))
      assert.equal(await participant.checkDigest?.(), null);
    assert.equal(ctx.use('memory').nodes(['after-tool']).length, 1);
    db.close();
  } finally {
    release();
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('an early owner admission prepares its contribution without letting native scheduling bypass startup reconciliation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-startup-admission-'));
  let release!: () => void,
    prepared = false,
    calls = 0;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  const model = await gateway((_body, response) => {
    calls++;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Synthetic answer'));
  });
  const core = await openCore(root, {
    env: model.env(),
    now: () => 1000,
    extra: [
      defineModule(ctx => ({
        name: 'fixture-early-admission',
        start() {
          const participant = ctx.contributions('pulse.participant').find(p => p.name === 'memory')!,
            check = participant.checkDigest!.bind(participant);
          participant.checkDigest = async initial => {
            if (initial) await held;
            return check(initial);
          };
        },
        contributes: {
          'conversations.input': async () => {
            prepared = true;
            return [];
          },
        },
      })),
    ],
  });
  let admission: Promise<unknown> | undefined;
  try {
    const id = await core.root();
    admission = core.conversations.submit({
      schemaVersion: 1,
      conversationId: id,
      requestId: '11111111-1111-4111-8111-111111111111',
      message: 'Synthetic early owner admission.',
    });
    await until(() => prepared);
    await new Promise<void>(resolve => setTimeout(resolve, 100));
    assert.equal(calls, 0);
    release();
    await admission;
    await settled(core, id);
    assert.equal(calls, 1);
  } finally {
    release();
    await admission?.catch(() => {});
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
