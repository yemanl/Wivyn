import { DatabaseSync } from 'node:sqlite';

export const topics = [
  ['compiler', '编译'], ['database', '数据'], ['snapshot', '快照'], ['coffee', '咖啡'],
  ['journey', '旅行'], ['garden', '花园'], ['protocol', '协议'], ['memory', '记忆'],
  ['window', '窗口'], ['music', '音乐'], ['painting', '绘画'], ['testing', '测试'],
  ['queue', '队列'], ['notebook', '笔记'], ['sleep', '睡眠'], ['reading', '阅读'],
  ['friendship', '交往'], ['rollback', '回退'], ['design', '设计'], ['cooking', '烹饪'],
] as const;

export function random(seed: number) {
  let state = seed >>> 0;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 0x1_0000_0000; };
}

export function bigrams(text: string): string[] {
  return [...new Set([...text.matchAll(/\p{Script=Han}+/gu)].flatMap(match => {
    const chars = [...match[0]];
    return chars.slice(1).map((character, index) => chars[index]! + character);
  }))];
}
const tokenized = (text: string) => [...bigrams(text), ...(text.toLowerCase().match(/[a-z0-9]+/g) ?? [])].join(' ');
const quoted = (text: string) => '"' + text.replaceAll('"', '""') + '"';

