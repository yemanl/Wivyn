import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ChangesetRecord } from './mind.js';

export function canonical(value: unknown): string {
  if (value instanceof Uint8Array) return JSON.stringify([...value]);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b, 'en')).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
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
    db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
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
export function appliedThrough(db: DatabaseSync): number {
  return Number(db.prepare('SELECT coalesce(max(seq), 0) AS seq FROM applied').get()!.seq);
}
export function applyOnce(db: DatabaseSync, record: ChangesetRecord, now: number, apply: () => void, digest: () => Uint8Array): void {
  transaction(db, () => {
    if (db.prepare('SELECT 1 FROM applied WHERE changeset_id=?').get(record.id)) return;
    apply();
    db.prepare('INSERT INTO applied VALUES (?, ?, ?, ?)').run(record.id, record.seq, now, digest());
  });
}
