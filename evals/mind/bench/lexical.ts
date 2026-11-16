import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir, cpus, release } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openMemoryStore } from '../../../apps/core/src/modules/memory/store.js';
import { nodeRow } from '../../../apps/core/src/testing/memory-node.js';

const root = await mkdtemp(join(tmpdir(), 'wivyn-lexical-'));
const store = await openMemoryStore(root, () => 1000);
const stats = (f: () => unknown) => {
  for (let i = 0; i < 100; i++) f();
  const samples = Array.from({ length: 500 }, () => { const at = performance.now(); f(); return performance.now() - at; }).sort((a,b) => a-b);
  return { p50: samples[249], p95: samples[474], samples };
};
try {
  const row = nodeRow('fixture', { title: 'common verification durable queue', content: 'common verification durable queue', when_to_recall: 'common verification durable queue' });
  const keys = Object.keys(row);
  const insert = store.db.prepare(`INSERT INTO nodes (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`);
  store.db.exec('BEGIN');
  for (let i = 0; i < 50000; i++) insert.run(...Object.values({ ...row, id: `node-${i}`, content: row.content + (i === 49999 ? ' quasarneedle' : '') }));
  store.db.exec('COMMIT');
  const query = 'common verification durable queue';
  assert.equal(store.lexical(query).size, 0);
  assert.ok(store.lexical(query + ' quasarneedle').has('node-49999'));
  const lexical = stats(() => store.lexical(query));
  const rare = stats(() => store.lexical(query + ' quasarneedle'));
  const db = new DatabaseSync(join(root, 'injections.sqlite'));
  db.exec('CREATE TABLE injections(conversation_id TEXT, created_at INTEGER, content TEXT)');
  const put = db.prepare('INSERT INTO injections VALUES(?,?,?)');
  db.exec('BEGIN'); for (let i=0;i<5000;i++) put.run('conversation', Math.floor(i/3), 'x'.repeat(900)); db.exec('COMMIT');
  const sql = 'SELECT * FROM injections WHERE conversation_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1';
  const read = () => db.prepare(sql).get('conversation');
  const before = stats(read);
  db.exec('CREATE INDEX injections_latest ON injections(conversation_id,created_at)');
  assert.equal(read()!.created_at, 1666);
  const after = stats(read);
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all('conversation');
  assert.ok(!JSON.stringify(plan).includes('TEMP B-TREE'));
  db.close();
  const result = { issue:'WIVYN-197', realModelRequests:0, machine:{cpu:cpus()[0]?.model,node:process.version,release:release()}, budget:128, maxTerms:32, nodes:50000, lexical, rare, latestInjection:{before,after,plan} };
  await writeFile(process.argv[2] ?? '/tmp/wivyn-lexical.json', JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify({ lexical:lexical.p50, rare:rare.p50, before:before.p50, after:after.p50 }));
  assert.ok(lexical.p50! <= 3); assert.ok(after.p50! <= 0.05);
} finally { store.close(); await rm(root,{recursive:true,force:true}); }
