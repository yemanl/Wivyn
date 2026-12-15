import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { setImmediate } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { createHash, hash as oneShotHash } from 'node:crypto';
import { canonical, enCollator } from './mind-store.js';
import type { RowTable } from './mind-rows.js';

const BUCKETS = 4096;
const BUCKET_MASK = BUCKETS - 1;
const EMPTY_HASH = createHash('sha256').digest();

// Precomputed empty subtree hashes at every level (level 0 = leaf EMPTY_HASH).
const EMPTY_LEVELS: Uint8Array[] = [EMPTY_HASH];
{
  const tmp = Buffer.allocUnsafe(64);
  for (let lv = 1; lv <= 12; lv++) {
    const prev = EMPTY_LEVELS[lv - 1]!;
    tmp.set(prev, 0);
    tmp.set(prev, 32);
    EMPTY_LEVELS.push(oneShotHash('sha256', tmp, 'buffer'));
  }
}

// Reusable template of an empty 8192-node Merkle buffer so lazy init is a single memcpy.
const EMPTY_TREE_TEMPLATE = Buffer.allocUnsafe(BUCKETS * 2 * 32);
for (let i = 0; i < BUCKETS; i++) EMPTY_TREE_TEMPLATE.set(EMPTY_HASH, (BUCKETS + i) * 32);
for (let i = BUCKETS - 1; i > 0; i--) {
  const lv = 12 - (31 - Math.clz32(i));
  EMPTY_TREE_TEMPLATE.set(EMPTY_LEVELS[lv]!, i * 32);
}

let leafScratch = Buffer.allocUnsafe(65536);

function ensureScratch(bytes: number): Buffer {
  if (leafScratch.length < bytes) {
    let cap = leafScratch.length;
    while (cap < bytes) cap <<= 1;
    leafScratch = Buffer.allocUnsafe(cap);
  }
  return leafScratch;
}

function bucketOfString(key: string): number {
  return oneShotHash('sha256', key, 'buffer').readUInt16BE(0) & BUCKET_MASK;
}

function fastJsonString(v: string): string {
  const len = v.length;
  for (let i = 0; i < len; i++) {
    const c = v.charCodeAt(i);
    if (c < 0x20 || c === 0x22 || c === 0x5c || (c >= 0xd800 && c <= 0xdfff)) return JSON.stringify(v);
  }
  return '"' + v + '"';
}

function fastCanonicalValue(v: unknown): string {
  if (v === null) return 'null';
  const t = typeof v;
  if (t === 'string') return fastJsonString(v as string);
  if (t === 'number') return Number.isFinite(v as number) ? '' + (v as number) : 'null';
  if (t === 'boolean') return (v as boolean) ? 'true' : 'false';
  return canonical(v);
}

