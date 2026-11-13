import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { lockDataDirectory } from './lock.js';

export const RuntimeChannelSchema = z.enum(['stable', 'nightly', 'dev', 'uitest']);
export type RuntimeChannel = z.infer<typeof RuntimeChannelSchema>;

export const CHANNEL_MARKER_FILE = '.channel.json';
export const CHECKOUT_MIGRATION_MARKER = '.migrated-from-checkout.json';

const ChannelMarkerSchema = z.object({
  channel: RuntimeChannelSchema,
});

export function parseRuntimeChannel(raw: string | undefined): RuntimeChannel | undefined {
  if (!raw?.trim()) return undefined;
  const parsed = RuntimeChannelSchema.safeParse(raw.trim());
  if (!parsed.success) throw new Error('invalid_runtime_channel');
  return parsed.data;
}

/**
 * Resolves `inputPath` to an absolute canonical path even when leaf segments do not exist yet, walking up to the
 * deepest existing ancestor and calling `realpath` on it so symlinked parents cannot mask path aliasing.
 */
export async function resolveCanonicalPath(inputPath: string): Promise<string> {
  const trimmed = inputPath.trim();
  if (!trimmed) throw new Error('invalid_runtime_paths');
  let current = resolve(trimmed);
  const missing: string[] = [];
  while (true) {
    try {
      const resolvedAncestor = await realpath(current);
      return missing.length ? join(resolvedAncestor, ...missing.reverse()) : resolvedAncestor;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      const parent = dirname(current);
      if (parent === current) return resolve(trimmed);
      missing.push(basename(current));
      current = parent;
    }
  }
}

export function pathsOverlap(first: string, second: string): boolean {
  if (first === second) return true;
  const firstPrefix = first.endsWith(sep) ? first : first + sep;
  const secondPrefix = second.endsWith(sep) ? second : second + sep;
  return first.startsWith(secondPrefix) || second.startsWith(firstPrefix);
}

export function defaultChannelPaths(
  channel: Exclude<RuntimeChannel, 'uitest'>,
  options: { userHome?: string; repoRoot?: string } = {},
): { home: string; dataDirectory: string } {
  const userHome = options.userHome ?? homedir();
  switch (channel) {
    case 'stable':
      return {
        home: join(userHome, '.wivyn'),
        dataDirectory: join(userHome, 'Library', 'Application Support', 'Wivyn'),
      };
    case 'nightly':
      return {
        home: join(userHome, '.wivyn-nightly'),
        dataDirectory: join(userHome, 'Library', 'Application Support', 'Wivyn Nightly'),
      };
    case 'dev':
      return {
        home: join(userHome, '.wivyn-dev'),
        dataDirectory: resolve(options.repoRoot ?? process.cwd(), 'data'),
      };
  }
}

/**
 * Resolves `home` and `dataDirectory` for `channel`, checking canonical non-nesting and forbidding cross-channel root
 * aliasing (ADR-0020).
 */
export async function validateRuntimePaths(options: {
  home: string;
  dataDirectory: string;
  channel?: RuntimeChannel;
  userHome?: string;
}): Promise<{ home: string; dataDirectory: string; canonicalHome: string; canonicalDataDirectory: string }> {
  if (!options.home.trim() || !options.dataDirectory.trim()) throw new Error('invalid_runtime_paths');
  const resolvedHome = resolve(options.home.trim());
  const resolvedDataDirectory = resolve(options.dataDirectory.trim());
  const [canonicalHome, canonicalDataDirectory] = await Promise.all([
    resolveCanonicalPath(resolvedHome),
    resolveCanonicalPath(resolvedDataDirectory),
  ]);
  if (pathsOverlap(resolvedHome, resolvedDataDirectory) || pathsOverlap(canonicalHome, canonicalDataDirectory)) {
    throw new Error('invalid_runtime_paths');
  }

  const { channel } = options;
  if (channel) {
    const userHome = options.userHome ?? homedir();
    const stableDefaults = defaultChannelPaths('stable', { userHome });
    const nightlyDefaults = defaultChannelPaths('nightly', { userHome });
    const [stableHome, stableData, nightlyHome, nightlyData] = await Promise.all([
      resolveCanonicalPath(stableDefaults.home),
      resolveCanonicalPath(stableDefaults.dataDirectory),
      resolveCanonicalPath(nightlyDefaults.home),
      resolveCanonicalPath(nightlyDefaults.dataDirectory),
    ]);

    if (channel === 'stable') {
      for (const forbidden of [nightlyHome, nightlyData]) {
        if (pathsOverlap(canonicalHome, forbidden) || pathsOverlap(canonicalDataDirectory, forbidden)) {
          throw new Error('channel_path_conflict');
        }
      }
    } else {
      // `nightly`, `dev` and `uitest` may never touch Stable's roots, even via explicit env vars or symlinks.
      for (const forbidden of [stableHome, stableData]) {
        if (pathsOverlap(canonicalHome, forbidden) || pathsOverlap(canonicalDataDirectory, forbidden)) {
          throw new Error('channel_path_conflict');
        }
      }
      if (channel !== 'nightly') {
        for (const forbidden of [nightlyHome, nightlyData]) {
          if (pathsOverlap(canonicalHome, forbidden) || pathsOverlap(canonicalDataDirectory, forbidden)) {
            throw new Error('channel_path_conflict');
          }
        }
      }
    }
  }

  return { home: resolvedHome, dataDirectory: resolvedDataDirectory, canonicalHome, canonicalDataDirectory };
}

