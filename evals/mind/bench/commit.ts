import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir, cpus, totalmem, release, arch } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { openMindStore, APPLIED_SCHEMA, appliedThrough, applyOnce, hash } from '../../../apps/core/src/runtime/mind-store.js';
import { mindLog } from '../../../apps/core/src/modules/pulse/log.js';
import type { MindParticipant } from '../../../apps/core/src/runtime/mind.js';

const root = await mkdtemp(join(tmpdir(), 'wivyn-commit-bench-'));
const makeLog: typeof mindLog = process.argv[3] ? (await import(pathToFileURL(resolve(process.argv[3])).href)).mindLog : mindLog;
const results = [];
try {
  for (const size of [0, 10_000, 50_000]) {
    const db = await openMindStore(join(root, `${size}/pulse.sqlite`), await import('../../../apps/core/src/modules/pulse/log.js').then(log => [log.LOG_SCHEMA, log.KIND_SCHEMA]));
    const stores = await Promise.all(['memory', 'emotion', 'self'].map(name => openMindStore(join(root, `${size}/${name}.sqlite`), [APPLIED_SCHEMA])));
    const participants = stores.map((store, i): MindParticipant => ({
      name: (['memory', 'emotion', 'self'] as const)[i]!,
      validate: () => [], conflicts: () => [],
      appliedThrough: () => appliedThrough(store), digest: () => hash([]),
      apply: record => applyOnce(store, record, 1234, () => {}, () => hash([])),
    }));
    // Seed with the candidate path so the baseline measures commits, not quadratic fixture creation.
    const seed = mindLog(db, () => participants, () => 1234);
    for (let i = 0; i < size; i++) seed.commit({ origin: 'owner',kind:'owner_revise', summary: 'Synthetic journal benchmark', ops: [] });
    const log = makeLog(db, () => participants, () => 1234);
    log.replay();
    const times: number[] = [];
    for (let i = 0; i < 600; i++) {
      const start = performance.now();
      log.commit({ origin: 'owner',kind:'owner_revise', summary: 'Synthetic journal benchmark', ops: [] });
      if (i >= 100) times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    results.push({ initialChangesets: size, warmup: 100, samples: 500, p50: times[249], p95: times[474] });
    console.log(results.at(-1));
    db.close();
    for (const store of stores) store.close();
  }
  await writeFile(process.argv[2] ?? '/tmp/pulse-commit.json', JSON.stringify({ machine: cpus()[0]?.model, cores: cpus().length, memoryGiB: totalmem() / 2 ** 30, os: release(), arch: arch(), node: process.version, results }, null, 2) + '\n');
} finally { await rm(root, { recursive: true, force: true }); }