export function rowMerkle(db: DatabaseSync, tables: Record<string, RowTable>) {
  let format: Buffer | null = null;
  function getFormat(): Buffer {
    if (!format) {
      format = Buffer.from(
        `merkle-v4:${createHash('sha256').update(canonical(Object.fromEntries(Object.entries(tables).map(([name, config]) => [name, { keys: config.keys, columns: config.columns }])))).digest('hex')}:`,
      );
    }
    return format;
  }

  // Lazily allocated on first set/rebuild/digest so deferred startup pays 0 bytes & 0 Map allocations.
  let buckets: (Map<string, Uint8Array> | undefined)[] | null = null;
  let treeBuf: Buffer | null = null;
  let nonEmpty: Uint8Array | null = null;

  function ensureTree(): {
    buckets: (Map<string, Uint8Array> | undefined)[];
    treeBuf: Buffer;
    nonEmpty: Uint8Array;
  } {
    if (!buckets) {
      buckets = new Array(BUCKETS);
      treeBuf = Buffer.allocUnsafe(BUCKETS * 2 * 32);
      EMPTY_TREE_TEMPLATE.copy(treeBuf);
      nonEmpty = new Uint8Array(BUCKETS * 2);
    }
    return { buckets, treeBuf: treeBuf!, nonEmpty: nonEmpty! };
  }

  type CompiledTable = {
    name: string;
    keyPrefix: string;
    keys: readonly string[];
    keyColIndices: number[];
    colKeys: string[];
    colPrefixes: string[];
    selectSql: string;
    selectStmt?: StatementSync;
  };
  let compiledTables: CompiledTable[] | null = null;
  let tableByName: Record<string, CompiledTable> | null = null;

  function ensureCompiledTables(): { list: CompiledTable[]; byName: Record<string, CompiledTable> } {
    if (!compiledTables) {
      const list: CompiledTable[] = [];
      const byName: Record<string, CompiledTable> = {};
      for (const table of Object.keys(tables)) {
        const config = tables[table]!;
        const sortedCols = [...config.columns].sort(enCollator.compare);
        const keyColIndices = config.keys.map(k => sortedCols.indexOf(k));
        const entry: CompiledTable = {
          name: table,
          keyPrefix: `["${table}",[`,
          keys: config.keys,
          keyColIndices,
          colKeys: sortedCols,
          colPrefixes: sortedCols.map((k, idx) => (idx === 0 ? '{' : ',') + JSON.stringify(k) + ':'),
          selectSql: `SELECT ${sortedCols.join(',')} FROM ${table}`,
        };
        list.push(entry);
        byName[table] = entry;
      }
      compiledTables = list;
      tableByName = byName;
    }
    return { list: compiledTables, byName: tableByName! };
  }

  let epochStmt: StatementSync | null = null;
  let lastRebuildTc = -1;
  let lastRebuildDv = -1;
  let cachedDigest: Buffer | null = null;
  let dirtyBuckets: number[] = [];

  function readEpoch(): [number, number] {
    if (!epochStmt) {
      epochStmt = db.prepare('SELECT total_changes() AS tc, data_version AS dv FROM pragma_data_version');
      epochStmt.setReturnArrays(true);
    }
    return epochStmt.get() as unknown as [number, number];
  }

  function identityFromObj(t: CompiledTable, row: Record<string, unknown>): string {
    const ks = t.keys;
    if (ks.length === 1) return t.keyPrefix + fastCanonicalValue(row[ks[0]!]) + ']]';
    let out = t.keyPrefix + fastCanonicalValue(row[ks[0]!]);
    for (let i = 1; i < ks.length; i++) out += ',' + fastCanonicalValue(row[ks[i]!]);
    return out + ']]';
  }

  function identityFromTuple(t: CompiledTable, tuple: unknown[]): string {
    const idx = t.keyColIndices;
    if (idx.length === 1) return t.keyPrefix + fastCanonicalValue(tuple[idx[0]!]) + ']]';
    let out = t.keyPrefix + fastCanonicalValue(tuple[idx[0]!]);
    for (let i = 1; i < idx.length; i++) out += ',' + fastCanonicalValue(tuple[idx[i]!]);
    return out + ']]';
  }

  function rowHashFromObj(t: CompiledTable, row: Record<string, unknown>): Uint8Array {
    const keys = t.colKeys;
    const prefixes = t.colPrefixes;
    let payload = '';
    for (let i = 0; i < keys.length; i++) {
      payload += prefixes[i]! + fastCanonicalValue(row[keys[i]!]);
    }
    payload += '}';
    return oneShotHash('sha256', payload, 'buffer');
  }

  function rowHashFromTuple(t: CompiledTable, tuple: unknown[]): Uint8Array {
    const prefixes = t.colPrefixes;
    const len = prefixes.length;
    let payload = '';
    for (let i = 0; i < len; i++) {
      payload += prefixes[i]! + fastCanonicalValue(tuple[i]);
    }
    payload += '}';
    return oneShotHash('sha256', payload, 'buffer');
  }

  function hashPairInto(tb: Buffer, nodeIdx: number) {
    // Children 2*nodeIdx and 2*nodeIdx+1 sit contiguously at bytes [nodeIdx*64 .. nodeIdx*64+64).
    const srcOff = nodeIdx << 6;
    oneShotHash('sha256', tb.subarray(srcOff, srcOff + 64), 'buffer').copy(tb, nodeIdx << 5);
  }

  function computeLeaf(
    bks: (Map<string, Uint8Array> | undefined)[],
    tb: Buffer,
    ne: Uint8Array,
    index: number,
  ) {
    const map = bks[index];
    const count = map ? map.size : 0;
    const nodeIdx = BUCKETS + index;
    const destOff = nodeIdx << 5;
    if (count === 0) {
      tb.set(EMPTY_HASH, destOff);
      ne[nodeIdx] = 0;
      return;
    }
    ne[nodeIdx] = 1;
    if (count === 1) {
      for (const [key, value] of map!) {
        const buf = ensureScratch(key.length * 3 + 40);
        const kLen = buf.write(key, 4, 'utf8');
        buf.writeUInt32BE(kLen, 0);
        buf.set(value, 4 + kLen);
        oneShotHash('sha256', buf.subarray(0, 4 + kLen + 32), 'buffer').copy(tb, destOff);
      }
      return;
    }
    const entries = [...map!];
    if (count === 2) {
      if (enCollator.compare(entries[0]![0], entries[1]![0]) > 0) {
        const tmp = entries[0]!;
        entries[0] = entries[1]!;
        entries[1] = tmp;
      }
    } else {
      entries.sort((a, b) => enCollator.compare(a[0], b[0]));
    }
    let est = 64;
    for (let i = 0; i < count; i++) est += entries[i]![0].length * 3 + 36;
    const buf = ensureScratch(est);
    let off = 0;
    for (let i = 0; i < count; i++) {
      const entry = entries[i]!;
      const kLen = buf.write(entry[0], off + 4, 'utf8');
      buf.writeUInt32BE(kLen, off);
      buf.set(entry[1], off + 4 + kLen);
      off += 4 + kLen + 32;
    }
    oneShotHash('sha256', buf.subarray(0, off), 'buffer').copy(tb, destOff);
  }

  function ancestors(tb: Buffer, ne: Uint8Array, index: number) {
    for (let at = (BUCKETS + index) >> 1; at; at >>= 1) {
      const l = at << 1;
      const r = l | 1;
      if (ne[l]! | ne[r]!) {
        ne[at] = 1;
        hashPairInto(tb, at);
      } else {
        ne[at] = 0;
        const lv = 12 - (31 - Math.clz32(at));
        tb.set(EMPTY_LEVELS[lv]!, at << 5);
      }
    }
  }

  function set(table: string, row: Record<string, unknown>, exists: boolean) {
    lastRebuildTc = -1;
    lastRebuildDv = -1;
    cachedDigest = null;
    const { buckets: bks, treeBuf: tb, nonEmpty: ne } = ensureTree();
    const t = ensureCompiledTables().byName[table]!;
    const key = identityFromObj(t, row);
    const index = bucketOfString(key);
    let b = bks[index];
    if (exists) {
      if (!b) {
        b = new Map();
        bks[index] = b;
      }
      if (b.size === 0) dirtyBuckets.push(index);
      b.set(key, rowHashFromObj(t, row));
    } else if (b) {
      b.delete(key);
    }
    computeLeaf(bks, tb, ne, index);
    ancestors(tb, ne, index);
  }

  function clearBuckets(bks: (Map<string, Uint8Array> | undefined)[], tb: Buffer, ne: Uint8Array) {
    if (dirtyBuckets.length > 0 && dirtyBuckets.length < 1024) {
      for (let i = 0; i < dirtyBuckets.length; i++) {
        const idx = dirtyBuckets[i]!;
        bks[idx]?.clear();
        ne[BUCKETS + idx] = 0;
        tb.set(EMPTY_HASH, (BUCKETS + idx) << 5);
      }
    } else {
      for (let i = 0; i < BUCKETS; i++) {
        const b = bks[i];
        if (b && b.size) b.clear();
        ne[BUCKETS + i] = 0;
        tb.set(EMPTY_HASH, (BUCKETS + i) << 5);
      }
    }
    dirtyBuckets = [];
  }

  function finalizeTree(bks: (Map<string, Uint8Array> | undefined)[], tb: Buffer, ne: Uint8Array) {
    for (let i = 0; i < dirtyBuckets.length; i++) {
      computeLeaf(bks, tb, ne, dirtyBuckets[i]!);
    }
    for (let i = BUCKETS - 1; i > 0; i--) {
      const l = i << 1;
      const r = l | 1;
      if (ne[l]! | ne[r]!) {
        ne[i] = 1;
        hashPairInto(tb, i);
      } else if (ne[i]) {
        ne[i] = 0;
        const lv = 12 - (31 - Math.clz32(i));
        tb.set(EMPTY_LEVELS[lv]!, i << 5);
      }
    }
  }

  function getSelectStmt(t: CompiledTable): StatementSync {
    let stmt = t.selectStmt;
    if (!stmt) {
      stmt = db.prepare(t.selectSql);
      stmt.setReturnArrays(true);
      t.selectStmt = stmt;
    }
    return stmt;
  }

  function digest(): Buffer {
    const fmt = getFormat();
    const out = Buffer.allocUnsafe(fmt.length + 32);
    fmt.copy(out, 0);
    if (treeBuf) treeBuf.copy(out, fmt.length, 32, 64);
    else out.set(EMPTY_LEVELS[12]!, fmt.length);
    return out;
  }

  function rebuild(): Buffer {
    const [tc, dv] = readEpoch();
    if (cachedDigest !== null && tc === lastRebuildTc && dv === lastRebuildDv) {
      return cachedDigest;
    }
    const { buckets: bks, treeBuf: tb, nonEmpty: ne } = ensureTree();
    const { list } = ensureCompiledTables();
    clearBuckets(bks, tb, ne);
    for (let ti = 0; ti < list.length; ti++) {
      const t = list[ti]!;
      const rows = getSelectStmt(t).all() as unknown as unknown[][];
      for (let r = 0; r < rows.length; r++) {
        const tuple = rows[r]!;
        const key = identityFromTuple(t, tuple);
        const idx = bucketOfString(key);
        let b = bks[idx];
        if (!b) {
          b = new Map();
          bks[idx] = b;
        }
        if (b.size === 0) dirtyBuckets.push(idx);
        b.set(key, rowHashFromTuple(t, tuple));
      }
    }
    finalizeTree(bks, tb, ne);
    const out = digest();
    const [tcAfter, dvAfter] = readEpoch();
    if (tcAfter === tc && dvAfter === dv) {
      lastRebuildTc = tc;
      lastRebuildDv = dv;
      cachedDigest = out;
    }
    return out;
  }

  async function rebuildAsync(): Promise<Buffer> {
    const [tc, dv] = readEpoch();
    if (cachedDigest !== null && tc === lastRebuildTc && dv === lastRebuildDv) {
      return cachedDigest;
    }
    const { buckets: bks, treeBuf: tb, nonEmpty: ne } = ensureTree();
    const { list } = ensureCompiledTables();
    clearBuckets(bks, tb, ne);
    let started = performance.now();
    let tick = 0;
    for (let ti = 0; ti < list.length; ti++) {
      const t = list[ti]!;
      for (const tuple of getSelectStmt(t).iterate() as IterableIterator<unknown[]>) {
        const key = identityFromTuple(t, tuple);
        const idx = bucketOfString(key);
        let b = bks[idx];
        if (!b) {
          b = new Map();
          bks[idx] = b;
        }
        if (b.size === 0) dirtyBuckets.push(idx);
        b.set(key, rowHashFromTuple(t, tuple));
        if ((++tick & 63) === 0 && performance.now() - started >= 4) {
          await setImmediate();
          started = performance.now();
        }
      }
    }
    for (let i = 0; i < dirtyBuckets.length; i++) {
      computeLeaf(bks, tb, ne, dirtyBuckets[i]!);
      if ((i & 127) === 127 && performance.now() - started >= 4) {
        await setImmediate();
        started = performance.now();
      }
    }
    for (let i = BUCKETS - 1; i > 0; i--) {
      const l = i << 1;
      const r = l | 1;
      if (ne[l]! | ne[r]!) {
        ne[i] = 1;
        hashPairInto(tb, i);
      } else if (ne[i]) {
        ne[i] = 0;
        const lv = 12 - (31 - Math.clz32(i));
        tb.set(EMPTY_LEVELS[lv]!, i << 5);
      }
      if ((i & 255) === 0 && performance.now() - started >= 4) {
        await setImmediate();
        started = performance.now();
      }
    }
    const out = digest();
    const [tcAfter, dvAfter] = readEpoch();
    if (tcAfter === tc && dvAfter === dv) {
      lastRebuildTc = tc;
      lastRebuildDv = dv;
      cachedDigest = out;
    }
    return out;
  }

  return { set, rebuild, rebuildAsync, digest };
}
