import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir, cpus, totalmem, release } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate } from 'node:timers/promises';
import { createHash, randomUUID } from 'node:crypto';
import * as protocol from '@wivyn/protocol';
import { openRuntime } from '../../../apps/core/src/runtime/runtime.js';
import { defineModule, type ModuleContext, type ModuleFactory } from '../../../apps/core/src/runtime/module.js';
import { builtInModules } from '../../../apps/core/src/modules/index.js';
import { openMemoryStore, memoryTables } from '../../../apps/core/src/modules/memory/store.js';
import { archiveLimits } from '../../../apps/core/src/modules/memory/consolidation.js';
import { nodeRow } from '../../../apps/core/src/testing/memory-node.js';
import { gateway, streamed, settled, type TestCore } from '../../../apps/core/src/testing/core.js';

const root = await mkdtemp(join(tmpdir(), 'wivyn-archive-benchmark-'));
let now = new Date(2026, 5, 1, 12).getTime(), ctx!: ModuleContext;
const day = 86400000, nodes = 50000, old = 20000;
const body = 'Synthetic archival benchmark record describing a reproduced event, its observed outcome and the preserved evidence. '.repeat(8);
type Scan = { rows: number; pages: number; elapsedMs?: number; plannedArchives?: number };
const scans: Scan[] = [], admissions: { elapsedMs: number; duringScanAtEntry: boolean; duringScanAtExit: boolean }[] = [];
let activeScan: Scan | null = null, entered: (() => void) | undefined, measureOwner = false;
const originalPrepare = DatabaseSync.prototype.prepare;
let core: TestCore | undefined, modelCalls = 0;
const model = await gateway((_body, response) => { modelCalls++; response.writeHead(200, { 'Content-Type': 'text/event-stream' }); response.end(streamed('Synthetic arrival acknowledged.')); });
try {
  const store = await openMemoryStore(join(root, 'data/modules/memory'), () => now);
  const columns = memoryTables.nodes.columns;
  const insert = store.db.prepare(`INSERT INTO nodes(${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`);
  store.db.exec('BEGIN');
  for (let i = 0; i < nodes; i++) {
    const row = nodeRow(`archive-${String(i).padStart(5, '0')}`, { kind: 'concept', title: `Synthetic archival case ${i}`, content: body, when_to_recall: 'Synthetic archival fixture', created_at: now - (i < old ? 120 : 10) * day + Math.floor(i / 3), recent_access: i < old ? JSON.stringify(Array.from({ length: 8 }, (_, access) => now - access * day)) : '[]' });
    insert.run(...columns.map(key => row[key as keyof typeof row] as string | number | null));
  }
  store.db.exec('COMMIT');
  const plan = store.db.prepare("EXPLAIN QUERY PLAN SELECT * FROM nodes WHERE status='active' AND created_at<? AND (created_at,id)>(?,?) ORDER BY created_at,id LIMIT ?").all(now - 90 * day, now - 121 * day, '', archiveLimits.page).map(row => String(row.detail));
  store.close();
  DatabaseSync.prototype.prepare = function(sql) {
    const statement = originalPrepare.call(this, sql);
    if (sql.startsWith("SELECT * FROM nodes WHERE status='active' AND created_at<")) {
      const all = statement.all.bind(statement) as (...values: unknown[]) => ReturnType<typeof statement.all>;
      statement.all = (...values) => { const rows = all(...values); if (activeScan) { activeScan.rows += rows.length; activeScan.pages++; } return rows; };
    }
    return statement;
  };
  const observed = (factory: ModuleFactory): ModuleFactory => async context => {
    const module = await factory(context), input = module.contributes?.['conversations.input'];
    if (module.name !== 'pulse' || !input) return module;
    return { ...module, contributes: { ...module.contributes, 'conversations.input': async args => {
      const at = performance.now(), duringScanAtEntry = activeScan !== null;
      const result = await input(args);
      if (measureOwner) admissions.push({ elapsedMs: performance.now() - at, duringScanAtEntry, duringScanAtExit: activeScan !== null });
      return result;
    } } };
  };
  const host = await openRuntime({ home: join(root, 'home'), dataDirectory: join(root, 'data'), now: () => now, off: ['title'], modules: [
    ...builtInModules({ env: model.env() }).map(observed),
    defineModule(context => ({ name: 'archive-benchmark-observer', start() {
      ctx = context;
      const archive = ctx.use('memory').archive.bind(ctx.use('memory'));
      ctx.use('memory').archive = async (at, signal) => {
        const scan: Scan = { rows: 0, pages: 0 }, start = performance.now(); scans.push(scan); activeScan = scan;
        try {
          const pending = archive(at, signal);
          // The production async function has already scanned its first page before this notification.
          const notify = entered; entered = undefined; notify?.();
          const ops = await pending; scan.plannedArchives = ops.length; return ops;
        } finally { scan.elapsedMs = performance.now() - start; activeScan = null; }
      };
    } })),
  ] });
  const transport = { call: (module: string, method: string, input: unknown) => host.call({ module, method, input }), on: () => () => {} };
  const clients = Object.fromEntries(Object.entries(protocol).flatMap(([name, contract]) => contract && typeof contract === 'object' && 'name' in contract && 'methods' in contract ? [[name, protocol.createClient(contract as never, () => transport)]] : []));
  core = { ...clients, host, events: [], close: () => host.close(), root: async () => ((await (clients.conversations as TestCore['conversations']).list({})).conversations[0]!.conversationId) } as unknown as TestCore;
  await ctx.use('pulse').whenReady();
  const conversationId = await core.root(), input = ctx.contributions('conversations.input').at(-1)!;
  for (let i = 0; i < 100; i++) await input({ conversationId, requestId: `warm-${i}`, message: 'Synthetic arrival.', files: [], cwd: null });
  let heartbeatRunning = true, previous = performance.now(), maxScanGapMs = 0;
  const heartbeat = (async () => { while (heartbeatRunning) { await setImmediate(); const at = performance.now(); maxScanGapMs = Math.max(maxScanGapMs, at - previous); previous = at; } })();
  const completePlan = await ctx.use('memory').archive(now);
  heartbeatRunning = false; await heartbeat;
  assert.equal(completePlan.length, 0);
  assert.equal(scans[0]!.rows, old);
  const ready = new Promise<void>(resolve => { entered = resolve; });
  now += day;
  const draining = ctx.use('pulse').drainDue();
  await ready;
  measureOwner = true;
  const submissionStart = performance.now();
  await core.conversations.submit({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Please acknowledge this synthetic arrival.' });
  const ownerSubmissionMs = performance.now() - submissionStart;
  await draining; await settled(core, conversationId); measureOwner = false;
  const sleep = ctx.use('pulse').sleeps().at(-1)!;
  assert.equal(scans[1]!.rows, old);
  assert.equal(admissions.length, 1);
  assert.ok(admissions[0]!.duringScanAtEntry && admissions[0]!.duringScanAtExit);
  assert.equal(sleep.phase, 1);
  assert.equal(sleep.state, 'sleeping');
  const sourceHashes = Object.fromEntries(await Promise.all(['apps/core/src/modules/memory/consolidation.ts', 'apps/core/src/modules/memory/store.ts', 'apps/core/src/modules/pulse/consolidation.ts', 'evals/mind/bench/archive.ts'].map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')])));
  const result = { issue: 'WIVYN-200', machine: { cpu: cpus()[0]?.model, cores: cpus().length, memoryGiB: totalmem() / 2 ** 30, release: release(), node: process.version }, nodes, oldActiveNodes: old, oldHotNodes: old, contentCharacters: body.length, recentAccessesPerOldNode: 8, edges: 0, triggers: 0, archiveLimits, newColumns: 0, appendedMigration: 'CREATE INDEX nodes_archive ON nodes(status,created_at,id)', plan, warmupContributions: 100, scans, maxScanGapMs, ownerContribution: admissions[0], ownerSubmissionMs, sleepAfterOwner: { phase: sleep.phase, state: sleep.state }, fakeModelRequests: modelCalls, realModelRequests: 0, sourceHashes, method: 'Warm filesystem and real core after background truth readiness; 50k active concepts, 20k strictly older than90days, all hot with8 recent accesses, long synthetic bodies and no edges/triggers so both scans must traverse the entire eligible range. First scan is a read-only plan. The second is real sleep phase1; a real protocol owner message is submitted after its first yielded page. The unchanged production pulse input contribution is timed; protocol submission is separately timed. Every scan SQL page/row is observed without changing results. Setup, startup, warmups and teardown are excluded from scan timers.' };
  await writeFile(process.argv[2] ?? '/tmp/wivyn-archive.json', JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
  if (admissions[0]!.elapsedMs > 15) process.exitCode = 1;
} finally {
  await core?.close();
  DatabaseSync.prototype.prepare = originalPrepare;
  await model.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
