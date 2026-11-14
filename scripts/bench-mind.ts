import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { arch, cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { bigrams, generate, lexical, loadGraph, score, spread, topics, TriggerAutomaton } from '../evals/mind/bench/activation.js';

const { values } = parseArgs({ options: {
  sizes: { type: 'string', default: '10000,50000' }, degree: { type: 'string', default: '8' },
  'hub-share': { type: 'string', default: '0.2' }, seed: { type: 'string', default: '140' },
  samples: { type: 'string', default: '500' }, warmup: { type: 'string', default: '100' },
  epsilon: { type: 'string', default: '0.0001' }, cap: { type: 'string', default: '2048' }, output: { type: 'string' },
} });
const options = {
  sizes: values.sizes!.split(',').map(Number), degree: Number(values.degree), hubShare: Number(values['hub-share']),
  seed: Number(values.seed), samples: Number(values.samples), warmup: Number(values.warmup), epsilon: Number(values.epsilon), cap: Number(values.cap),
};
assert.ok(options.sizes.every(size => Number.isInteger(size) && size >= 100));
assert.ok(Number.isInteger(options.degree) && options.degree > 0 && options.degree <= 100);
assert.ok(options.hubShare >= 0 && options.hubShare <= 1);
assert.ok(options.samples >= 100 && options.warmup >= 0 && options.epsilon > 0 && options.cap > 0);
const percentile = (samples: readonly number[], fraction: number) => [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * fraction) - 1]!;
const summary = (samples: readonly number[]) => ({ p50: percentile(samples, 0.5), p95: percentile(samples, 0.95), samples: samples.length });
function timed<T>(fn: () => T): [T, number] { const start = performance.now(); const value = fn(); return [value, performance.now() - start]; }
function memory() { globalThis.gc?.(); const { heapUsed, external, rss } = process.memoryUsage(); return { heapUsed, external, rss }; }
const delta = (before: ReturnType<typeof memory>, after: ReturnType<typeof memory>) => ({ heapUsed: after.heapUsed - before.heapUsed, external: after.external - before.external, rss: after.rss - before.rss });
const root = await mkdtemp(join(tmpdir(), 'wivyn-mind-benchmark-'));
const prototypeSource = await readFile(new URL('../evals/mind/bench/activation.ts', import.meta.url));
const sourceHash = createHash('sha256').update(prototypeSource).digest('hex');
const results: unknown[] = [];
let failed = false;
try {
  for (const count of options.sizes) {
    const path = join(root, count + '.sqlite');
    const [pages, generationMs] = timed(() => generate(path, { nodes: count, ...options }));
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const sqlite = db.prepare('SELECT sqlite_version() AS version').get();
      const beforeGraph = memory();
      const [graph, graphLoadMs] = timed(() => loadGraph(db, count));
      const graphMemory = delta(beforeGraph, memory());
      const triggerRows = db.prepare('SELECT term,node FROM triggers').all() as { term: string; node: number }[];
      const beforeAutomaton = memory();
      const [automaton, automatonBuildMs] = timed(() => new TriggerAutomaton(triggerRows));
      const automatonMemory = delta(beforeAutomaton, memory());
      assert.ok(automaton.match('anchor-42!').includes(42));
      assert.deepEqual(bigrams('咖啡馆'), ['咖啡', '啡馆']);
      const lex = lexical(db);
      const metricNames = ['trigram', 'bigram', 'trigger', 'spread', 'score', 'activate', 'prototypePreTurn'] as const;
      const metrics = Object.fromEntries(metricNames.map(name => [name, [] as number[]])) as Record<typeof metricNames[number], number[]>;
      let capped = 0, maxPushes = 0, maxTouched = 0, checksum = 0;
      function run(index: number, record: boolean) {
        const [english, chinese] = topics[index % topics.length]!;
        const query = index % 2 ? chinese : english.slice(1);
        const text = `Revisit ${query}; anchor-${(index * 97) % count}!`;
        const start = performance.now();
        const [tri, triMs] = timed(() => lex.trigram(query));
        const [bi, biMs] = timed(() => lex.bigram(query));
        const [triggers, triggerMs] = timed(() => automaton.match(text));
        const seeds = [...new Set([...tri, ...bi, ...triggers])].slice(0, 64);
        const [diffused, spreadMs] = timed(() => spread(graph, seeds, options.epsilon, options.cap));
        const [ranked, scoreMs] = timed(() => score(graph, diffused, index % 32));
        const activationMs = performance.now() - start;
        const focus = ranked.slice(0, 4);
        const tips = ranked.slice(4, 12);
        const rows = focus.map(item => db.prepare('SELECT title,body FROM nodes WHERE id=?').get(item.id) as { title: string; body: string });
        const mood = focus.reduce((sum, item) => sum + graph.nodes[item.id]!.valence * item.score, 0) / (focus.reduce((sum, item) => sum + item.score, 0) || 1) * 0.1;
        const inner = '<inner>\n' + rows.map((row, at) => `<m id="${focus[at]!.id}">${row.body}</m>`).join('\n') + '\n' + tips.map(item => `<tip id="${item.id}">${item.score.toFixed(3)}</tip>`).join('\n') + '\n</inner>';
        const preTurnMs = performance.now() - start;
        checksum += inner.length + mood;
        if (record) {
          for (const [name, ms] of Object.entries({ trigram: triMs, bigram: biMs, trigger: triggerMs, spread: spreadMs, score: scoreMs, activate: activationMs, prototypePreTurn: preTurnMs })) metrics[name as typeof metricNames[number]].push(ms);
          capped += Number(diffused.capped); maxPushes = Math.max(maxPushes, diffused.pushes); maxTouched = Math.max(maxTouched, diffused.touched.length);
        }
        return { activate: activationMs, prototypePreTurn: preTurnMs };
      }
      const firstQueryMs = run(0, false);
      for (let index = 0; index < options.warmup; index++) run(index, false);
      for (let index = 0; index < options.samples; index++) run(index, true);
      const quote = (text: string) => '"' + text.replaceAll('"', '""') + '"';
      const cjk = [];
      for (const [, chinese] of topics) {
        const truth = db.prepare('SELECT id FROM nodes WHERE instr(cue, ?) > 0 OR instr(body, ?) > 0').all(chinese, chinese) as { id: number }[];
        const expected = new Set(truth.map(row => row.id));
        const cases = {
          trigram: () => db.prepare('SELECT rowid-1 AS id FROM tri WHERE tri MATCH ?').all(quote(chinese)),
          bigram: () => db.prepare('SELECT rowid-1 AS id FROM bi WHERE bi MATCH ?').all(quote(chinese)),
          likeFallback: () => db.prepare('SELECT rowid-1 AS id FROM tri WHERE cue LIKE ? OR body LIKE ?').all('%' + chinese + '%', '%' + chinese + '%'),
        };
        const item: Record<string, unknown> = { query: chinese, expected: expected.size };
        for (const [name, query] of Object.entries(cases)) {
          const times: number[] = [];
          let found: { id: number }[] = [];
          query();
          for (let repeat = 0; repeat < 25; repeat++) { const [rows, ms] = timed(query); found = rows as { id: number }[]; times.push(ms); }
          const correct = new Set(found.filter(row => expected.has(row.id)).map(row => row.id)).size;
          item[name] = { recall: correct / expected.size, returned: found.length, ms: summary(times) };
          if (name !== 'trigram') assert.equal(correct, expected.size);
        }
        cjk.push(item);
      }
      const timings = Object.fromEntries(metricNames.map(name => [name, summary(metrics[name])]));
      const gate = { activateP95Under5ms: timings.activate!.p95 < 5, prototypePreTurnP95Under15ms: timings.prototypePreTurn!.p95 < 15 };
      if (count === 10_000 && (!gate.activateP95Under5ms || !gate.prototypePreTurnP95Under15ms)) failed = true;
      const result = { count, edges: graph.targets.length, triggers: triggerRows.length, generationMs, databaseBytes: (await stat(path)).size, sqlite, pages, graphLoadMs, graphMemory, automatonBuildMs, automatonMemory, automatonStates: automaton.states.length, firstQueryMs, timings, capped, maxPushes, maxTouched, checksum, cjk, gate };
      results.push(result);
      console.log(JSON.stringify({ count, graphLoadMs, automatonBuildMs, timings, gate }));
    } finally { db.close(); }
  }
  const report = {
    timestamp: new Date().toISOString(), sourceHash, options,
    machine: { cpu: cpus()[0]?.model, cores: cpus().length, arch: arch(), platform: platform(), kernel: release(), memoryBytes: totalmem(), node: process.version },
    state: 'Fresh synthetic on-disk databases; read-only reopen after generation, filesystem caches not flushed. Graph/automaton loaded once. First query un-warmed; timed queries after explicit warmup. Single process, sequential sizes, no network/core integration.',
    units: { timings: 'ms', memory: 'bytes after explicit GC; RSS is process delta, not peak' },
    results, passed: !failed,
  };
  const output = values.output ?? '/tmp/wivyn-mind-benchmark.json';
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  console.log('Report: ' + output);
  if (failed) { console.error('10k-node performance gate failed. Do not tune or proceed to production implementation.'); process.exitCode = 1; }
} finally { await rm(root, { recursive: true, force: true }); }