export function generate(path: string, options: { nodes: number; degree: number; hubShare: number; seed: number }) {
  const { nodes, degree, hubShare, seed } = options;
  const rng = random(seed);
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE nodes(id INTEGER PRIMARY KEY, title TEXT, cue TEXT, body TEXT, valence REAL, arousal REAL, salience REAL, age REAL, accesses INTEGER, workspace INTEGER);
    CREATE TABLE edges(src INTEGER, dst INTEGER, weight REAL);
    CREATE TABLE triggers(term TEXT, node INTEGER);
    CREATE VIRTUAL TABLE tri USING fts5(cue, body, tokenize='trigram');
    CREATE VIRTUAL TABLE bi USING fts5(cue, body, tokenize='unicode61');
    BEGIN;
  `);
  const node = db.prepare('INSERT INTO nodes VALUES (?,?,?,?,?,?,?,?,?,?)');
  const tri = db.prepare('INSERT INTO tri(rowid,cue,body) VALUES (?,?,?)');
  const bi = db.prepare('INSERT INTO bi(rowid,cue,body) VALUES (?,?,?)');
  const edge = db.prepare('INSERT INTO edges VALUES (?,?,?)');
  const trigger = db.prepare('INSERT INTO triggers VALUES (?,?)');
  for (let id = 0; id < nodes; id++) {
    const [english, chinese] = topics[id % topics.length]!;
    const cue = `When discussing ${english} or ${chinese}, recall experiment ${id}.`;
    const body = `I worked on ${english}; I recorded ${chinese} details for case ${id}, with a result and an unresolved question. `
      + `I revisited variant ${Math.floor(rng() * nodes)} after ${Math.floor(rng() * 90)} days. `.repeat(4);
    node.run(id, `Case ${id}: ${english}`, cue, body, rng() * 2 - 1, rng() * 2 - 1, rng(), 60 + rng() * 90 * 86_400, 8 + Math.floor(rng() * 100), id % 32);
    tri.run(id + 1, cue, body); bi.run(id + 1, tokenized(cue), tokenized(body));
    trigger.run(`anchor-${id}!`, id); trigger.run(chinese, id);
    for (let at = 0; at < degree; at++) {
      const dst = rng() < hubShare ? Math.floor(rng() * Math.max(1, Math.floor(nodes * 0.01))) : Math.floor(rng() * nodes);
      edge.run(id, dst, 0.25 + rng());
    }
  }
  db.exec('COMMIT; INSERT INTO tri(tri) VALUES (\'optimize\'); INSERT INTO bi(bi) VALUES (\'optimize\');');
  const pages = db.prepare("SELECT name, sum(pgsize) AS bytes FROM dbstat GROUP BY name").all() as { name: string; bytes: number }[];
  db.close();
  return pages;
}

export type Graph = { offsets: Uint32Array; targets: Uint32Array; weights: Float64Array; nodes: { valence: number; arousal: number; salience: number; age: number; accesses: number; workspace: number }[] };

export function loadGraph(db: DatabaseSync, count: number): Graph {
  const rows = db.prepare('SELECT src,dst,weight FROM edges ORDER BY src').all() as { src: number; dst: number; weight: number }[];
  const offsets = new Uint32Array(count + 1);
  const totals = new Float64Array(count);
  for (const row of rows) { offsets[row.src + 1]!++; totals[row.src]! += row.weight; }
  for (let id = 1; id <= count; id++) offsets[id]! += offsets[id - 1]!;
  const targets = new Uint32Array(rows.length);
  const weights = new Float64Array(rows.length);
  for (let at = 0; at < rows.length; at++) {
    const row = rows[at]!;
    const degree = offsets[row.src + 1]! - offsets[row.src]!;
    targets[at] = row.dst;
    weights[at] = row.weight / totals[row.src]! / Math.sqrt(degree);
  }
  const nodes = db.prepare('SELECT valence,arousal,salience,age,accesses,workspace FROM nodes ORDER BY id').all() as Graph['nodes'];
  return { offsets, targets, weights, nodes };
}

type TrieState = { next: Map<string, number>; fail: number; output: number[] };
export class TriggerAutomaton {
  readonly states: TrieState[] = [{ next: new Map(), fail: 0, output: [] }];
  constructor(rows: readonly { term: string; node: number }[]) {
    for (const { term, node } of rows) {
      let state = 0;
      for (const char of term) {
        let next = this.states[state]!.next.get(char);
        if (next === undefined) { next = this.states.length; this.states.push({ next: new Map(), fail: 0, output: [] }); this.states[state]!.next.set(char, next); }
        state = next;
      }
      this.states[state]!.output.push(node);
    }
    const queue = [...this.states[0]!.next.values()];
    for (let head = 0; head < queue.length; head++) {
      const parent = queue[head]!;
      for (const [char, child] of this.states[parent]!.next) {
        queue.push(child);
        let fallback = this.states[parent]!.fail;
        while (fallback && !this.states[fallback]!.next.has(char)) fallback = this.states[fallback]!.fail;
        const failure = this.states[fallback]!.next.get(char) ?? 0;
        this.states[child]!.fail = failure;
        this.states[child]!.output.push(...this.states[failure]!.output);
      }
    }
  }
  match(text: string): number[] {
    let state = 0;
    const found = new Set<number>();
    for (const char of text) {
      while (state && !this.states[state]!.next.has(char)) state = this.states[state]!.fail;
      state = this.states[state]!.next.get(char) ?? 0;
      for (const id of this.states[state]!.output) found.add(id);
    }
    return [...found];
  }
}

export function lexical(db: DatabaseSync) {
  const tri = db.prepare('SELECT rowid-1 AS id, bm25(tri,2,1) AS rank FROM tri WHERE tri MATCH ? ORDER BY rank LIMIT 64');
  const bi = db.prepare('SELECT rowid-1 AS id, bm25(bi,2,1) AS rank FROM bi WHERE bi MATCH ? ORDER BY rank LIMIT 64');
  const ids = (rows: unknown[]) => (rows as { id: number }[]).map(row => row.id);
  return {
    trigram: (query: string) => ids(tri.all(quoted(query))),
    bigram: (query: string) => { const terms = bigrams(query); return terms.length ? ids(bi.all(terms.map(quoted).join(' AND '))) : []; },
  };
}

export function spread(graph: Graph, seeds: readonly number[], epsilon: number, cap: number) {
  const residual = new Float64Array(graph.nodes.length);
  const mass = new Float64Array(graph.nodes.length);
  const queued = new Uint8Array(graph.nodes.length);
  const queue: number[] = [];
  const touched = new Set<number>();
  for (const id of seeds) { residual[id]! += 1 / seeds.length; if (!queued[id]) { queue.push(id); queued[id] = 1; } }
  let pushes = 0;
  for (let head = 0; head < queue.length && pushes < cap; head++) {
    const id = queue[head]!; queued[id] = 0;
    const amount = residual[id]!;
    if (amount < epsilon) continue;
    residual[id] = 0; mass[id]! += 0.4 * amount; touched.add(id); pushes++;
    for (let at = graph.offsets[id]!; at < graph.offsets[id + 1]!; at++) {
      const target = graph.targets[at]!;
      residual[target]! += 0.6 * amount * graph.weights[at]!;
      if (residual[target]! >= epsilon && !queued[target]) { queue.push(target); queued[target] = 1; }
    }
  }
  return { mass, touched: [...touched], pushes, capped: queue.some(id => residual[id]! >= epsilon) };
}

export function score(graph: Graph, result: ReturnType<typeof spread>, workspace: number) {
  const raw = result.touched.map(id => {
    const node = graph.nodes[id]!;
    const times = Array.from({ length: 8 }, (_, index) => Math.max(1, node.age + index * 3_600));
    const exact = times.reduce((sum, age) => sum + age ** -0.4, 0);
    const older = Math.max(0, node.accesses - 8) / 0.6 / (node.age + 8 * 3_600) ** 0.4;
    return { id, pi: result.mass[id]!, base: Math.log(exact + older) + Math.log1p(node.salience) };
  });
  let maxPi = 0, minBase = Infinity, maxBase = -Infinity;
  for (const item of raw) { maxPi = Math.max(maxPi, item.pi); minBase = Math.min(minBase, item.base); maxBase = Math.max(maxBase, item.base); }
  return raw.map(item => {
    const node = graph.nodes[item.id]!;
    const congruence = 1 - (Math.abs(node.valence) + Math.abs(node.arousal)) / 3;
    return { id: item.id, score: item.pi / (maxPi || 1) + 0.5 * (item.base - minBase) / (maxBase - minBase || 1) + 0.1 * congruence + 0.3 * Number(node.workspace === workspace) };
  }).sort((a, b) => b.score - a.score).slice(0, 12);
}
