import { setImmediate } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import type { Op, Pad } from '../../runtime/mind.js';
import { memoryOp, nodeFromRow, type MemoryStore } from './store.js';
import type { Activation, EdgeKind, MemoryNode, Recalled } from './types.js';

export const activationParameters = Object.freeze({
  alpha: 0.4, // Blueprint range 0.25–0.5.
  decay: 0.4, // 0.3–0.5.
  mood: 0.1, // Hard ceiling 0.15.
  diffusion: 1,
  baseline: 0.5,
  context: 0.3,
  residual: 1e-4,
  seeds: 64,
  pushes: 2048,
  seedThreshold: 1,
  diffusionThreshold: 0.001,
  hebbDays: 60, // 30–90 days.
  hebbRate: 0.1, // 0.05–0.15.
  focus: 4,
  tips: 8,
  rewound: 0.5,
});
const edgeTypes: Record<EdgeKind, number> = {
  evokes: 1,
  caused_by: 0.9,
  refines: 0.8,
  contradicts: 0.7,
  relates_to: 0.5,
  similar_cue: 0.7,
  co_activated: 1,
};
export type ActivationCue = {
  text: string;
  cwd: string | null;
  mood: Pad;
  concerns: readonly string[];
  exclude: ReadonlySet<string>;
  now: number;
};
export async function activationEngine(
  store: MemoryStore,
  parameters: { [K in keyof typeof activationParameters]: number } = activationParameters,
  clock: () => number = () => 0,
) {
  if (!Number.isFinite(parameters.mood) || parameters.mood < 0 || parameters.mood > 0.15)
    throw new Error('mood_coefficient_limit');
  const nodes = new Map<string, MemoryNode>();
  const adjacency = new Map<string, Map<string, { dst: string; kind: EdgeKind; weight: number }>>();
  const inbound = new Map<string, number>();
  const scopes = new Map<string, Set<string>>();
  function update(ops: readonly Op[]) {
    for (const op of ops) {
      if (op.op === 'nodes') {
        const row = (op.after ?? op.before) as Record<string, unknown>;
        const old = nodes.get(String(row.id));
        if (old?.scope) scopes.get(old.scope)?.delete(old.id);
        if (op.after === null) nodes.delete(String(row.id));
        else {
          const node = nodeFromRow(row);
          nodes.set(node.id, node);
          if (node.scope) {
            const ids = scopes.get(node.scope) ?? new Set<string>();
            ids.add(node.id);
            scopes.set(node.scope, ids);
          }
        }
      }
      if (op.op === 'edges') {
        const row = (op.after ?? op.before) as { src: string; dst: string; kind: EdgeKind; weight: number };
        const edges = adjacency.get(row.src) ?? new Map();
        if (edges.has(op.id)) inbound.set(row.dst, (inbound.get(row.dst) ?? 1) - 1);
        if (op.after === null) edges.delete(op.id);
        else {
          edges.set(op.id, row);
          inbound.set(row.dst, (inbound.get(row.dst) ?? 0) + 1);
        }
        adjacency.set(row.src, edges);
      }
    }
  }
  let started = performance.now();
  for (const table of ['nodes', 'edges'] as const)
    for (const row of store.db.prepare(`SELECT * FROM ${table}`).iterate()) {
      update([memoryOp(table, row as never)]);
      if (performance.now() - started >= 4) {
        await setImmediate();
        started = performance.now();
      }
    }
  store.onChange(update);
  function rank(cue: ActivationCue): Recalled[] {
    const seeds = store.lexical(cue.text, parameters.seeds);
    if (cue.concerns.length)
      for (const [id, weight] of store.lexical(cue.concerns.join(' '), parameters.seeds))
        seeds.set(id, (seeds.get(id) ?? 0) + weight);
    if (cue.cwd)
      for (const id of [...(scopes.get(cue.cwd) ?? [])].slice(0, parameters.seeds))
        seeds.set(id, (seeds.get(id) ?? 0) + parameters.context);
    for (const id of store.triggers.match(cue.text)) seeds.set(id, (seeds.get(id) ?? 0) + 2);
    for (const id of cue.concerns) if (nodes.has(id)) seeds.set(id, (seeds.get(id) ?? 0) + 1);
    // Scope is only a contextual bias; a matching directory alone must not manufacture relevant memories.
    for (const [id, score] of seeds)
      if (nodes.get(id)?.scope === cue.cwd && cue.cwd !== null) seeds.set(id, score + parameters.context);
    const selected = [...seeds]
      .filter(([id]) => nodes.get(id)?.status === 'active')
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, parameters.seeds);
    if (!selected.length || selected[0]![1] < parameters.seedThreshold) return [];
    const total = selected.reduce((sum, [, w]) => sum + w, 0);
    const residual = new Map(selected.map(([id, w]) => [id, w / total]));
    const queue = selected.map(([id]) => id);
    const queued = new Set(queue);
    const diffusion = new Map<string, number>();
    for (let cursor = 0; cursor < queue.length && cursor < parameters.pushes; cursor++) {
      const id = queue[cursor]!;
      queued.delete(id);
      const mass = residual.get(id) ?? 0;
      residual.set(id, 0);
      diffusion.set(id, (diffusion.get(id) ?? 0) + parameters.alpha * mass);
      const edges = adjacency.get(id);
      if (!edges?.size) continue;
      const sum = [...edges.values()].reduce((sum, e) => sum + edgeTypes[e.kind] * e.weight, 0);
      if (sum === 0) continue;
      for (const edge of edges.values()) {
        const value =
          (residual.get(edge.dst) ?? 0) +
          ((1 - parameters.alpha) * mass * edgeTypes[edge.kind] * edge.weight) / sum / Math.sqrt(edges.size);
        residual.set(edge.dst, value);
        if (value >= parameters.residual && !queued.has(edge.dst) && queue.length < parameters.pushes) {
          queue.push(edge.dst);
          queued.add(edge.dst);
        }
      }
    }
    const peak = Math.max(0, ...diffusion.values());
    if (peak < parameters.diffusionThreshold) return [];
    const scored: Recalled[] = [];
    for (const [id, value] of diffusion) {
      const node = nodes.get(id);
      if (!node || node.status !== 'active' || cue.exclude.has(id) || value < parameters.residual) continue;
      const ages = (node.recentAccess.length ? node.recentAccess : [node.createdAt]).map(at =>
        Math.max(1, (cue.now - at) / 1000),
      );
      let base = ages.reduce((sum, age) => sum + age ** -parameters.decay, 0);
      if (node.accessCount > 8)
        base +=
          ((node.accessCount - 8) / (1 - parameters.decay)) *
          Math.max(1, (cue.now - node.createdAt) / 1000) ** -parameters.decay;
      const baseline = Math.log(Math.max(Number.MIN_VALUE, base)) + Math.log1p(node.salience);
      const congruence =
        1 - (Math.abs(node.valence - cue.mood.valence) + Math.abs(node.arousal - cue.mood.arousal)) / 3;
      const context = Number(cue.cwd !== null && node.scope === cue.cwd) + Number(cue.concerns.includes(id));
      const score =
        ((parameters.diffusion * value) / peak / Math.sqrt(Math.max(1, inbound.get(id) ?? 0)) +
          parameters.baseline / (1 + Math.exp(-baseline)) +
          parameters.mood * congruence +
          parameters.context * context) *
        (node.rewound ? parameters.rewound : 1);
      scored.push({ node, score });
    }
    scored.sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id));
    return scored;
  }
  function activate(cue: ActivationCue): Activation {
    const scored = rank(cue);
    const focus = scored.slice(0, parameters.focus);
    const rest = scored.slice(focus.length);
    const tips = rest.slice(0, parameters.tips);
    const exploratory = [...rest].sort(
      (a, b) =>
        a.node.accessCount - b.node.accessCount || b.score - a.score || a.node.id.localeCompare(b.node.id),
    )[0];
    if (exploratory && !tips.includes(exploratory)) tips[tips.length - 1] = exploratory;
    const weights = focus.reduce((sum, item) => sum + item.score, 0);
    return {
      focus,
      tips: tips.map(({ node }) => ({ id: node.id, title: node.title, whenToRecall: node.whenToRecall })),
      markers: focus.map(({ node, score }) => ({
        valence: node.valence,
        arousal: node.arousal,
        dominance: 0,
        weight: score / weights,
      })),
    };
  }
  async function recall(
    query: {
      text: string;
      kinds?: readonly MemoryNode['kind'][];
      scope?: string;
      after?: number;
      before?: number;
      limit?: number;
    },
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const cue = {
      text: query.text,
      cwd: query.scope ?? null,
      mood: { valence: 0, arousal: 0, dominance: 0 },
      concerns: [],
      exclude: new Set<string>(),
      now: clock(),
    };
    return rank(cue)
      .filter(
        ({ node }) =>
          (!query.kinds || query.kinds.includes(node.kind)) &&
          (!query.scope || node.scope === query.scope) &&
          (query.after === undefined || node.createdAt >= query.after) &&
          (query.before === undefined || node.createdAt <= query.before),
      )
      .slice(0, query.limit ?? 20);
  }
  function used(input: {
    used: readonly string[];
    injected: ReadonlySet<string>;
    now: number;
  }): readonly Op[] {
    const confirmed = [...new Set(input.used)].filter(id => input.injected.has(id) && nodes.has(id));
    const ops: Op[] = confirmed.map(id => {
      const before = store.db.prepare('SELECT * FROM nodes WHERE id=?').get(id)!;
      const node = nodes.get(id)!;
      return memoryOp(
        'nodes',
        {
          ...before,
          access_count: node.accessCount + 1,
          recent_access: JSON.stringify([...node.recentAccess, input.now].slice(-8)),
        } as never,
        before as never,
      );
    });
    for (const src of confirmed)
      for (const dst of confirmed)
        if (src !== dst) {
          const before =
            store.db
              .prepare("SELECT * FROM edges WHERE src=? AND dst=? AND kind='co_activated'")
              .get(src, dst) ?? null;
          const h =
            Number(before?.weight ?? 0) *
            Math.exp(
              -Math.max(0, input.now - Number(before?.updated_at ?? input.now)) /
                (parameters.hebbDays * 86400000),
            );
          ops.push(
            memoryOp(
              'edges',
              {
                src,
                dst,
                kind: 'co_activated',
                weight: h + parameters.hebbRate * (1 - h),
                updated_at: input.now,
              },
              before as never,
            ),
          );
        }
    return ops;
  }
  return { activate, recall, used };
}
