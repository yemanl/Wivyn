import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { defineModule } from '../../runtime/module.js';
import type { MindParticipant, Op } from '../../runtime/mind.js';
import { openCore } from '../../testing/core.js';
import { testParticipant } from '../../testing/mind-participant.js';
import { mindLog, LOG_SCHEMA, KIND_SCHEMA } from './log.js';
import { APPLIED_SCHEMA, appliedThrough, applyOnce, hash, openMindStore } from '../../runtime/mind-store.js';

test('changesets persist rejections, invert once, record conflicts before replay and detect tampering', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-pulse-'));
  let api!: import('./types.js').PulseApi;
  let participant!: MindParticipant;
  let read!: (id: string) => unknown;
  const observer = defineModule(ctx => ({
    name: 'fixture-observer',
    start() {
      api = ctx.use('pulse');
      ({ participant, read } = ctx.use('fixture-self') as {
        participant: MindParticipant;
        read: typeof read;
      });
    },
  }));
  const extra = [testParticipant('self'), observer];
  let core = await openCore(root, { off: ['title', 'self'], extra, now: () => 1234 });
  const op = (after: string | null, before: string | null = null): Op => ({
    module: 'self',
    op: 'object',
    id: 'one',
    before,
    after,
  });
  try {
    await api.whenReady();
    const rejected = await api.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Rejected fixture',
      ops: [op('reject')],
    });
    assert.equal(rejected.rejected[0]?.reason, 'fixture_rejection');
    const first = await api.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'First',
      ops: [op('saved')],
    });
    assert.equal(read('one'), 'saved');
    const restored = await api.revert(first.changesetId);
    assert.deepEqual(restored.skipped, []);
    assert.equal(read('one'), null);
    const next = await api.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Next',
      ops: [op('new')],
    });
    await api.commit({ origin: 'owner', kind: 'owner_revise', summary: 'Later', ops: [op('later', 'new')] });
    const conflict = await api.revert(next.changesetId);
    assert.equal(conflict.skipped[0]?.reason, 'changed_after_changeset');
    assert.equal(read('one'), 'later');
    const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    const log = mindLog(
      db,
      () => [participant],
      () => 1234,
    );
    const records = log.records();
    assert.equal(records[0]!.ops.length, 0);
    assert.equal(records[0]!.rejected.length, 1);
    assert.equal(records.at(-1)!.rejected[0]!.reason, conflict.skipped[0]!.reason);
    for (const record of records) participant.apply(record);
    assert.equal(read('one'), 'later');
    await log.verify();
    await log.close();
    db.close();
    await core.close();
    core = await openCore(root, { off: ['title', 'self'], extra });
    await api.whenReady();
    assert.equal(read('one'), 'later');
    await core.close();
    const tamper = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    tamper.prepare("UPDATE changesets SET summary='changed' WHERE seq=1").run();
    tamper.close();
    core = await openCore(root, { off: ['title', 'self'], extra });
    const inspect = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    for (let i = 0; i < 100 && !inspect.prepare("SELECT 1 FROM events WHERE kind='tamper'").get(); i++)
      await new Promise(resolve => setImmediate(resolve));
    const events = inspect.prepare("SELECT * FROM events WHERE kind='tamper'").all();
    assert.equal(events.length, 1);
    assert.deepEqual(JSON.parse(String(events[0]!.detail)), { reason: 'mind_hash_chain_mismatch', seq: 1 });
    inspect.close();
    await api.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'After tampering',
      ops: [op('continues', 'later')],
    });
    assert.equal(read('one'), 'continues');
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('SIGKILL after the log commit replays participants before conversation recovery', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-pulse-crash-'));
  try {
    const exit = await new Promise<string | number | null>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--import', 'tsx', '--conditions=development', 'apps/core/src/testing/mind-crash.ts', root],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let errors = '';
      child.stderr.on('data', data => {
        errors += data;
      });
      child.on('error', reject);
      child.on('exit', (code, signal) =>
        signal === 'SIGKILL' ? resolve(signal) : reject(new Error(`${code}: ${errors}`)),
      );
    });
    assert.equal(exit, 'SIGKILL');
    const core = await openCore(root, {
      off: ['title', 'self'],
      extra: [
        testParticipant('self'),
        defineModule(ctx => ({
          name: 'fixture-recovery',
          async ready() {
            await ctx.use('pulse').whenReady();
            const { read } = ctx.use('fixture-self') as { read(id: string): unknown };
            assert.equal(read('one'), 'saved');
          },
        })),
      ],
    });
    await core.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a failed participant catches up from the cached durable tail before the next commit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-pulse-apply-'));
  const journal = await openMindStore(join(root, 'pulse.sqlite'), [LOG_SCHEMA, KIND_SCHEMA]);
  const store = await openMindStore(join(root, 'self.sqlite'), [APPLIED_SCHEMA]);
  let fail = true;
  const seen: number[] = [];
  const participant: MindParticipant = {
    name: 'self',
    validate: () => [],
    conflicts: () => [],
    appliedThrough: () => appliedThrough(store),
    digest: () => hash([]),
    apply(record) {
      if (fail) {
        fail = false;
        throw new Error('injected_application_failure');
      }
      applyOnce(
        store,
        record,
        1234,
        () => {
          seen.push(record.seq);
        },
        () => hash([]),
      );
    },
  };
  try {
    const log = mindLog(
      journal,
      () => [participant],
      () => 1234,
    );
    assert.throws(
      () => log.commit({ origin: 'owner', kind: 'owner_revise', summary: 'Durable before failure', ops: [] }),
      /injected_application_failure/,
    );
    log.commit({ origin: 'owner', kind: 'owner_revise', summary: 'Catch up then append', ops: [] });
    assert.deepEqual(seen, [1, 2]);
    log.replay();
    assert.deepEqual(seen, [1, 2]);
    assert.equal(log.records().length, 2);
    await log.verify();
    await log.close();
    assert.equal(journal.prepare('SELECT count(*) AS n FROM events').get()!.n, 0);
  } finally {
    journal.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('background verification yields, includes concurrent appends and reports a late corrupted record', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-chain-background-'));
  const db = await openMindStore(join(root, 'pulse.sqlite'), [LOG_SCHEMA, KIND_SCHEMA]);
  const log = mindLog(
    db,
    () => [],
    () => 1234,
  );
  try {
    for (let i = 0; i < 1000; i++)
      log.commit({ origin: 'owner', kind: 'owner_revise', summary: 'Synthetic chain', ops: [] });
    let completed = false;
    const verification = log.startVerification().then(() => {
      completed = true;
    });
    assert.equal(completed, false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(completed, false);
    log.commit({ origin: 'owner', kind: 'owner_revise', summary: 'Appended during verification', ops: [] });
    db.prepare("UPDATE changesets SET summary='corrupt appended record' WHERE seq=1001").run();
    await verification;
    const events = db.prepare("SELECT detail FROM events WHERE kind='tamper'").all();
    assert.equal(events.length, 1);
    assert.equal(JSON.parse(String(events[0]!.detail)).seq, 1001);
    db.prepare('DELETE FROM events').run();
    // A fresh intact chain can be appended to while verification is yielding without a false positive.
    db.prepare("UPDATE changesets SET summary='Appended during verification' WHERE seq=1001").run();
    const intact = log.verify();
    for (let i = 0; i < 5; i++) {
      await new Promise(resolve => setImmediate(resolve));
      log.commit({ origin: 'owner', kind: 'owner_revise', summary: 'Concurrent valid append', ops: [] });
    }
    await intact;
    assert.equal(db.prepare("SELECT count(*) AS n FROM events WHERE kind='tamper'").get()!.n, 0);
  } finally {
    await log.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
