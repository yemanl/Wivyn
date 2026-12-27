import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { appliedThrough, transaction } from './mind-store.js';

export const MIND_DATABASES = ['memory', 'emotion', 'self', 'pulse'] as const;
export const PULSE_RUNTIME_TABLES = [
  'jobs',
  'watermarks',
  'injections',
  'workspace',
  'workspace_activity',
  'context_edits',
  'summaries',
  'budget',
  'exploration_settings',
  'sleeps',
  'sleep_activity',
  'exploration_runs',
  'exploration_responses',
  'exploration_observations',
  'reminders',
  'quiet_hours',
  'tool_receipts',
] as const;
const databaseSchema = z.strictObject({
  appliedSeq: z.number().int().nonnegative(),
  schemaVersion: z.number().int().nonnegative(),
});
const manifestSchema = z
  .strictObject({
    version: z.literal(1),
    sourceChannel: z.literal('stable'),
    blank: z.boolean(),
    logSeq: z.number().int().nonnegative(),
    databases: z
      .partialRecord(z.enum(MIND_DATABASES), databaseSchema)
      .refine(value => Object.keys(value).length === 0 || Object.keys(value).length === 4),
  })
  .refine(
    value =>
      (!value.blank || (value.logSeq === 0 && Object.keys(value.databases).length === 0)) &&
      Object.values(value.databases).every(database => database!.appliedSeq <= value.logSeq),
  );
export type MindSeedManifest = z.infer<typeof manifestSchema>;
export const MIND_SEED_MANIFEST = 'mind-seed.json';
export async function readMindSeed(directory: string): Promise<MindSeedManifest | null> {
  const text = await readFile(join(directory, MIND_SEED_MANIFEST), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  return text === null ? null : manifestSchema.parse(JSON.parse(text));
}
const exists = (path: string) =>
  lstat(path).then(
    () => true,
    error => {
      if (error.code === 'ENOENT') return false;
      throw error;
    },
  );
async function plain(path: string, directory: boolean) {
  const info = await lstat(path);
  if (info.isSymbolicLink() || (!directory && info.nlink > 1)) throw new Error('mind_seed_link_forbidden');
  if (directory ? !info.isDirectory() : !info.isFile()) throw new Error('mind_seed_invalid_path');
}
function clearRuntime(db: DatabaseSync) {
  for (const name of PULSE_RUNTIME_TABLES)
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name))
      db.exec(`DELETE FROM ${name}`);
}

/** Export sources only through SQLite's read-only connection; all mutations target private staging files. */
export async function stageMindSeed(
  source: string,
  target: string,
  blank = false,
  afterExport?: (name: (typeof MIND_DATABASES)[number]) => Promise<void> | void,
) {
  const staging = join(target, `.mind-staging-${randomUUID()}`);
  await mkdir(staging, { mode: 0o700 });
  const manifest: MindSeedManifest = { version: 1, sourceChannel: 'stable', blank, logSeq: 0, databases: {} };
  try {
    if (!blank) {
      const found = await Promise.all(
        MIND_DATABASES.map(name => exists(join(source, 'modules', name, `${name}.sqlite`))),
      );
      if (found.some(Boolean) && !found.every(Boolean)) throw new Error('mind_seed_incomplete_source');
      if (found.every(Boolean)) {
        await plain(join(source, 'modules'), true);
        for (const name of MIND_DATABASES) {
          const directory = join(source, 'modules', name),
            path = join(directory, `${name}.sqlite`),
            exported = join(staging, `${name}.sqlite`);
          await plain(directory, true);
          await plain(path, false);
          for (const suffix of ['-wal', '-shm'])
            if (await exists(path + suffix)) await plain(path + suffix, false);
          const reader = new DatabaseSync(path, { readOnly: true });
          try {
            reader.exec(`VACUUM INTO '${exported.replaceAll("'", "''")}'`);
          } finally {
            reader.close();
          }
          await chmod(exported, 0o600);
          const snapshot = new DatabaseSync(exported);
          try {
            if (snapshot.prepare('PRAGMA integrity_check').get()!.integrity_check !== 'ok')
              throw new Error('mind_seed_integrity');
            manifest.databases[name] = {
              appliedSeq: appliedThrough(snapshot),
              schemaVersion: Number(snapshot.prepare('PRAGMA user_version').get()!.user_version),
            };
            if (name === 'pulse') {
              manifest.logSeq = Number(
                snapshot.prepare('SELECT coalesce(max(seq),0) AS seq FROM changesets').get()!.seq,
              );
              transaction(snapshot, () => clearRuntime(snapshot));
            }
          } finally {
            snapshot.close();
          }
          await afterExport?.(name);
        }
        if (Object.values(manifest.databases).some(database => database!.appliedSeq > manifest.logSeq))
          throw new Error('mind_seed_log_behind_participant');
      }
    }
    await writeFile(join(staging, MIND_SEED_MANIFEST), JSON.stringify(manifest, null, 2) + '\n', {
      mode: 0o600,
    });
    // Validate the staged manifest and snapshots before moving any existing target database.
    manifestSchema.parse(manifest);
    for (const name of MIND_DATABASES) {
      const metadata = manifest.databases[name];
      if (!metadata) continue;
      const db = new DatabaseSync(join(staging, `${name}.sqlite`), { readOnly: true });
      try {
        if (
          appliedThrough(db) !== metadata.appliedSeq ||
          Number(db.prepare('PRAGMA user_version').get()!.user_version) !== metadata.schemaVersion
        )
          throw new Error('mind_seed_manifest_mismatch');
      } finally {
        db.close();
      }
    }
    return { staging, manifest };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

export async function installMindSeed(staging: string, target: string) {
  const backup = join(target, `.mind-backup-${randomUUID()}`),
    moved: { from: string; to: string }[] = [],
    installed: string[] = [];
  await mkdir(backup, { mode: 0o700 });
  try {
    if (await exists(join(target, 'modules'))) await plain(join(target, 'modules'), true);
    for (const name of MIND_DATABASES) {
      const directory = join(target, 'modules', name);
      if (await exists(directory)) await plain(directory, true);
      else await mkdir(directory, { recursive: true, mode: 0o700 });
      for (const suffix of ['', '-wal', '-shm']) {
        const from = join(directory, `${name}.sqlite${suffix}`),
          to = join(backup, `${name}.sqlite${suffix}`);
        if (await exists(from)) {
          await plain(from, false);
          await rename(from, to);
          moved.push({ from, to });
        }
      }
    }
    const priorManifest = join(target, MIND_SEED_MANIFEST);
    if (await exists(priorManifest)) {
      await plain(priorManifest, false);
      const to = join(backup, MIND_SEED_MANIFEST);
      await rename(priorManifest, to);
      moved.push({ from: priorManifest, to });
    }
    for (const name of MIND_DATABASES) {
      const source = join(staging, `${name}.sqlite`);
      if (!(await exists(source))) continue;
      const dest = join(target, 'modules', name, `${name}.sqlite`);
      await rename(source, dest);
      installed.push(dest);
    }
    await rename(join(staging, MIND_SEED_MANIFEST), priorManifest);
    installed.push(priorManifest);
    return backup;
  } catch (error) {
    for (const path of installed.reverse()) await rm(path, { force: true });
    for (const { from, to } of moved.reverse()) await rename(to, from);
    await rm(backup, { recursive: true, force: true });
    throw error;
  }
}
