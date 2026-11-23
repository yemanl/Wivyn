import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { canonical, hash } from '../../runtime/mind-store.js';
import { mindLog, LOG_SCHEMA, KIND_SCHEMA } from './log.js';

test('changesets journaled before kinds keep a valid hash chain and gain a derived kind; new ones hash theirs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-kind-'));
  const db = new DatabaseSync(join(root, 'pulse.sqlite'));
  try {
    db.exec(LOG_SCHEMA);
    let prevHash = new Uint8Array() as Uint8Array;
    const legacy = [
      { origin: 'sleep', summary: 'Sleep s-1 phase 4' },
      { origin: 'owner', summary: 'Reverted sleep s-1' },
      { origin: 'tool', summary: 'memory_revise task:call' },
      { origin: 'explore', summary: 'Curiosity answered' },
      { origin: 'owner', summary: 'Forgot memory behind evidence barriers' },
      { origin: 'turn', summary: 'Something no longer written' },
    ] as const;
    legacy.forEach((draft, index) => {
      // The record exactly as the log hashed it before kinds existed.
      const base = {
        ...draft,
        id: `legacy-${index}`,
        seq: index + 1,
        createdAt: 1000 + index,
        ops: [],
        rejected: [],
        prevHash,
      };
      const digest = hash(base);
      db.prepare(
        'INSERT INTO changesets (seq,id,origin,summary,ops,rejected,created_at,prev_hash,hash) VALUES (?,?,?,?,?,?,?,?,?)',
      ).run(
        base.seq,
        base.id,
        base.origin,
        base.summary,
        canonical([]),
        canonical([]),
        base.createdAt,
        prevHash,
        digest,
      );
      prevHash = digest;
    });
    db.exec(KIND_SCHEMA);
    assert.deepEqual(
      db
        .prepare('SELECT legacy_kind FROM changesets ORDER BY seq')
        .all()
        .map(row => row.legacy_kind),
      ['sleep_presence', 'revert_night', 'memory_revise', 'curiosity_answered', 'forget', 'introspect'],
    );
    const log = mindLog(
      db,
      () => [],
      () => 2000,
    );
    log.commit({
      origin: 'owner',
      kind: 'exploration_budget',
      summary: 'Updated exploration budget',
      ops: [],
    });
    await log.verify();
    assert.equal(db.prepare("SELECT count(*) AS n FROM events WHERE kind='tamper'").get()!.n, 0);
    const latest = log.records().at(-1)!;
    assert.equal(latest.kind, 'exploration_budget');
    assert.equal(
      db.prepare('SELECT legacy_kind FROM changesets WHERE id=?').get(latest.id)!.legacy_kind,
      null,
    );
    // The kind is inside the hash: changing it afterwards is tampering.
    db.prepare("UPDATE changesets SET kind='revert' WHERE id=?").run(latest.id);
    await log.verify();
    assert.equal(db.prepare("SELECT count(*) AS n FROM events WHERE kind='tamper'").get()!.n, 1);
    await log.close();
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