/** Records which runtime channel owns a data directory, refusing reuse across incompatible channels. */
export async function claimChannelDataDirectory(dataDirectory: string, channel: RuntimeChannel): Promise<void> {
  const markerPath = join(dataDirectory, CHANNEL_MARKER_FILE);
  const existing = await readFile(markerPath, 'utf8').then(raw => ChannelMarkerSchema.safeParse(JSON.parse(raw)), () => null);
  if (existing?.success && existing.data.channel !== channel) {
    throw new Error('channel_path_conflict');
  }
  if (!existing?.success) {
    const temp = `${markerPath}.tmp.${randomUUID()}`;
    await writeFile(temp, JSON.stringify({ channel }) + '\n', { mode: 0o600 });
    await rename(temp, markerPath);
  }
}

export type CheckoutMigrationResult =
  | { status: 'migrated'; source: string; target: string }
  | { status: 'already_migrated' | 'already_present' | 'no_legacy_db' | 'claimed_by_other_channel' };

/**
 * One-time migration of pre-channel `<repo>/data/wivyn.sqlite` into Stable's `~/Library/Application Support/Wivyn`
 * (ADR-0020). Acquires both `engine.lock`s, folds WAL cleanly via SQLite `VACUUM INTO` into a staging file, verifies
 * integrity, swaps atomically, and archives the checkout file so `dev` starts cleanly without duplicate history.
 */
export async function migrateLegacyCheckoutData(options: {
  legacyDataDirectory: string;
  stableDataDirectory: string;
}): Promise<CheckoutMigrationResult> {
  const [legacyDir, stableDir] = await Promise.all([
    resolveCanonicalPath(options.legacyDataDirectory),
    resolveCanonicalPath(options.stableDataDirectory),
  ]);
  if (pathsOverlap(legacyDir, stableDir)) throw new Error('invalid_runtime_paths');

  await mkdir(stableDir, { recursive: true, mode: 0o700 });
  const releaseStable = await lockDataDirectory(stableDir);
  try {
    const markerPath = join(stableDir, CHECKOUT_MIGRATION_MARKER);
    const targetDb = join(stableDir, 'wivyn.sqlite');
    const writeMarker = async (record: Record<string, unknown>) => {
      const temp = `${markerPath}.tmp.${randomUUID()}`;
      await writeFile(temp, JSON.stringify({ ...record, at: new Date().toISOString() }) + '\n', { mode: 0o600 });
      await rename(temp, markerPath);
    };

    if (await stat(markerPath).then(() => true, () => false)) {
      return { status: 'already_migrated' };
    }
    if (await stat(targetDb).then(() => true, () => false)) {
      await writeMarker({ status: 'already_present' });
      return { status: 'already_present' };
    }

    const legacyDb = join(legacyDir, 'wivyn.sqlite');
    if (!(await stat(legacyDb).then(info => info.isFile(), () => false))) {
      await writeMarker({ status: 'no_legacy_db', source: legacyDir });
      return { status: 'no_legacy_db' };
    }

    const legacyChannel = await readFile(join(legacyDir, CHANNEL_MARKER_FILE), 'utf8')
      .then(raw => ChannelMarkerSchema.safeParse(JSON.parse(raw)), () => null);
    if (legacyChannel?.success && legacyChannel.data.channel !== 'stable') {
      await writeMarker({ status: 'claimed_by_other_channel', channel: legacyChannel.data.channel });
      return { status: 'claimed_by_other_channel' };
    }

    const releaseLegacy = await lockDataDirectory(legacyDir);
    const stagingDb = join(stableDir, `wivyn.sqlite.tmp.${randomUUID()}`);
    try {
      const source = new DatabaseSync(legacyDb);
      try {
        const escaped = stagingDb.replaceAll("'", "''");
        source.exec(`VACUUM INTO '${escaped}'`);
      } finally {
        source.close();
      }

      const check = new DatabaseSync(stagingDb, { readOnly: true });
      try {
        const row = check.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined;
        if (row?.quick_check !== 'ok') throw new Error('sqlite_integrity_check_failed');
      } finally {
        check.close();
      }

      await chmod(stagingDb, 0o600);
      await rename(stagingDb, targetDb);
      await writeMarker({ status: 'migrated', source: legacyDb, target: targetDb });

      const archived = join(legacyDir, 'wivyn.sqlite.migrated-to-stable');
      await rename(legacyDb, archived).catch(() => {});
      await rm(`${legacyDb}-wal`, { force: true }).catch(() => {});
      await rm(`${legacyDb}-shm`, { force: true }).catch(() => {});
      return { status: 'migrated', source: legacyDb, target: targetDb };
    } catch (error) {
      await rm(stagingDb, { force: true }).catch(() => {});
      throw error;
    } finally {
      await releaseLegacy();
    }
  } finally {
    await releaseStable();
  }
}
