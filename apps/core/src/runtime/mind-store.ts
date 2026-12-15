import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { ChangesetRecord } from './mind.js';

export const enCollator = new Intl.Collator('en');

export function canonical(value: unknown): string {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'string' || t === 'number' || t === 'boolean') return JSON.stringify(value);
  if (value instanceof Uint8Array) {
    const len = value.length;
    if (len === 0) return '[]';
    let out = '[' + value[0];
    for (let i = 1; i < len; i++) out += ',' + value[i];
    return out + ']';
  }
  if (Array.isArray(value)) {
    const len = value.length;
    if (len === 0) return '[]';
    let out = '[' + canonical(value[0]);
    for (let i = 1; i < len; i++) out += ',' + canonical(value[i]);
    return out + ']';
  }
  if (t === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.length === 0) return '{}';
    const definedKeys: string[] = [];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]!;
      if (obj[k] !== undefined) definedKeys.push(k);
    }
    if (definedKeys.length === 0) return '{}';
    if (definedKeys.length > 1) definedKeys.sort(enCollator.compare);
    let out = '{';
    for (let i = 0; i < definedKeys.length; i++) {
      const k = definedKeys[i]!;
      if (i > 0) out += ',';
      out += JSON.stringify(k) + ':' + canonical(obj[k]);
    }
    return out + '}';
  }
  return JSON.stringify(value);
}
export const hash = (value: unknown): Uint8Array => createHash('sha256').update(canonical(value)).digest();
export function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try { const value = run(); db.exec('COMMIT'); return value; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
export async function openMindStore(path: string, migrations: readonly string[]): Promise<DatabaseSync> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-32000; PRAGMA mmap_size=268435456; PRAGMA busy_timeout=5000;');
    const version = Number(db.prepare('PRAGMA user_version').get()!.user_version);
    if (version > migrations.length) throw new Error('mind_schema_too_new');
    for (let i = version; i < migrations.length; i++) transaction(db, () => {
      db.exec(migrations[i]!); db.exec(`PRAGMA user_version=${i + 1}`);
    });
    return db;
  } catch (error) { db.close(); throw error; }
}
export const APPLIED_SCHEMA = `CREATE TABLE applied (
  changeset_id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE,
  applied_at INTEGER NOT NULL, digest BLOB NOT NULL
);`;
type AppliedStmts = { maxSeq: StatementSync; exists: StatementSync; insert: StatementSync };
const appliedStmtCache = new WeakMap<DatabaseSync, AppliedStmts>();
function appliedStmts(db: DatabaseSync): AppliedStmts {
  let stmts = appliedStmtCache.get(db);
  if (!stmts) {
    stmts = {
      maxSeq: db.prepare('SELECT coalesce(max(seq), 0) AS seq FROM applied'),
      exists: db.prepare('SELECT 1 FROM applied WHERE changeset_id=?'),
      insert: db.prepare('INSERT INTO applied VALUES (?, ?, ?, ?)'),
    };
    appliedStmtCache.set(db, stmts);
  }
  return stmts;
}
export function appliedThrough(db: DatabaseSync): number {
  return Number(appliedStmts(db).maxSeq.get()!.seq);
}
export function applyOnce(db: DatabaseSync, record: ChangesetRecord, now: number, apply: () => void, digest: () => Uint8Array): void {
  const stmts = appliedStmts(db);
  transaction(db, () => {
    if (stmts.exists.get(record.id)) return;
    apply();
    stmts.insert.run(record.id, record.seq, now, digest());
  });
}
