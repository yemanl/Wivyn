import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir, cpus, release } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { openMemoryStore } from '../../../apps/core/src/modules/memory/store.js';
import { nodeRow } from '../../../apps/core/src/testing/memory-node.js';

const root = await mkdtemp(join(tmpdir(), 'wivyn-lexical-plan-'));
const store = await openMemoryStore(root, () => 1000);
let seed = 201;
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
const vocabulary = Array.from({ length: 4000 }, () => Array.from({ length: 9 }, () => String.fromCharCode(97 + Math.floor(random() * 26))).join(''));
try {
  const row = nodeRow('fixture', { kind: 'concept' });
  const keys = Object.keys(row);
  const put = store.db.prepare(`INSERT INTO nodes (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`);
  store.db.exec('BEGIN');
  for (let i = 0; i < 3000; i++) {
    const content = Array.from({ length: 35 }, () => vocabulary[Math.floor(random() * vocabulary.length)]).join(' ') + ` record ${i} 咖啡${String.fromCharCode(0x4e00 + i)}`;
    put.run(...Object.values({ ...row, id: `node-${i}`, title: `Record ${i}`, when_to_recall: content.slice(0, 80), content, status: i % 31 === 0 ? 'archived' : 'active' }));
  }
  store.db.exec('COMMIT');
  const queries = Array.from({ length: 30 }, (_, i) => vocabulary.slice(i * 3, i * 3 + 3).join(' ')).concat(['咖啡一', '咖啡丁']);
  const signatures = queries.map(query => createHash('sha256').update(JSON.stringify([...store.lexical(query)])).digest('hex'));
  for (let i = 0; i < 5; i++) store.lexical(queries[i]!);
  const samples = queries.map(query => { const start = performance.now(); store.lexical(query); return performance.now() - start; }).sort((a,b) => a-b);
  const source = await readFile('apps/core/src/modules/memory/store.ts', 'utf8');
  const result = { issue: 'WIVYN-201', realModelRequests: 0, machine: { cpu: cpus()[0]?.model, cores: cpus().length, release: release(), node: process.version }, seed: 201, nodes: 3000, vocabulary: 4000, wordsPerNode: 35, analyze: false, warmups: 5, samples: samples.length, p50: samples[15], p95: samples[30], signatures, storeSha256: createHash('sha256').update(source).digest('hex') };
  if (process.argv[3]) assert.deepEqual(signatures, JSON.parse(await readFile(process.argv[3], 'utf8')).signatures);
  await writeFile(process.argv[2] ?? '/tmp/lexical-plan.json', JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
} finally { store.close(); await rm(root, { recursive: true, force: true }); }
