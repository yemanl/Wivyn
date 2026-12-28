import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mindLog, LOG_SCHEMA } from './log.js';

test('changesets hash their kind directly without legacy_kind fallback', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-kind-'));
  const db = new DatabaseSync(join(root, 'pulse.sqlite'));
  try {
    db.exec(LOG_SCHEMA);
    assert.equal(
      db.prepare("SELECT 1 FROM pragma_table_info('changesets') WHERE name='legacy_kind'").get(),
      undefined,
    );
    const kindCol = db.prepare('SELECT "notnull" FROM pragma_table_info(\'changesets\') WHERE name=\'kind\'').get() as
      | { notnull: number }
      | undefined;
    assert.equal(kindCol?.notnull, 1, 'changesets.kind must be NOT NULL');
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
    // The kind is inside the hash: changing it afterwards is tampering.
    db.prepare("UPDATE changesets SET kind='revert' WHERE id=?").run(latest.id);
    await log.verify();
    assert.equal(db.prepare("SELECT count(*) AS n FROM events WHERE kind='tamper'").get()!.n, 1);
    assert.throws(() =>
      log.commit({
        origin: 'owner',
        kind: '' as never,
        summary: 'Invalid kind',
        ops: [],
      }),
    );
    await log.close();
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
