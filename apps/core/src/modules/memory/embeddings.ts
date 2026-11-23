import { transaction } from '../../runtime/mind-store.js';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import type { Op } from '../../runtime/mind.js';
import { setImmediate as yieldLoop } from 'node:timers/promises';
import { memoryOp, type MemoryStore } from './store.js';
import type { MemoryApi, Cue } from './types.js';
export const cueText = (title: string, when: string) => `${title}\n${when}`;
const textHash = (text: string) => createHash('sha256').update(text).digest('hex');
export function cosine(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) return 0;
  let dot = 0,
    aa = 0,
    bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    aa += a[i]! ** 2;
    bb += b[i]! ** 2;
  }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0;
}
function thresholdDot(
  data: Float32Array,
  a: number,
  b: number,
  dims: number,
  tails: Float64Array,
  ta: number,
  tb: number,
) {
  let dot = 0;
  for (let start = 0; start < dims; start += 64) {
    const end = Math.min(dims, start + 64);
    for (let i = start; i < end; i++) dot += data[a + i]! * data[b + i]!;
    if (end < dims && dot + Math.sqrt(tails[ta + end / 64]! * tails[tb + end / 64]!) < 0.75 - 1e-12)
      return -2;
  }
  return dot;
}
export async function memoryEmbeddings(store: MemoryStore) {
  const db = store.db;
  const cache = new Map<string, Cue>();
  function refresh(id: string) {
    const row = db
      .prepare(
        "SELECT n.id,n.title,n.when_to_recall,e.model,e.text_hash FROM nodes n LEFT JOIN cue_embeddings e ON e.node_id=n.id WHERE n.id=? AND n.status='active'",
      )
      .get(id);
    if (!row) {
      cache.delete(id);
      return;
    }
    cacheRow(row);
  }
  function cacheRow(row: Record<string, unknown>) {
    const id = String(row.id);
    const text = cueText(String(row.title), String(row.when_to_recall));
    const prior = cache.get(id);
    cache.set(id, {
      nodeId: id,
      text,
      textHash: prior?.text === text ? prior.textHash : textHash(text),
      embedded:
        row.model === null
          ? null
          : { model: String(row.model), textHash: Buffer.from(row.text_hash as Uint8Array).toString('hex') },
    });
  }
  let started = performance.now();
  for (const row of db
    .prepare(
      "SELECT n.id,n.title,n.when_to_recall,e.model,e.text_hash FROM nodes n LEFT JOIN cue_embeddings e ON e.node_id=n.id WHERE n.status='active'",
    )
    .iterate()) {
    cacheRow(row);
    if (performance.now() - started >= 4) {
      await yieldLoop();
      started = performance.now();
    }
  }
  store.onChange(ops => {
    const ids = new Set<string>();
    for (const op of ops)
      if (op.op === 'nodes') {
        const row = (op.after ?? op.before) as Record<string, unknown>;
        if (
          op.after === null ||
          op.before === null ||
          ['title', 'when_to_recall', 'status'].some(
            k => (op.before as Record<string, unknown>)[k] !== row[k],
          )
        )
          ids.add(String(row.id));
      }
    for (const id of ids) refresh(id);
  });
  function cues(): readonly Cue[] {
    return [...cache.values()];
  }
  function cueVectors(model: string) {
    return db
      .prepare(
        "SELECT e.*,n.title,n.when_to_recall FROM cue_embeddings e JOIN nodes n ON n.id=e.node_id WHERE e.model=? AND n.status='active' ORDER BY e.node_id",
      )
      .all(model)
      .filter(
        row =>
          Buffer.from(row.text_hash as Uint8Array).toString('hex') ===
          textHash(cueText(String(row.title), String(row.when_to_recall))),
      )
      .map(row => {
        const bytes = Buffer.from(row.vector as Uint8Array);
        const vector = Array.from({ length: Number(row.dims) }, (_, i) => bytes.readFloatLE(i * 4));
        return { nodeId: String(row.node_id), vector };
      });
  }
  async function writeCueVectors(input: Parameters<MemoryApi['writeCueVectors']>[0], signal: AbortSignal) {
    let written = 0;
    const insert = db.prepare(
      'INSERT INTO cue_embeddings VALUES (?,?,?,?,?) ON CONFLICT(node_id) DO UPDATE SET model=excluded.model,dims=excluded.dims,vector=excluded.vector,text_hash=excluded.text_hash',
    );
    for (let offset = 0; offset < input.values.length; offset += 16) {
      signal.throwIfAborted();
      const changed: string[] = [];
      transaction(db, () => {
        for (const value of input.values.slice(offset, offset + 16)) {
          if (cache.get(value.nodeId)?.textHash !== value.textHash) continue;
          if (
            !value.vector.length ||
            value.vector.some(n => !Number.isFinite(n)) ||
            !value.vector.some(n => n !== 0)
          )
            throw new Error('invalid_cue_vector');
          const bytes = Buffer.allocUnsafe(value.vector.length * 4);
          for (let i = 0; i < value.vector.length; i++) {
            bytes.writeFloatLE(value.vector[i]!, i * 4);
            if (!Number.isFinite(bytes.readFloatLE(i * 4))) throw new Error('invalid_cue_vector');
          }
          insert.run(
            value.nodeId,
            input.model,
            value.vector.length,
            bytes,
            Buffer.from(value.textHash, 'hex'),
          );
          changed.push(value.nodeId);
        }
      });
      for (const id of changed) refresh(id);
      written += changed.length;
      await yieldLoop();
    }
    return written;
  }
  function clearCueEdges(limit: number): readonly Op[] {
    return db
      .prepare("SELECT * FROM edges WHERE kind='similar_cue' LIMIT ?")
      .all(limit)
      .map(row => memoryOp('edges', null, row as never));
  }
  function clearCueVectors(model: string | null, limit: number) {
    const rows = db
      .prepare('SELECT node_id FROM cue_embeddings WHERE ? IS NULL OR model<>? LIMIT ?')
      .all(model, model, limit);
    transaction(db, () => {
      const remove = db.prepare('DELETE FROM cue_embeddings WHERE node_id=?');
      for (const row of rows) remove.run(String(row.node_id));
    });
    for (const row of rows) refresh(String(row.node_id));
    return rows.length;
  }
  async function* weaveBatches(input: Parameters<MemoryApi['weaveBatches']>[0]) {
    const vectors: { nodeId: string; offset: number; dims: number; tail: number; key: string }[] = [];
    const pools = new Map<number, { data: Float32Array; tails: Float64Array; next: number }>();
    for (const row of db
      .prepare('SELECT dims,count(*) AS count FROM cue_embeddings WHERE model=? GROUP BY dims')
      .all(input.model)) {
      const dims = Number(row.dims),
        count = Number(row.count);
      pools.set(dims, {
        data: new Float32Array(dims * count),
        tails: new Float64Array((Math.ceil(dims / 64) + 1) * count),
        next: 0,
      });
    }
    const readPage = db.prepare(
      'SELECT * FROM cue_embeddings WHERE model=? AND node_id>? ORDER BY node_id LIMIT 64',
    );
    let cursor = '';
    while (true) {
      input.signal.throwIfAborted();
      const rows = readPage.all(input.model, cursor);
      if (!rows.length) break;
      cursor = String(rows.at(-1)!.node_id);
      for (const row of rows) {
        const cue = cache.get(String(row.node_id));
        if (!cue || cue.textHash !== Buffer.from(row.text_hash as Uint8Array).toString('hex')) continue;
        const bytes = row.vector as Uint8Array,
          dims = Number(row.dims),
          pool = pools.get(dims)!;
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
          offset = pool.next * dims,
          tail = pool.next * (Math.ceil(dims / 64) + 1);
        pool.next++;
        let norm = 0;
        for (let i = 0; i < dims; i++) {
          const n = view.getFloat32(i * 4, true);
          pool.data[offset + i] = n;
          norm += n * n;
        }
        norm = Math.sqrt(norm);
        if (!norm) continue;
        for (let i = 0; i < dims; i++) pool.data[offset + i] = pool.data[offset + i]! / norm;
        let suffix = 0;
        for (let i = dims - 1; i >= 0; i--) {
          suffix += pool.data[offset + i]! ** 2;
          if (i % 64 === 0) pool.tails[tail + i / 64] = suffix;
        }
        vectors.push({
          nodeId: String(row.node_id),
          offset,
          dims,
          tail,
          key: createHash('sha256').update(bytes).digest('hex'),
        });
      }
      await yieldLoop();
    }
    const existingEdges = db.prepare("SELECT * FROM edges WHERE src=? AND kind='similar_cue'");
    let yieldedAt = performance.now();
    const wanted = input.nodeIds === null ? null : new Set(input.nodeIds);
    const neighborhoods = new Map<string, { id: string; score: number }[]>();
    for (const src of vectors) {
      if ((input.after !== null && src.nodeId <= input.after) || (wanted && !wanted.has(src.nodeId)))
        continue;
      let best = neighborhoods.get(src.key);
      if (!best) {
        best = [];
        let worst = 0,
          comparisons = 0;
        for (const dst of vectors) {
          if (++comparisons % 64 === 0) {
            input.signal.throwIfAborted();
            if (performance.now() - yieldedAt >= 4) {
              await yieldLoop();
              yieldedAt = performance.now();
            }
          }
          if (dst.dims !== src.dims) continue;
          const pool = pools.get(src.dims)!;
          const dot = thresholdDot(
            pool.data,
            src.offset,
            dst.offset,
            src.dims,
            pool.tails,
            src.tail,
            dst.tail,
          );
          const score = Math.max(-1, Math.min(1, dot));
          if (score < 0.75) continue;
          if (best.length === 9) {
            const prior = best[worst]!;
            if (score < prior.score || (score === prior.score && dst.nodeId.localeCompare(prior.id) >= 0))
              continue;
            best[worst] = { id: dst.nodeId, score };
          } else best.push({ id: dst.nodeId, score });
          worst = 0;
          for (let i = 1; i < best.length; i++)
            if (
              best[i]!.score < best[worst]!.score ||
              (best[i]!.score === best[worst]!.score && best[i]!.id.localeCompare(best[worst]!.id) > 0)
            )
              worst = i;
        }
        neighborhoods.set(src.key, best);
      }
      best = [...best]
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .filter(dst => dst.id !== src.nodeId)
        .slice(0, 8);
      const existing = existingEdges.all(src.nodeId);
      const desired = new Map(best.map(dst => [dst.id, dst.score]));
      const ops: Op[] = [];
      for (const row of existing)
        if (!desired.has(String(row.dst))) ops.push(memoryOp('edges', null, row as never));
      for (const [dst, weight] of desired) {
        const before = existing.find(row => row.dst === dst);
        if (before && Number(before.weight) === weight) continue;
        ops.push(
          memoryOp(
            'edges',
            { src: src.nodeId, dst, kind: 'similar_cue', weight, updated_at: input.now },
            (before as never) ?? null,
          ),
        );
      }
      yield { ops, cursor: src.nodeId };
      await yieldLoop();
    }
  }
  return {
    cues,
    cueVectors,
    writeCueVectors,
    clearCueVectors,
    clearCueEdges,
    weaveBatches,
    hasCueData: () =>
      Boolean(
        db
          .prepare(
            "SELECT 1 FROM cue_embeddings UNION ALL SELECT 1 FROM edges WHERE kind='similar_cue' LIMIT 1",
          )
          .get(),
      ),
  };
}
