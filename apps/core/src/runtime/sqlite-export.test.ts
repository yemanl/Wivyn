import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { backup, DatabaseSync } from 'node:sqlite';

/**
 * B2-3 (WIVYN-125): can a database another process keeps writing in WAL mode be exported consistently, from a read-only
 * connection, with `VACUUM INTO` or with `node:sqlite`'s `backup()`? The 0.3.0 blueprint (11.5) wants `nightly:seed` to
 * copy the mind database out of a running Stable this way.
 */

const ROWS = 50;

/**
 * The writer: WAL mode, then one transaction after another, each adding `ROWS` rows of one batch and counting the batch
 * in `meta`. Every committed state has `count(*) = ROWS * batches`. It pauses a millisecond between commits and exits on
 * its own after a minute, so a test killed midway cannot leave it filling the disk, or as soon as `<path>.stop` exists.
 */
const WRITER = `
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(process.argv[1]);
const stop = process.argv[1] + '.stop';
const warm = Number(process.argv[2]);
db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
db.exec("CREATE TABLE IF NOT EXISTS rows (id INTEGER PRIMARY KEY, batch INTEGER NOT NULL, payload TEXT NOT NULL); CREATE TABLE IF NOT EXISTS meta (batches INTEGER NOT NULL); INSERT INTO meta SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM meta);");
const insert = db.prepare('INSERT INTO rows (batch, payload) VALUES (?, ?)');
const payload = 'x'.repeat(200);
const pause = new Int32Array(new SharedArrayBuffer(4));
const end = Date.now() + 60_000;
for (let batch = 1; Date.now() < end && !existsSync(stop); batch++) {
  db.exec('BEGIN IMMEDIATE');
  for (let row = 0; row < ${ROWS}; row++) insert.run(batch, payload);
  db.exec('UPDATE meta SET batches = batches + 1');
  db.exec('COMMIT');
  if (batch === warm) process.send?.({ ready: true });
  Atomics.wait(pause, 0, 0, 1);
}
db.close();
process.disconnect?.();
`;

/** The batches committed so far, read the way an export reads: from its own read-only connection. */
function committed(path: string) {
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try { return (db.prepare('SELECT batches FROM meta').get() as { batches: number }).batches; } finally { db.close(); }
  } catch { return 0; }
}

/** Starts the writer and resolves once it has committed `warm` batches. */
async function writer(path: string, warm: number) {
  const child = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', WRITER, path, String(warm)], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let stderr = '';
  child.stderr!.on('data', data => { stderr += data; });
  // Opening a reader before WAL initialization can lock its journal-mode conversion.
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('message', (message: { ready?: boolean }) => message.ready ? resolve() : reject(new Error('invalid_writer_ready')));
    child.once('exit', (code, signal) => reject(new Error(`writer exited: code=${code}, signal=${signal}, stderr=${stderr}`)));
  });
  return {
    latest: () => committed(path),
    /** Ask the writer to finish its batch and close cleanly, as Stable does when it quits. */
    finish: () => writeFileSync(`${path}.stop`, ''),
    stop: () => new Promise<void>(resolve => { if (child.exitCode !== null || child.signalCode !== null) return resolve(); child.once('exit', () => resolve()); child.kill('SIGKILL'); }),
  };
}

/** Whether `path` is a whole database at one transaction boundary: intact, every batch complete, counted in `meta`. */
function check(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    const { batches } = db.prepare('SELECT batches FROM meta').get() as { batches: number };
    const { rows } = db.prepare('SELECT count(*) AS rows FROM rows').get() as { rows: number };
    const partial = db.prepare('SELECT count(*) AS partial FROM (SELECT batch FROM rows GROUP BY batch HAVING count(*) != ?)').get(ROWS) as { partial: number };
    const { journal_mode: journal } = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
    return { integrity: integrity.integrity_check, batches, consistent: rows === batches * ROWS && partial.partial === 0, journal };
  } finally { db.close(); }
}

test('VACUUM INTO and a one-step backup() export a database under concurrent WAL writes, from a read-only connection; a stepwise backup() restarts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-export-'));
  const source = join(root, 'source');
  const out = join(root, 'out');
  await mkdir(source);
  await mkdir(out);
  const path = join(source, 'mind.sqlite');
  // About ten megabytes first, so an export takes long enough for the writer to commit while it runs.
  let stop = async () => {};
  try {
    const run = await writer(path, 1_000);
    stop = run.stop;
    const before = (await readdir(source)).sort();
    const reader = new DatabaseSync(path, { readOnly: true });
    try {
      const vacuumed = join(out, 'vacuum.sqlite');
      let startedAt = run.latest();
      let clock = performance.now();
      reader.exec(`VACUUM INTO '${vacuumed.replaceAll("'", "''")}'`);
      const vacuum = { ms: Math.round(performance.now() - clock), meanwhile: run.latest() - startedAt, ...check(vacuumed) };

      const whole = join(out, 'backup.sqlite');
      startedAt = run.latest();
      clock = performance.now();
      await backup(reader, whole, { rate: -1 });
      const oneStep = { ms: Math.round(performance.now() - clock), meanwhile: run.latest() - startedAt, ...check(whole) };

      // Neither export leaves anything in the source folder; each is intact and lands on a transaction boundary.
      assert.deepEqual((await readdir(source)).sort(), before);
      for (const result of [vacuum, oneStep]) {
        assert.equal(result.integrity, 'ok');
        assert.ok(result.consistent, 'one committed state');
        assert.ok(result.meanwhile > 0, 'the writer kept committing: the export does not block it');
      }
      // VACUUM INTO writes a compacted rollback-journal file; backup() copies the pages, WAL flag included.
      assert.equal(vacuum.journal, 'delete');
      assert.equal(oneStep.journal, 'wal');

      // In steps, a write from another connection restarts the copy from its first page, so under steady writes it
      // never finishes. Stop the writer at the first restart and it completes.
      let remaining = Number.POSITIVE_INFINITY;
      let restarted = false;
      await backup(reader, join(out, 'stepwise.sqlite'), { rate: 8, progress: ({ remainingPages }) => {
        if (remainingPages > remaining && !restarted) { restarted = true; run.finish(); }
        remaining = remainingPages;
      } });
      assert.ok(restarted, 'a concurrent write restarted the stepwise backup');
      assert.ok(check(join(out, 'stepwise.sqlite')).consistent);
      process.stdout.write(`# VACUUM INTO ${vacuum.ms} ms (writer +${vacuum.meanwhile}); one-step backup ${oneStep.ms} ms (writer +${oneStep.meanwhile})\n`);
    } finally { reader.close(); }
  } finally { await stop(); await rm(root, { recursive: true, force: true }); }
});
