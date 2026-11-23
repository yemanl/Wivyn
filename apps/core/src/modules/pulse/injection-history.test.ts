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
  const excluded = new Set<string>(),
    windows = new Map<string, string>();
  let ownerLine: string | undefined;
  for (const row of db
    .prepare(
      'SELECT node_ids,content,window_versions FROM injections WHERE conversation_id=? AND epoch=? ORDER BY created_at,rowid',
    )
    .all(conversation, epoch)) {
    for (const id of JSON.parse(String(row.node_ids)) as string[]) excluded.add(id);
    for (const [id, version] of Object.entries(
      JSON.parse(String(row.window_versions ?? '{}')) as Record<string, string>,
    ))
      windows.set(id, version);
    const line = String(row.content)
      .split('\n')
      .find(line => line.startsWith('Owner state:'));
    if (line) ownerLine = line;
  }
  return { excluded, windows, ownerLine };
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
      { excluded: actual.excluded, windows: actual.windows, ownerLine: actual.ownerLine },
      expected,
    );
  };
  const put = (request: string, at: number, epoch = 0) => {
    const content = `<window id="b" at="${at}">Synthetic ${at}</window>\nOwner state: ${at}`;
    db.prepare(
      'INSERT INTO injections (conversation_id,request_id,node_ids,tokens,mood,created_at,epoch,mood_written,content) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run('a', request, JSON.stringify([request]), 20, '{}', at, epoch, 0, content);
    db.prepare('UPDATE injections SET window_versions=? WHERE request_id=?').run(
      JSON.stringify({ b: String(at) }),
      request,
    );
    history.append('a', epoch, {
      node_ids: JSON.stringify([request]),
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
    db.prepare('UPDATE injections SET node_ids=?,content=? WHERE request_id=?').run('[]', '', '20');
    check();
    db.prepare('DELETE FROM injections WHERE request_id=?').run('29');
    check();
    put('backdated', 3);
    check();
    put('new-epoch', 40, 1);
    check('a', 1);
    check();
    const before = db.prepare('SELECT content,node_ids FROM injections WHERE request_id=?').get('28')!;
    db.prepare('UPDATE injections SET node_ids=?,content=? WHERE request_id=?').run('[]', '', '28');
    check();
    db.prepare('UPDATE injections SET node_ids=?,content=? WHERE request_id=?').run(
      String(before.node_ids),
      String(before.content),
      '28',
    );
    check();
    const external = new DatabaseSync(path);
    external.prepare('UPDATE injections SET node_ids=?,content=? WHERE request_id=?').run('[]', '', '27');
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
