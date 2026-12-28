import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { INJECTIONS_SCHEMA, WINDOW_VERSIONS_SCHEMA, WINDOW_VERSIONS_NULLABLE_SCHEMA } from './input.js';
import { injectionHistory } from './injection-history.js';

// The oracle deliberately scans persisted rows instead of sharing the incremental reducer.
function oracle(db: DatabaseSync, conversation: string, epoch: number) {
  const windows = new Map<string, string>();
  let ownerLine: string | undefined;
  for (const row of db
    .prepare(
      'SELECT content,window_versions FROM injections WHERE conversation_id=? AND epoch=? ORDER BY created_at,rowid',
    )
    .all(conversation, epoch)) {
    for (const [id, version] of Object.entries(
      JSON.parse(String(row.window_versions ?? '{}')) as Record<string, string>,
    ))
      windows.set(id, version);
    const line = String(row.content)
      .split('\n')
      .find(line => line.startsWith('Owner state:'));
    if (line) ownerLine = line;
  }
  return { windows, ownerLine };
}
test('incremental injection state equals a full scan after append, edit, compensation, compaction and restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-injection-history-')),
    path = join(root, 'pulse.sqlite');
  let db = new DatabaseSync(path);
  db.exec(INJECTIONS_SCHEMA + WINDOW_VERSIONS_SCHEMA + WINDOW_VERSIONS_NULLABLE_SCHEMA);
  let history = injectionHistory(db);
  const check = (conversation = 'a', epoch = 0) => {
    const actual = history.read(conversation, epoch),
      expected = oracle(db, conversation, epoch);
    assert.deepEqual(
      { windows: actual.windows, ownerLine: actual.ownerLine },
      expected,
    );
  };
  const put = (request: string, at: number, epoch = 0) => {
    const content = `<window id="b" at="${at}">Synthetic ${at}</window>\nOwner state: ${at}`;
    db.prepare(
      'INSERT INTO injections (conversation_id,request_id,tokens,mood,created_at,epoch,mood_written,content) VALUES (?,?,?,?,?,?,?,?)',
    ).run('a', request, 20, '{}', at, epoch, 0, content);
    db.prepare('UPDATE injections SET window_versions=? WHERE request_id=?').run(
      JSON.stringify({ b: String(at) }),
      request,
    );
    history.append('a', epoch, {
      content,
      created_at: at,
      window_versions: JSON.stringify({ b: String(at) }),
    });
  };
  try {
    check();
    for (let i = 0; i < 30; i++) {
      put(String(i), i);
      check();
    }
    db.prepare('UPDATE injections SET content=? WHERE request_id=?').run('', '20');
    check();
    db.prepare('DELETE FROM injections WHERE request_id=?').run('29');
    check();
    put('backdated', 3);
    check();
    put('new-epoch', 40, 1);
    check('a', 1);
    check();
    const before = db.prepare('SELECT content FROM injections WHERE request_id=?').get('28')!;
    db.prepare('UPDATE injections SET content=? WHERE request_id=?').run('', '28');
    check();
    db.prepare('UPDATE injections SET content=? WHERE request_id=?').run(
      String(before.content),
      '28',
    );
    check();
    const external = new DatabaseSync(path);
    external.prepare('UPDATE injections SET content=? WHERE request_id=?').run('', '27');
    external.close();
    check();
    db.exec('BEGIN');
    db.prepare('DELETE FROM injections WHERE request_id=?').run('26');
    check();
    db.exec('ROLLBACK');
    check();
    db.close();
    db = new DatabaseSync(path);
    history = injectionHistory(db);
    check();
    check('a', 1);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
