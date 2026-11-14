import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

export const BLOB_LIMITS = {
  maxFileBytes: 1_048_576,          // 1 MiB per single file snapshot
  maxTurnBytes: 8 * 1_048_576,      // 8 MiB new blobs per turn
  maxTotalBytes: 64 * 1_048_576,    // 64 MiB total store budget
} as const;

export function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export type BlobStore = ReturnType<typeof openBlobStore>;

/**
 * Content-addressed immutable blob store under `<dataDirectory>/modules/changes/blobs` (WIVYN-113).
 * Never stores files in `home`. Enforces per-file, per-turn and total byte quotas; GC removes only unreferenced hashes.
 */
export function openBlobStore(
  rootDirectory: () => string,
  limits: { maxFileBytes?: number; maxTurnBytes?: number; maxTotalBytes?: number } = {},
) {
  const maxFileBytes = limits.maxFileBytes ?? BLOB_LIMITS.maxFileBytes;
  const maxTurnBytes = limits.maxTurnBytes ?? BLOB_LIMITS.maxTurnBytes;
  const maxTotalBytes = limits.maxTotalBytes ?? BLOB_LIMITS.maxTotalBytes;
  const blobsDir = () => join(rootDirectory(), 'blobs');

  async function currentTotalBytes(): Promise<number> {
    const dir = blobsDir();
    const entries = await readdir(dir).catch(() => []);
    let total = 0;
    for (const name of entries) {
      if (!/^[0-9a-f]{64}$/.test(name)) continue;
      const info = await stat(join(dir, name)).catch(() => null);
      if (info?.isFile()) total += info.size;
    }
    return total;
  }

  return {
    maxFileBytes,
    maxTurnBytes,
    maxTotalBytes,

    /**
     * Stores `bytes` if within `maxFileBytes`, `turnRemainingBytes` and `maxTotalBytes`.
     * Returns `{ sha256, stored: true, addedBytes }` when persisted or already present, or `{ sha256, stored: false, addedBytes: 0 }` when over quota.
     */
    async put(bytes: Buffer, turnUsedBytes = 0): Promise<{ sha256: string; stored: boolean; addedBytes: number }> {
      const digest = sha256Hex(bytes);
      if (bytes.byteLength > maxFileBytes) {
        return { sha256: digest, stored: false, addedBytes: 0 };
      }

      const dir = blobsDir();
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const target = join(dir, digest);

      const existing = await stat(target).catch(() => null);
      if (existing?.isFile() && existing.size === bytes.byteLength) {
        return { sha256: digest, stored: true, addedBytes: 0 };
      }

      if (turnUsedBytes + bytes.byteLength > maxTurnBytes) {
        return { sha256: digest, stored: false, addedBytes: 0 };
      }

      const total = await currentTotalBytes();
      if (total + bytes.byteLength > maxTotalBytes) {
        return { sha256: digest, stored: false, addedBytes: 0 };
      }

      const temp = join(dir, `.${digest}.tmp.${randomUUID()}`);
      const handle = await open(temp, 'w', 0o600);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await chmod(temp, 0o600);
      await rename(temp, target).catch(async err => {
        await rm(temp, { force: true }).catch(() => {});
        throw err;
      });
      return { sha256: digest, stored: true, addedBytes: bytes.byteLength };
    },

    /** Reads a stored blob by SHA-256 and verifies its content hash before returning. */
    async get(hash: string): Promise<Buffer | null> {
      if (!/^[0-9a-f]{64}$/.test(hash)) return null;
      const target = join(blobsDir(), hash);
      const bytes = await readFile(target).catch(() => null);
      if (!bytes) return null;
      if (sha256Hex(bytes) !== hash) return null;
      return bytes;
    },

    /** Deletes only blobs not in `referencedHashes`. */
    async collectGarbage(referencedHashes: ReadonlySet<string>): Promise<number> {
      const dir = blobsDir();
      const entries = await readdir(dir).catch(() => []);
      let removed = 0;
      for (const name of entries) {
        if (!/^[0-9a-f]{64}$/.test(name)) continue;
        if (referencedHashes.has(name)) continue;
        await rm(join(dir, name), { force: true }).catch(() => {});
        removed++;
      }
      return removed;
    },
  };
}
