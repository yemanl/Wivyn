import { REWIND_SCHEMA } from './rewind.js';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext } from '../../runtime/module.js';
import { openCore, gateway, streamed, settled } from '../../testing/core.js';
import type { MindJobHandler } from './queue.js';
import type { PulseApi } from './types.js';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mind-queue-'));
  let now = 1000;
  const server = await gateway((_body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(streamed('Synthetic result'));
  });
  let pulse!: PulseApi;
  let context!: ModuleContext;
  let runner: MindJobHandler['run'] = async () => {};
  const extra = [
    defineModule(ctx => ({
      name: 'fixture-jobs',
      contributes: { 'pulse.job': { kind: 'introspect', run: job => runner(job) } },
      start() {
        pulse = ctx.use('pulse');
        context = ctx;
      },
    })),
  ];
  const open = () => openCore(root, { env: server.env(), now: () => now, extra });
  let core = await open();
  const say = async (message: string) => {
    const id = await core.root();
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: id,
      requestId: randomUUID(),
      message,
    });
    await settled(core, id);
  };
  return {
    root,
    port: server.port,
    get core() {
      return core;
    },
    get pulse() {
      return pulse;
    },
    get context() {
      return context;
    },
    get now() {
      return now;
    },
    setRunner(fn: typeof runner) {
      runner = fn;
    },
    advance(ms: number) {
      now += ms;
    },
    say,
    async child() {
      const parent = await core.root();
      const requestId = randomUUID();
      const child = await context.harness().commit(async tx => {
        const native = await tx.createConversation({ ownership: { kind: 'ownerless' } });
        const id = await context
          .use('conversations')
          .child(tx, native.id, { parent, title: 'Synthetic child', requestId, message: 'Child synthetic' });
        return { id, native: native.id };
      }, BACKGROUND_CONTEXT);
      const native = await context.harness().conversation(child.native, BACKGROUND_CONTEXT);
      await native!.submit({ type: 'input', requestId, content: 'Child synthetic' }, BACKGROUND_CONTEXT);
      await import('../../testing/core.js').then(({ until }) =>
        until(async () =>
          (await context.use('conversations').turns(child.id)).every(t => t.status !== 'pending'),
        ),
      );
      assert.deepEqual(await context.use('conversations').settledRuns(child.id), []);
    },
    async reopen() {
      await core.close();
      core = await open();
      await context.use('conversations').recovered();
    },
    async close() {
      await core.close();
      await server.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('fake-clock debounce merges three turns, excludes children, and restart catches missing signals', async () => {
  const f = await fixture();
  const batches: readonly string[][] = [];
  const mutable = batches as string[][];
  f.setRunner(async job => {
    mutable.push(job.runs.map(run => run.requestId));
  });
  try {
    await f.say('Synthetic first');
    f.advance(10000);
    await f.say('Synthetic second');
    f.advance(10000);
    await f.say('Synthetic third');
    assert.equal(await f.pulse.drainDue(), 0);
    f.advance(29999);
    assert.equal(await f.pulse.drainDue(), 0);
    f.advance(1);
    assert.equal(await f.pulse.drainDue(), 1);
    assert.equal(batches.length, 1);
    assert.equal(batches[0]!.length, 3);
    assert.equal(await f.pulse.drainDue(), 0);
    await f.child();
    f.advance(30000);
    assert.equal(await f.pulse.drainDue(), 0);
    assert.equal((await f.core.pulse.status({})).state, 'awake');
    // Removing the queued row models a settlement whose ephemeral notification never reached pulse.
    await f.say('Synthetic missed signal');
    await f.reopen();
    const db = new DatabaseSync(join(f.root, 'data/modules/pulse/pulse.sqlite'));
    db.exec("DELETE FROM jobs WHERE state='pending'");
    db.close();
    await f.reopen();
    f.advance(30000);
    assert.equal(await f.pulse.drainDue(), 1);
    assert.equal(batches.at(-1)!.length, 1);
  } finally {
    await f.close();
  }
});

test('worker checkpoint resumes without replaying completed ranges and shutdown aborts a running task', async () => {
  const f = await fixture();
  const seen: string[] = [];
  let started!: () => void;
  const began = new Promise<void>(resolve => {
    started = resolve;
  });
  f.setRunner(async job => {
    seen.push(job.runs[0]!.requestId);
    job.checkpoint(job.runs[0]!.throughEntry);
    started();
    await new Promise<void>(resolve => job.signal.addEventListener('abort', () => resolve(), { once: true }));
  });
  try {
    await f.say('First checkpoint');
    await f.say('Second checkpoint');
    f.advance(30000);
    const draining = f.pulse.drainDue();
    await began;
    await f.reopen();
    await draining;
    const interrupted = new DatabaseSync(join(f.root, 'data/modules/pulse/pulse.sqlite'));
    try {
      const row = interrupted
        .prepare("SELECT state,attempts FROM jobs WHERE kind='introspect' AND state='pending'")
        .get()!;
      assert.equal(row.state, 'pending');
      assert.equal(row.attempts, 0);
    } finally {
      interrupted.close();
    }
    f.setRunner(async job => {
      seen.push(...job.runs.map(run => run.requestId));
    });
    assert.equal(await f.pulse.drainDue(), 1);
    assert.equal(seen.length, 2);
    assert.equal(new Set(seen).size, 2);
    const db = new DatabaseSync(join(f.root, 'data/modules/pulse/pulse.sqlite'));
    assert.equal(db.prepare("SELECT count(*) AS n FROM jobs WHERE state='done'").get()!.n, 1);
    db.close();
  } finally {
    await f.close();
  }
});

for (const hours of [2, 24])
  test(`outage for ${hours} hours preserves ordered batches and permits sleep after recovery`, async () => {
    const f = await fixture(),
      requests = new Map<string, number>(),
      completed: string[] = [];
    const resumeAt = f.now + 30000 + hours * 3600000;
    f.setRunner(async job => {
      requests.set(job.id, (requests.get(job.id) ?? 0) + 1);
      if (f.now < resumeAt) throw new Error('synthetic unavailable');
      completed.push(...job.runs.map(run => run.requestId));
    });
    const db = new DatabaseSync(join(f.root, 'data/modules/pulse/pulse.sqlite'));
    try {
      await f.say('First ordered range');
      f.advance(30000);
      await f.pulse.drainDue();
      await f.say('Second ordered range');
      for (let tick = 0; tick < hours * 120; tick++) {
        f.advance(30000);
        await f.pulse.drainDue();
      }
      assert.ok([...requests.values()].every(n => n <= 35));
      while (
        Number(
          db.prepare("SELECT count(*) AS n FROM jobs WHERE kind='introspect' AND state='pending'").get()!.n,
        )
      ) {
        const at = Number(
          db
            .prepare("SELECT min(not_before) AS at FROM jobs WHERE kind='introspect' AND state='pending'")
            .get()!.at,
        );
        f.advance(Math.max(30000, at - f.now));
        await f.pulse.drainDue();
      }
      const turns = await f.context.use('conversations').settledRuns(await f.core.root());
      assert.deepEqual(
        completed,
        turns.map(run => run.requestId),
      );
      assert.equal(new Set(completed).size, 2);
      assert.equal(db.prepare("SELECT count(*) AS n FROM events WHERE kind='mind_backoff'").get()!.n, 1);
      assert.equal(db.prepare("SELECT count(*) AS n FROM events WHERE kind='mind_recovered'").get()!.n, 1);
      f.advance(86400000);
      await f.pulse.drainDue();
      assert.ok(f.pulse.sleeps().length);
      assert.ok(f.pulse.sleeps().every(row => row.state === 'completed'));
      console.log(JSON.stringify({ outageHours: hours, requests: [...requests.values()] }));
    } finally {
      db.close();
      await f.close();
    }
  });

test('model settings wake a backoff task immediately', async () => {
  const f = await fixture();
  let requests = 0;
  f.setRunner(async () => {
    if (++requests === 1) throw new Error('synthetic offline');
  });
  try {
    await f.say('Settings retry');
    f.advance(30000);
    await f.pulse.drainDue();
    assert.equal(requests, 1);
    await f.core.models.save({
      gateway: {
        name: 'Fixture',
        baseUrl: `http://127.0.0.1:${f.port}/v1`,
        models: [{ id: 'offline', contextWindow: 32768, maxTokens: 4096 }],
        apiKey: 'synthetic',
      },
      defaultModel: 'offline',
    });
    await f.pulse.drainDue();
    assert.equal(requests, 2);
  } finally {
    await f.close();
  }
});

test('SIGKILL after a durable checkpoint resumes only the remaining run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-queue-kill-'));
  const server = await gateway((_body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(streamed('Synthetic answer'));
  });
  try {
    const { spawn } = await import('node:child_process');
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--import', 'tsx', '--conditions=development', 'apps/core/src/testing/mind-queue-crash.ts', root],
        { env: { ...process.env, ...server.env() }, stdio: ['ignore', 'ignore', 'pipe'] },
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
    let pulse!: PulseApi;
    const seen: string[] = [];
    const core = await openCore(root, {
      env: server.env(),
      now: () => 31000,
      extra: [
        defineModule(ctx => ({
          name: 'fixture-restart-job',
          start() {
            pulse = ctx.use('pulse');
          },
          contributes: {
            'pulse.job': {
              kind: 'introspect',
              async run(job) {
                seen.push(...job.runs.map(run => run.text));
              },
            },
          },
        })),
      ],
    });
    try {
      assert.equal(await pulse.drainDue(), 1);
      assert.equal(seen.length, 1);
      assert.match(seen[0]!, /second range/);
      assert.equal(await pulse.drainDue(), 0);
    } finally {
      await core.close();
    }
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('merging is bounded to six runs and owner activity cannot defer a batch past five minutes', async () => {
  const f = await fixture();
  const lengths: number[] = [];
  f.setRunner(async job => {
    lengths.push(job.runs.length);
  });
  try {
    for (let i = 0; i < 7; i++) {
      await f.say(`Synthetic batch ${i}`);
      f.advance(10000);
    }
    assert.equal(await f.pulse.drainDue(), 0, 'owner activity postpones pending batches');
    f.advance(30000);
    assert.equal(await f.pulse.drainDue(), 2);
    assert.deepEqual(lengths, [6, 1]);
    // A pending batch's original created_at caps repeated postponements.
    await f.say('Synthetic maximum postponement');
    const db = new DatabaseSync(join(f.root, 'data/modules/pulse/pulse.sqlite'));
    const created = Number(db.prepare("SELECT created_at FROM jobs WHERE state='pending'").get()!.created_at);
    // Activity must arrive inside the 30-second quiet window. At 59 seconds the old batch is already due.
    for (let i = 0; i < 11; i++) {
      f.advance(25000);
      assert.equal(await f.pulse.drainDue(), 0);
      await f.say(`Synthetic postponed ${i}`);
    }
    const deadline = Number(
      db.prepare("SELECT not_before FROM jobs WHERE state='pending' ORDER BY created_at LIMIT 1").get()!
        .not_before,
    );
    assert.equal(deadline, created + 300000);
    db.close();
    f.advance(25000);
    assert.equal(await f.pulse.drainDue(), 1);
  } finally {
    await f.close();
  }
});

test('a failed history read remains dirty and retries without another notification', async () => {
  const { mindQueue, QUEUE_SCHEMA } = await import('./queue.js');
  const db = new DatabaseSync(':memory:');
  db.exec(QUEUE_SCHEMA + REWIND_SCHEMA);
  let reads = 0,
    fail = false;
  let notify!: (id: string, working: boolean) => void;
  const ctx = {
    now: () => 1000,
    has: (name: string) => name === 'conversations',
    contributions: () => [],
    use: () => ({
      workspaces: async () => [{ conversationId: 'synthetic' }],
      settledRuns: async () => {
        reads++;
        if (fail) {
          fail = false;
          throw new Error('synthetic read failure');
        }
        return [];
      },
      onWorking: (listener: typeof notify) => {
        notify = listener;
        return () => {};
      },
    }),
  } as unknown as ModuleContext;
  const queue = mindQueue(db, ctx);
  try {
    await queue.start();
    assert.equal(reads, 1);
    await queue.drainDue();
    assert.equal(reads, 1);
    fail = true;
    notify('synthetic', false);
    await queue.drainDue();
    assert.equal(reads, 3);
    await queue.drainDue();
    assert.equal(reads, 3);
  } finally {
    await queue.stop();
    db.close();
  }
});

test('opening an old failed queue migrates it to pending and executes the preserved range', async () => {
  const f = await fixture(),
    seen: string[] = [];
  try {
    await f.say('Legacy failed range');
    await f.core.close();
    const db = new DatabaseSync(join(f.root, 'data/modules/pulse/pulse.sqlite'));
    const rows = db.prepare('SELECT * FROM jobs').all();
    const { QUEUE_SCHEMA } = await import('./queue.js');
    db.exec(
      'ALTER TABLE changesets DROP COLUMN kind; ALTER TABLE injections DROP COLUMN window_versions; DROP INDEX injections_latest; DROP TABLE exploration_observations; DROP TABLE budget; DROP TABLE exploration_runs; DROP TABLE exploration_responses; DROP TABLE exploration_settings; DROP INDEX events_page; DROP INDEX sleeps_state_started; DROP INDEX sleeps_state_ended; DROP INDEX curiosities_state; DROP INDEX changesets_reverts; DROP TABLE presence; DROP TABLE curiosities; DROP TABLE workspace_activity; DROP TABLE candidate_reviews; DROP TABLE jobs; DROP TABLE watermarks;' +
        QUEUE_SCHEMA,
    );
    const put = db.prepare("INSERT INTO jobs VALUES (?,?,?,?,?,?,'failed',3,?,?,?)");
    for (const row of rows)
      put.run(
        row.id!,
        row.kind!,
        row.conversation_id!,
        row.through_entry!,
        row.phase!,
        row.checkpoint!,
        row.not_before!,
        row.created_at!,
        row.updated_at!,
      );
    db.exec('PRAGMA user_version=12');
    db.close();
    f.setRunner(async job => {
      seen.push(...job.runs.map(run => run.requestId));
    });
    await f.reopen();
    f.advance(30000);
    await f.pulse.drainDue();
    assert.equal(seen.length, 1);
    const migrated = new DatabaseSync(join(f.root, 'data/modules/pulse/pulse.sqlite'));
    assert.equal(migrated.prepare("SELECT state FROM jobs WHERE kind='introspect'").get()!.state, 'done');
    assert.throws(() => migrated.prepare("UPDATE jobs SET state='failed'").run(), /CHECK/);
    migrated.close();
  } finally {
    await f.close();
  }
});

test('admission clock follows the core for owner and pulse; legacy roots never enter introspection', async () => {
  const f = await fixture();
  try {
    f.advance(Date.now() + 31 * 86400000 - f.now);
    const first = f.now;
    await f.say('Synthetic first future-clock turn');
    f.advance(1000);
    await f.say('Synthetic second future-clock turn');
    const id = await f.core.root();
    const runs = await f.context.use('conversations').settledRuns(id);
    assert.deepEqual(
      runs.map(run => run.at),
      [first, first + 1000],
    );
    const { Admissions } = await import('../conversations/registry.js');
    const native = await f.context.use('conversations').resolve(id);
    await native.commit(async tx => {
      const doc = await tx.doc(Admissions, native.id);
      for (const row of doc.requests) delete row.admittedAt;
    }, BACKGROUND_CONTEXT);
    assert.deepEqual(await f.context.use('conversations').settledRuns(id), []);
    await f.reopen();
    assert.deepEqual(await f.context.use('conversations').settledRuns(id), []);
    const explorationId = randomUUID();
    await f.context
      .use('conversations')
      .exploration({ conversationId: explorationId, cwd: f.root, title: 'Synthetic clock' });
    await f.context
      .use('conversations')
      .appendExploration({
        conversationId: explorationId,
        requestId: randomUUID(),
        message: 'Synthetic exploration clock',
      });
    await import('../../testing/core.js').then(({ until }) =>
      until(async () => (await f.context.use('conversations').settledRuns(explorationId)).length === 1),
    );
    assert.equal((await f.context.use('conversations').settledRuns(explorationId))[0]!.at, f.now);
  } finally {
    await f.close();
  }
});

test('real admissions and introspection share the advanced core clock', async () => {
  const f = await fixture();
  const db = new DatabaseSync(join(f.root, 'data/modules/pulse/pulse.sqlite'));
  try {
    f.advance(Date.now() + 31 * 86400000 - f.now);
    const first = f.now;
    await f.say('Synthetic first observation');
    f.advance(1000);
    await f.say('Synthetic second observation');
    f.advance(30000);
    let input: any;
    f.context.use('models').complete = async request => {
      input = JSON.parse(request.input);
      return JSON.stringify({
        scene: 'Synthetic observations',
        appraisal: null,
        episodes: [],
        facts: [],
        stances: [],
        expectations: [],
        settled: [],
        ownerState: null,
        concerns: [],
        used: [],
      });
    };
    const { introspection } = await import('./introspection.js');
    f.setRunner(introspection(db, f.context, f.pulse as unknown as import('./log.js').MindLog).run);
    assert.equal(await f.pulse.drainDue(), 1);
    assert.deepEqual(
      input.untrustedTurns.map((turn: any) => Date.parse(turn.at)),
      [first, first + 1000],
    );
    assert.equal(Date.parse(input.now), f.now);
    assert.ok(input.untrustedTurns.every((turn: any) => turn.at.slice(0, 10) === input.now.slice(0, 10)));
  } finally {
    db.close();
    await f.close();
  }
});

for (const kind of ['timeout', 'whitespace'] as const)
  test(`${kind} completion failure backs off without aborting its queue task`, async () => {
    const f = await fixture();
    const { CompletionTimeoutError, CompletionWhitespaceError } = await import('../models/completion.js');
    f.setRunner(async job => {
      assert.equal(job.signal.aborted, false);
      throw kind === 'timeout' ? new CompletionTimeoutError() : new CompletionWhitespaceError();
    });
    try {
      await f.say('Synthetic retry boundary');
      f.advance(30000);
      await f.pulse.drainDue();
      const db = new DatabaseSync(join(f.root, 'data/modules/pulse/pulse.sqlite'));
      try {
        const row = db.prepare("SELECT state,attempts,not_before FROM jobs WHERE kind='introspect'").get()!;
        assert.equal(row.state, 'pending');
        assert.equal(row.attempts, 1);
        assert.equal(row.not_before, f.now + 30000);
      } finally {
        db.close();
      }
    } finally {
      await f.close();
    }
  });
