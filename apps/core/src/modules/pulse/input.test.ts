import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { openCore, gateway, streamed, settled } from '../../testing/core.js';
import { defineModule } from '../../runtime/module.js';
import type { InputContribution } from '../conversations/input.js';
import { memoryOp } from '../memory/store.js';
import { nodeRow } from '../../testing/memory-node.js';

test('input repeats a frozen request across restart, gates mood and tolerates either missing module', async () => {
  for (const off of [[], ['memory'], ['emotion']]) {
    const root = await mkdtemp(join(tmpdir(), 'wivyn-inner-missing-'));
    let now = 1000;
    const server = await gateway((_body, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(streamed('Synthetic'));
    });
    let contribute!: InputContribution;
    let pulse!: import('./types.js').PulseApi;
    const extra = [
      defineModule(ctx => ({
        name: 'fixture-input',
        start() {
          contribute = ctx.contributions('conversations.input').at(-1)!;
          pulse = ctx.use('pulse');
        },
      })),
    ];
    let core = await openCore(root, { env: server.env(), off: ['title', ...off], now: () => now, extra });
    try {
      const conversationId = await core.root();
      if (!off.includes('memory'))
        await pulse.commit({
          origin: 'owner',
          kind: 'owner_revise',
          summary: 'Synthetic',
          ops: [
            memoryOp(
              'nodes',
              nodeRow('one', {
                title: 'orchid',
                when_to_recall: 'orchid',
                content: 'Synthetic orchid memory',
              }),
            ),
          ],
        });
      const input = { conversationId, requestId: randomUUID(), message: 'orchid', files: [], cwd: null };
      const first = await contribute(input);
      assert.equal(first.length, off.includes('memory') ? 0 : 1);
      if (first.length) assert.match(JSON.stringify(first), /<m id=/);
      assert.deepEqual(await contribute(input), first);
      await core.close();
      now += 21600000;
      core = await openCore(root, { env: server.env(), off: ['title', ...off], now: () => now, extra });
      assert.deepEqual(await contribute(input), first);
      const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
      assert.equal(
        db.prepare('SELECT count(*) AS n FROM injections WHERE request_id=?').get(input.requestId)!.n,
        1,
      );
      db.close();
      const unrelated = await contribute({ ...input, requestId: randomUUID(), message: 'unrelated zebras' });
      assert.match(JSON.stringify(unrelated), /Time since my previous turn/);
    } finally {
      await core.close();
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  }
});

test('mood differences gate repeated lines, failures are logged, and compaction clears node exclusions', async () => {
  const { CompactionTask } = await import('@earendil-works/pi-durable');
  const { hook, BACKGROUND_CONTEXT } = await import('../../runtime/module.js');
  const root = await mkdtemp(join(tmpdir(), 'wivyn-inner-epoch-'));
  let now = 1000;
  const server = await gateway((_body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(streamed('Synthetic result'));
  });
  let contribute!: InputContribution;
  let ctx!: import('../../runtime/module.js').ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    now: () => now,
    extra: [
      defineModule(context => ({
        name: 'fixture-input-epoch',
        hooks: [
          hook(CompactionTask, {
            async beforeCompact() {
              return { kind: 'summary' as const, summary: 'Synthetic context summary' };
            },
          }),
        ],
        start() {
          ctx = context;
          contribute = context.contributions('conversations.input').at(-1)!;
        },
      })),
    ],
  });
  try {
    const conversationId = await core.root();
    const other = (await core.conversations.create({ conversationId: randomUUID() })).conversationId;
    await ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Synthetic other scene',
        ops: [
          {
            module: 'pulse',
            op: 'workspace',
            id: JSON.stringify([other]),
            before: null,
            after: { conversation_id: other, scene: 'Another window is testing.', updated_at: now },
          },
        ],
      });
    const input = (message: string) => ({
      conversationId,
      requestId: randomUUID(),
      message,
      files: [],
      cwd: null,
    });
    const emotion = ctx.use('emotion');
    const owner = { energy: 0 as const, load: 0 as const, mode: 'delivering' as const, note: '' };
    const state = async (load: 0 | 1) =>
      ctx
        .use('pulse')
        .commit({
          origin: 'owner',
          kind: 'owner_revise',
          summary: 'Synthetic owner state',
          ops: [
            ctx
              .use('self')
              .proposeOwnerState({ ...owner, load }, { conversationId, requestId: randomUUID() }, now),
          ],
        });
    await state(0);
    assert.match(JSON.stringify(await contribute(input('First owner state'))), /Owner state:/);
    assert.doesNotMatch(JSON.stringify(await contribute(input('Same owner state'))), /Owner state:/);
    assert.doesNotMatch(JSON.stringify(await contribute(input('Same owner state again'))), /Owner state:/);
    await state(1);
    assert.match(JSON.stringify(await contribute(input('Changed owner state'))), /Owner state:/);
    assert.doesNotMatch(JSON.stringify(await contribute(input('Same changed state'))), /Owner state:/);

    await ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Synthetic appraisal',
        ops: emotion.appraise(
          {
            turn: { conversationId, requestId: randomUUID() },
            novelty: 2,
            agency: 2,
            relational: 0,
            drives: { competence: 2, coherence: 2, connection: 2, autonomy: 2 },
            felt: 'A synthetic event',
            from: emotion.moodAt(now),
          },
          now,
        ),
      });
    assert.match(JSON.stringify(await contribute(input('Unrelated zebras'))), /Mood:/);
    assert.equal((await contribute(input('Unrelated zebras'))).length, 0);
    now += 21600000;
    assert.match(JSON.stringify(await contribute(input('Unrelated zebras'))), /Mood:/);
    const memory = ctx.use('memory');
    const original = memory.activate;
    const errors: string[] = [];
    const log = console.error;
    try {
      memory.activate = () => {
        throw new Error('synthetic private failure detail');
      };
      console.error = (...parts: unknown[]) => {
        errors.push(parts.join(' '));
      };
      assert.deepEqual(await contribute(input('error fixture')), []);
      assert.ok(errors.some(line => line.includes('pulse input failed')));
      assert.ok(!errors.join().includes('private failure detail'));
    } finally {
      memory.activate = original;
      console.error = log;
    }
    await ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Synthetic memory',
        ops: [
          memoryOp(
            'nodes',
            nodeRow('one', {
              title: 'orchid',
              when_to_recall: 'orchid',
              content: 'A synthetic orchid memory',
            }),
          ),
        ],
      });
    for (let i = 0; i < 8; i++) {
      await core.conversations.submit({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: `orchid ${'synthetic padding '.repeat(200)}`,
      });
      await settled(core, conversationId);
    }
    await state(1);
    await contribute(input('Current owner state before compaction'));
    assert.ok(!JSON.stringify(await contribute(input('orchid'))).includes('<m id='));
    const native = await ctx.use('conversations').resolve(conversationId);
    const before = await ctx.use('conversations').inputState(conversationId);
    const task = await native.compact(undefined, BACKGROUND_CONTEXT);
    await ctx.harness().waitForTask(task, BACKGROUND_CONTEXT);
    const after = await ctx.use('conversations').inputState(conversationId);
    assert.notEqual(after.epoch, before.epoch);
    const refreshed = JSON.stringify(await contribute(input('orchid')));
    assert.ok(refreshed.includes('<m id='));
    assert.match(refreshed, /Owner state:/);
    assert.match(refreshed, /<window>/);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('other owner windows share scenes once per context, exclude archives and exploration, and count local days', async t => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/New_York';
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  const root = await mkdtemp(join(tmpdir(), 'wivyn-workspace-'));
  let now = new Date(2026, 2, 7, 12).getTime(),
    ctx!: import('../../runtime/module.js').ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-workspace',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  try {
    const a = await core.root(),
      b = (await core.conversations.create({ conversationId: randomUUID() })).conversationId,
      p = (await core.conversations.create({ conversationId: randomUUID() })).conversationId;
    await core.conversations.update({ action: 'rename', conversationId: a, title: 'Window A' });
    const { Registry } = await import('../conversations/registry.js');
    const { BACKGROUND_CONTEXT } = await import('../../runtime/module.js');
    await ctx.harness().commit(async tx => {
      (await tx.doc(Registry)).conversations.find(row => row.conversationId === p)!.origin = 'pulse';
    }, BACKGROUND_CONTEXT);
    const scene = (id: string, text: string, before: import('../../runtime/mind.js').MindValue = null) =>
      ctx
        .use('pulse')
        .commit({
          origin: 'owner',
          kind: 'owner_revise',
          summary: 'Synthetic scene',
          ops: [
            {
              module: 'pulse',
              op: 'workspace',
              id: JSON.stringify([id]),
              before,
              after: { conversation_id: id, scene: text, updated_at: now },
            },
          ],
        });
    await scene(a, 'Tests are unfinished.');
    await scene(p, 'EXPLORATION_NOT_AN_OWNER_WINDOW');
    const contribute = ctx.contributions('conversations.input').at(-1)!;
    const input = () => ({
      conversationId: b,
      requestId: randomUUID(),
      message: 'Synthetic continuation',
      files: [],
      cwd: null,
    });
    const first = JSON.stringify(await contribute(input()));
    assert.match(first, /Window A.*Tests are unfinished/);
    assert.doesNotMatch(first, /EXPLORATION/);
    assert.doesNotMatch(JSON.stringify(await contribute(input())), /<window/);
    const before = { conversation_id: a, scene: 'Tests are unfinished.', updated_at: now };
    now++;
    await scene(a, 'Tests are passing.', before);
    assert.match(JSON.stringify(await contribute(input())), /Tests are passing/);
    await core.conversations.update({ action: 'archive', conversationId: a, archived: true });
    assert.doesNotMatch(JSON.stringify(await contribute(input())), /<window/);
    now = new Date(2026, 2, 10, 12).getTime();
    const elapsed = JSON.stringify(await contribute(input()));
    assert.match(elapsed, /3 days/);
    assert.doesNotMatch(elapsed, /71 hours/);
    const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    assert.ok(
      db.prepare('SELECT last_owner_at FROM workspace_activity WHERE conversation_id=?').get(b)!
        .last_owner_at,
    );
    assert.ok(Number(db.prepare('SELECT max(tokens) AS n FROM injections').get()!.n) <= 400);
    db.close();
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('a fresh admission has identical rendered thoughts after rebuilding injection state on restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-inner-rebuild-'));
  let ctx!: import('../../runtime/module.js').ModuleContext;
  const extra = [
    defineModule(c => ({
      name: 'fixture-input-rebuild',
      start() {
        ctx = c;
      },
    })),
  ];
  let core = await openCore(root, { env: {}, now: () => 1000, extra });
  try {
    const conversationId = await core.root();
    await ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Synthetic recall corpus',
        ops: Array.from({ length: 32 }, (_, i) =>
          memoryOp(
            'nodes',
            nodeRow(`node-${i}`, {
              title: 'orchid',
              when_to_recall: 'orchid',
              content: `Synthetic orchid memory ${i}`,
            }),
          ),
        ),
      });
    const input = () => ({
      conversationId,
      requestId: randomUUID(),
      message: 'orchid',
      files: [],
      cwd: null,
    });
    const contribute = () => ctx.contributions('conversations.input').at(-1)!;
    await contribute()(input());
    const target = input(),
      expected = await contribute()(target);
    assert.match(JSON.stringify(expected), /<m id=/);
    const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    db.prepare('DELETE FROM injections WHERE request_id=?').run(target.requestId);
    db.close();
    await core.close();
    core = await openCore(root, { env: {}, now: () => 1000, extra });
    assert.deepEqual(await contribute()(input()), expected);
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('a fresh conversation recalls its matching memory before three long Chinese workspace scenes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-inner-priority-'));
  let ctx!: import('../../runtime/module.js').ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => 1800000,
    extra: [
      defineModule(c => ({
        name: 'fixture-priority',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  try {
    const conversationId = await core.root();
    for (let i = 0; i < 3; i++) {
      const other = (await core.conversations.create({ conversationId: randomUUID() })).conversationId;
      await core.conversations.update({
        action: 'rename',
        conversationId: other,
        title: `窗口${i}正在处理另一个项目。`.repeat(7),
      });
      await ctx
        .use('pulse')
        .commit({
          origin: 'owner',
          kind: 'owner_revise',
          summary: 'Synthetic crowded scene',
          ops: [
            {
              module: 'pulse',
              op: 'workspace',
              id: JSON.stringify([other]),
              before: null,
              after: {
                conversation_id: other,
                scene: '另一个窗口正在检查迁移结果，等待测试结束以后核对所有记录。'.repeat(12),
                updated_at: 1800000 - i * 1000,
              },
            },
          ],
        });
    }
    await ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Synthetic relevant memory',
        ops: [
          memoryOp(
            'nodes',
            nodeRow('lamp-plan', {
              title: '主人周五取台灯的计划。'.repeat(8),
              content: '主人计划周五下班以后去修理店取回已经修好的台灯。'.repeat(5),
              when_to_recall: '主人问起周五下班后的安排或取回修好台灯的时候。'.repeat(4),
            }),
          ),
        ],
      });
    const contribute = ctx.contributions('conversations.input').at(-1)!;
    const input = (message: string) => ({
      conversationId,
      requestId: randomUUID(),
      message,
      files: [],
      cwd: null,
    });
    const first = JSON.stringify(await contribute(input('周五下班后取台灯怎么安排？')));
    assert.match(first, /(?:m|tip) id=\\?"lamp-plan/);
    assert.match(first, /<window>/);
    assert.ok(first.indexOf('lamp-plan') < first.indexOf('<window>'));
    assert.doesNotMatch(first, /<window id=| at=\\?"1800000:null:null/);
    for (let i = 0; i < 3; i++) await contribute(input('Completely unrelated zebras'));
    assert.doesNotMatch(JSON.stringify(await contribute(input('Completely unrelated zebras'))), /<window>/);
    const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    try {
      assert.ok(Number(db.prepare('SELECT max(tokens) AS n FROM injections').get()!.n) <= 400);
    } finally {
      db.close();
    }
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('historical injection row images without window metadata remain replayable and compensatable', async () => {
  const { openMindStore, APPLIED_SCHEMA } = await import('../../runtime/mind-store.js');
  const { rowParticipant } = await import('../../runtime/mind-rows.js');
  const { INJECTIONS_SCHEMA, WINDOW_VERSIONS_SCHEMA, WINDOW_VERSIONS_NULLABLE_SCHEMA } = await import(
    './input.js'
  );
  const { forgetTables } = await import('./forget.js');
  const root = await mkdtemp(join(tmpdir(), 'wivyn-inner-old-row-')),
    path = join(root, 'pulse.sqlite');
  let db = await openMindStore(path, [INJECTIONS_SCHEMA + APPLIED_SCHEMA]);
  const before = {
    conversation_id: 'historical',
    request_id: 'historical-turn',
    node_ids: '[]',
    tokens: 0,
    mood: '{}',
    created_at: 1000,
    epoch: 0,
    mood_written: 0,
    content: '',
  };
  const record = (
    seq: number,
    from: typeof before | null,
    to: typeof before | null,
  ): import('../../runtime/mind.js').ChangesetRecord => ({
    id: `old-${seq}`,
    seq,
    origin: 'owner',
    summary: 'Historical injection shape',
    createdAt: 1000,
    ops: [
      {
        module: 'pulse',
        op: 'injections',
        id: JSON.stringify(['historical', 'historical-turn']),
        before: from,
        after: to,
      },
    ],
    rejected: [],
    prevHash: new Uint8Array(32),
    hash: new Uint8Array(32),
  });
  try {
    const old = await rowParticipant(
      db,
      'pulse',
      { injections: { keys: ['conversation_id', 'request_id'], columns: Object.keys(before) } },
      () => 1000,
    );
    old.participant.apply(record(1, null, before));
    db.close();
    db = await openMindStore(path, [INJECTIONS_SCHEMA + APPLIED_SCHEMA, WINDOW_VERSIONS_SCHEMA]);
    const required = await rowParticipant(db, 'pulse', { injections: forgetTables.injections }, () => 1000);
    assert.throws(
      () => required.participant.apply(record(2, before, { ...before, created_at: 2000 })),
      /invalid_column_value/,
    );
    db.close();
    db = await openMindStore(path, [
      INJECTIONS_SCHEMA + APPLIED_SCHEMA,
      WINDOW_VERSIONS_SCHEMA,
      WINDOW_VERSIONS_NULLABLE_SCHEMA,
    ]);
    const current = await rowParticipant(db, 'pulse', { injections: forgetTables.injections }, () => 1000);
    const updated = { ...before, created_at: 2000 },
      historical = record(2, before, updated);
    current.participant.apply(historical);
    assert.equal(db.prepare('SELECT created_at FROM injections').get()!.created_at, 2000);
    assert.deepEqual(current.participant.conflicts(historical), []);
    current.participant.apply(record(3, updated, before));
    assert.equal(db.prepare('SELECT created_at FROM injections').get()!.created_at, 1000);
    assert.equal(db.prepare('SELECT window_versions FROM injections').get()!.window_versions, null);
    assert.equal(
      current.participant.validate(record(4, before, updated).ops, {
        origin: 'owner',
        now: 1000,
        injected: new Set(),
      })[0]!.reason,
      'invalid_row_columns',
    );
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('mood renders ahead of memories, refreshes on felt changes, and inner respects expanded budget', async () => {
  const { INNER_TOKEN_BUDGET } = await import('./input.js');
  const root = await mkdtemp(join(tmpdir(), 'wivyn-inner-budget-'));
  let now = 1000,
    ctx!: import('../../runtime/module.js').ModuleContext;
  const core = await openCore(root, {
    env: {},
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-budget',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  try {
    const conversationId = await core.root();
    const emotion = ctx.use('emotion');
    await ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Long memories and mood',
        ops: [
          ...emotion.appraise(
            {
              turn: { conversationId, requestId: randomUUID() },
              novelty: 1,
              agency: 1,
              relational: 1,
              drives: { competence: 1, coherence: 0, connection: 1, autonomy: 0 },
              felt: 'Feeling focused on orchid',
              from: emotion.moodAt(now),
            },
            now,
          ),
          memoryOp(
            'nodes',
            nodeRow('orchid-long-1', {
              title: 'orchid note 1',
              when_to_recall: 'orchid',
              content: `First orchid memory. ${'detail '.repeat(160)}`,
            }),
          ),
          memoryOp(
            'nodes',
            nodeRow('orchid-long-2', {
              title: 'orchid note 2',
              when_to_recall: 'orchid',
              content: `Second orchid memory. ${'detail '.repeat(160)}`,
            }),
          ),
        ],
      });
    const contribute = ctx.contributions('conversations.input').at(-1)!;
    const input = (message: string) => ({
      conversationId,
      requestId: randomUUID(),
      message,
      files: [],
      cwd: null,
    });
    const first = JSON.stringify(await contribute(input('Tell me about orchid')));
    assert.match(first, /Mood:.*Feeling focused on orchid/);
    assert.match(first, /orchid-long-1/);
    assert.ok(first.indexOf('Mood:') < first.indexOf('orchid-long-1'));
    const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    try {
      const tokens = Number(db.prepare('SELECT max(tokens) AS n FROM injections').get()!.n);
      assert.ok(
        tokens > 400 && tokens <= INNER_TOKEN_BUDGET,
        `expected tokens in (400, ${INNER_TOKEN_BUDGET}], got ${tokens}`,
      );
    } finally {
      db.close();
    }
    await ctx
      .use('pulse')
      .commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Felt shift',
        ops: emotion.appraise(
          {
            turn: { conversationId, requestId: randomUUID() },
            novelty: 0,
            agency: 0,
            relational: 0,
            drives: { competence: 0, coherence: 0, connection: 0, autonomy: 0 },
            felt: 'Quietly relieved now',
            from: emotion.moodAt(now),
          },
          now,
        ),
      });
    const second = JSON.stringify(await contribute(input('Unrelated zebras')));
    assert.match(second, /Mood:.*Quietly relieved now/);
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});
