import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openMemoryStore } from './store.js';
import { nodeRow } from '../../testing/memory-node.js';

test('admission memory lookups start at FTS or a node primary key after every migration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-query-plan-'));
  const store = await openMemoryStore(root, () => 1000);
  try {
    const row = nodeRow('fixture');
    const keys = Object.keys(row);
    store.db
      .prepare(`INSERT INTO nodes (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
      .run(...Object.values(row));
    const prepare = store.db.prepare.bind(store.db);
    const plans = new Map<string, string[]>();
    store.db.prepare = sql => {
      const statement = prepare(sql);
      return new Proxy(statement, {
        get(target, key) {
          if (key !== 'all' && key !== 'get') return Reflect.get(target, key, target);
          return (...args: any[]) => {
            if (/SELECT.*\b(?:FROM|JOIN) nodes\b/i.test(sql))
              plans.set(
                sql,
                prepare('EXPLAIN QUERY PLAN ' + sql)
                  .all(...args)
                  .map(row => String(row.detail)),
              );
            return (target[key] as (...args: any[]) => unknown).apply(target, args);
          };
        },
      });
    };
    assert.ok(store.lexical('coffee 咖啡').size > 0);
    assert.equal(store.nodes(['fixture']).length, 1);
    assert.equal([...plans.keys()].filter(sql => sql.includes('bm25')).length, 2);
    assert.equal(plans.size, 3);
    for (const [sql, plan] of plans) {
      assert.ok(!plan.some(step => /nodes_archive|\(status=\?\)/.test(step)), `${sql}: ${plan.join(' → ')}`);
      if (sql.includes('bm25')) {
        assert.match(plan[0]!, /SCAN nodes_(fts|bi) VIRTUAL TABLE/);
        assert.ok(plan.some(step => /SEARCH n USING INTEGER PRIMARY KEY/.test(step)));
      } else assert.match(plan[0]!, /SEARCH nodes USING INDEX sqlite_autoindex_nodes_1/);
    }
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
