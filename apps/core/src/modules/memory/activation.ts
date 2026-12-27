import { setImmediate } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import type { Op, Pad } from '../../runtime/mind.js';
import { detectSecrets, hasRowSecrets, sanitizeRowSecrets } from './secrets.js';
import { memoryOp, memoryTables, NODE_SELECT_SQL, nodeFromRow, nodeFromTuple, type MemoryStore } from './store.js';
import type { Activation, EdgeKind, MemoryNode, Recalled } from './types.js';
import {
  cleanupDiffusion,
  compileCsrGraph,
  runDiffusion,
  type CompiledGraph,
  type EdgeEntry,
} from './activation-csr.js';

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
  const adjacency = new Map<string, Map<string, EdgeEntry>>();
  const inbound = new Map<string, number>();
  const scopes = new Map<string, Set<string>>();
  let suppressedLegacyNodeIds = new Set<string>();
  let compiled: CompiledGraph | null = null;

  function loadSuppressedLegacyNodeIds(): Set<string> {
    const out = new Set<string>();
    try {
      // Traverse superseded_by transitively (#7) so forgetting a refined or sleep-merged successor
      // also suppresses its legacy procedure node in activation.
      for (const row of store.db
        .prepare(
          `WITH RECURSIVE chain(node_id, fact_id, status, superseded_by, depth) AS (
             SELECT substr(r.legacy_ref, 6), r.fact_id, f.status, f.superseded_by, 0
             FROM memory_legacy_refs r
             LEFT JOIN memory_facts f ON f.id = r.fact_id
             WHERE r.legacy_ref LIKE 'node:%' AND r.fact_id IS NOT NULL
             UNION
             SELECT substr(f.legacy_ref, 6), f.id, f.status, f.superseded_by, 0
             FROM memory_facts f
             WHERE f.legacy_ref LIKE 'node:%'
             UNION ALL
             SELECT c.node_id, f2.id, f2.status, f2.superseded_by, c.depth + 1
             FROM chain c
             JOIN memory_facts f2 ON f2.id = c.superseded_by
             WHERE c.superseded_by IS NOT NULL AND c.depth < 32
           )
           SELECT DISTINCT substr(r.legacy_ref, 6) AS node_id
           FROM memory_legacy_refs r
           WHERE r.legacy_ref LIKE 'node:%' AND r.suppressed = 1
           UNION
           SELECT DISTINCT c.node_id
           FROM chain c
           WHERE c.status IN ('forgotten', 'expired')`,
        )
        .all() as { node_id: string }[]) {
        if (row.node_id) out.add(row.node_id);
      }
    } catch {
      // Ignore if typed memory tables are absent in minimal synthetic DBs.
    }
    return out;
  }
  suppressedLegacyNodeIds = loadSuppressedLegacyNodeIds();

  function addNode(node: MemoryNode) {
    nodes.set(node.id, node);
    if (node.scope) {
      let ids = scopes.get(node.scope);
      if (!ids) {
        ids = new Set<string>();
        scopes.set(node.scope, ids);
      }
      ids.add(node.id);
    }
  }

  function addEdgeDirect(src: string, dst: string, kind: EdgeKind, weight: number) {
    const opId = `["${src}","${dst}","${kind}"]`;
    let edges = adjacency.get(src);
    if (!edges) {
      edges = new Map();
      adjacency.set(src, edges);
    }
    edges.set(opId, { dst, kind, weight });
    inbound.set(dst, (inbound.get(dst) ?? 0) + 1);
  }

  function update(ops: readonly Op[]) {
    let dirty = false;
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      if (op.op === 'nodes') {
        const row = (op.after ?? op.before) as Record<string, unknown>;
        const id = String(row.id);
        const old = nodes.get(id);
        if (old?.scope) scopes.get(old.scope)?.delete(old.id);
        if (op.after === null) nodes.delete(id);
        else addNode(nodeFromRow(row));
        dirty = true;
      } else if (op.op === 'edges') {
        const row = (op.after ?? op.before) as { src: string; dst: string; kind: EdgeKind; weight: number };
        let edges = adjacency.get(row.src);
        if (!edges) {
          edges = new Map();
          adjacency.set(row.src, edges);
        }
        if (edges.has(op.id)) inbound.set(row.dst, (inbound.get(row.dst) ?? 1) - 1);
        if (op.after === null) edges.delete(op.id);
        else {
          edges.set(op.id, row);
          inbound.set(row.dst, (inbound.get(row.dst) ?? 0) + 1);
        }
        dirty = true;
      } else if (op.op === 'memory_facts' || op.op === 'memory_legacy_refs') {
        suppressedLegacyNodeIds = loadSuppressedLegacyNodeIds();
      }
    }
    if (dirty) compiled = null;
  }

  let started = performance.now();
  let tick = 0;
  const loadNodesStmt = store.db.prepare(`SELECT ${NODE_SELECT_SQL} FROM nodes`);
  loadNodesStmt.setReturnArrays(true);
  for (const tuple of loadNodesStmt.iterate() as IterableIterator<unknown[]>) {
    addNode(nodeFromTuple(tuple));
    if ((++tick & 127) === 0 && performance.now() - started >= 4) {
      await setImmediate();
      started = performance.now();
    }
  }
  const loadEdgesStmt = store.db.prepare('SELECT src,dst,kind,weight FROM edges');
  loadEdgesStmt.setReturnArrays(true);
  for (const tuple of loadEdgesStmt.iterate() as IterableIterator<[string, string, EdgeKind, number]>) {
    addEdgeDirect(tuple[0], tuple[1], tuple[2], tuple[3]);
    if ((++tick & 127) === 0 && performance.now() - started >= 4) {
      await setImmediate();
      started = performance.now();
    }
  }
  store.onChange(update);

  const selectNodeById = store.db.prepare('SELECT * FROM nodes WHERE id=?');
  const selectCoActivated = store.db.prepare("SELECT * FROM edges WHERE src=? AND dst=? AND kind='co_activated'");

  const negDecay = -parameters.decay;
  const invOneMinusDecay = 1 / (1 - parameters.decay);

  function computeBaseTerm(g: CompiledGraph, idx: number, now: number, pBaseline: number): number {
    if (g.baseStamp[idx] === g.baseEpoch) return g.baseTerm[idx]!;
    let base = 0;
    const r0 = g.recent0Arr[idx]!;
    if (!Number.isNaN(r0)) {
      const age = (now - r0) * 0.001;
      base = (age > 1 ? age : 1) ** negDecay;
    } else {
      const recent = g.nodeList[idx]!.recentAccess;
      if (recent.length) {
        for (let r = 0; r < recent.length; r++) {
          const age = (now - recent[r]!) * 0.001;
          base += (age > 1 ? age : 1) ** negDecay;
        }
      } else {
        const age = (now - g.createdAtArr[idx]!) * 0.001;
        base = (age > 1 ? age : 1) ** negDecay;
      }
    }
    const ac = g.accessCountArr[idx]!;
    if (ac > 8) {
      const age = (now - g.createdAtArr[idx]!) * 0.001;
      base += (ac - 8) * invOneMinusDecay * (age > 1 ? age : 1) ** negDecay;
    }
    // Algebraic identity: 1 / (1 + exp(-(ln(base) + ln(1 + salience)))) === (base*(1+sal)) / (1 + base*(1+sal)).
    const x = (base > Number.MIN_VALUE ? base : Number.MIN_VALUE) * g.onePlusSalience[idx]!;
    const term = (pBaseline * x) / (1 + x);
    g.baseStamp[idx] = g.baseEpoch;
    g.baseTerm[idx] = term;
    return term;
  }

  function ensureCompiled(): CompiledGraph {
    if (!compiled) compiled = compileCsrGraph(nodes, adjacency, inbound, scopes, parameters);
    return compiled;
  }

  function rank(cue: ActivationCue): Recalled[] {
    const g = ensureCompiled();
    const state = runDiffusion(g, store, cue, parameters);
    if (!state) return [];
    const { touchedLen, peak, hasConcerns, cwdScopeId } = state;
    const scored: { idx: number; score: number }[] = [];
    if (peak >= parameters.diffusionThreshold) {
      const {
        nodeIds,
        nodeScopeId,
        activeFlag,
        rewoundMul,
        invSqrtInbound,
        valenceArr,
        arousalArr,
        diffusion,
        touched,
        concernStamp,
        concernEpoch,
        baseStamp,
        baseTerm: baseTermArr,
        baseEpoch,
      } = g;
      const diffOverPeak = parameters.diffusion / peak;
      const minRes = parameters.residual;
      const moodVal = cue.mood.valence;
      const moodAro = cue.mood.arousal;
      const pBaseline = parameters.baseline;
      const pMood = parameters.mood;
      const pContext = parameters.context;
      const now = cue.now;
      const exclude = cue.exclude;
      const hasExclude = exclude.size > 0;

      for (let t = 0; t < touchedLen; t++) {
        const idx = touched[t]!;
        const value = diffusion[idx]!;
        if (value < minRes || !activeFlag[idx]) continue;
        if (hasExclude && exclude.has(nodeIds[idx]!)) continue;

        const baseTerm = baseStamp[idx] === baseEpoch ? baseTermArr[idx]! : computeBaseTerm(g, idx, now, pBaseline);
        const congruence = 1 - (Math.abs(valenceArr[idx]! - moodVal) + Math.abs(arousalArr[idx]! - moodAro)) / 3;
        const context =
          (cwdScopeId > 0 && nodeScopeId[idx] === cwdScopeId ? 1 : 0) +
          (hasConcerns && concernStamp[idx] === concernEpoch ? 1 : 0);
        const score =
          (diffOverPeak * value * invSqrtInbound[idx]! + baseTerm + pMood * congruence + pContext * context) *
          rewoundMul[idx]!;
        scored.push({ idx, score });
      }
      scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
    }
    cleanupDiffusion(g, touchedLen);
    const out: Recalled[] = new Array(scored.length);
    for (let i = 0; i < scored.length; i++) {
      const s = scored[i]!;
      out[i] = { node: g.nodeList[s.idx]!, score: s.score };
    }
    return out;
  }

  // Reusable small top-K & exploratory buffers for activate() (zero per-call TypedArray allocation).
  const topKCap = parameters.focus + parameters.tips;
  const topIdx = new Int32Array(Math.max(1, topKCap));
  const topScore = new Float64Array(Math.max(1, topKCap));
  const expCap = parameters.focus + 1;
  const expIdx = new Int32Array(Math.max(1, expCap));
  const expAc = new Int32Array(Math.max(1, expCap));
  const expScore = new Float64Array(Math.max(1, expCap));

  function activate(cue: ActivationCue): Activation {
    const g = ensureCompiled();
    const state = runDiffusion(g, store, cue, parameters);
    if (!state) return { focus: [], tips: [], markers: [] };
    const { touchedLen, peak, hasConcerns, cwdScopeId } = state;
    if (peak < parameters.diffusionThreshold) {
      cleanupDiffusion(g, touchedLen);
      return { focus: [], tips: [], markers: [] };
    }

    const {
      nodeList,
      nodeIds,
      nodeScopeId,
      activeFlag,
      rewoundMul,
      invSqrtInbound,
      valenceArr,
      arousalArr,
      accessCountArr,
      diffusion,
      touched,
      concernStamp,
      concernEpoch,
      baseStamp,
      baseTerm: baseTermArr,
      baseEpoch,
    } = g;

    const diffOverPeak = parameters.diffusion / peak;
    const minRes = parameters.residual;
    const moodVal = cue.mood.valence;
    const moodAro = cue.mood.arousal;
    const pBaseline = parameters.baseline;
    const pMood = parameters.mood;
    const pContext = parameters.context;
    const now = cue.now;
    const exclude = cue.exclude;
    const hasExclude = exclude.size > 0;
    const maxStaticExtra = pBaseline + pMood + (cwdScopeId > 0 ? pContext : 0) + (hasConcerns ? pContext : 0);

    let topLen = 0;
    let minTopScore = -Infinity;
    let expLen = 0;
    let maxExpAc = 0x7fffffff;

    for (let t = 0; t < touchedLen; t++) {
      const idx = touched[t]!;
      const value = diffusion[idx]!;
      if (value < minRes || !activeFlag[idx]) continue;
      const candidateId = nodeIds[idx]!;
      if ((hasExclude && exclude.has(candidateId)) || suppressedLegacyNodeIds.has(candidateId)) continue;
      const candidateNode = nodes.get(candidateId);
      if (
        candidateNode &&
        (detectSecrets(candidateNode.content).some(s => s.tier === 'tier_a') ||
          detectSecrets(candidateNode.title).some(s => s.tier === 'tier_a') ||
          detectSecrets(candidateNode.whenToRecall).some(s => s.tier === 'tier_a'))
      ) {
        continue;
      }

      const ac = accessCountArr[idx]!;
      const needExp = expLen < expCap || ac <= maxExpAc;
      const diffPart = diffOverPeak * value * invSqrtInbound[idx]!;
      const rw = rewoundMul[idx]!;

      // Exact mathematical upper-bound pruning: skip baseTerm + mood + context when node can enter neither topK nor exp.
      if (!needExp && topLen === topKCap && (diffPart + maxStaticExtra) * rw < minTopScore) {
        continue;
      }

      const baseTerm = baseStamp[idx] === baseEpoch ? baseTermArr[idx]! : computeBaseTerm(g, idx, now, pBaseline);
      const congruence = 1 - (Math.abs(valenceArr[idx]! - moodVal) + Math.abs(arousalArr[idx]! - moodAro)) / 3;
      const context =
        (cwdScopeId > 0 && nodeScopeId[idx] === cwdScopeId ? 1 : 0) +
        (hasConcerns && concernStamp[idx] === concernEpoch ? 1 : 0);
      const score = (diffPart + baseTerm + pMood * congruence + pContext * context) * rw;

      if (topKCap > 0 && (topLen < topKCap || score >= minTopScore)) {
        const wasFull = topLen === topKCap;
        let pos = wasFull ? topKCap - 1 : topLen++;
        if (wasFull && score === topScore[pos]! && idx > topIdx[pos]!) {
          // Tie broken by smaller pre-sorted index; does not enter topK.
        } else {
          while (pos > 0) {
            const prevSc = topScore[pos - 1]!;
            if (score > prevSc || (score === prevSc && idx < topIdx[pos - 1]!)) {
              topScore[pos] = prevSc;
              topIdx[pos] = topIdx[pos - 1]!;
              pos--;
            } else {
              break;
            }
          }
          topScore[pos] = score;
          topIdx[pos] = idx;
          if (topLen === topKCap) minTopScore = topScore[topKCap - 1]!;
        }
      }

      if (needExp) {
        const expWasFull = expLen === expCap;
        let pos = expWasFull ? expCap - 1 : expLen++;
        let beatsLast = true;
        if (expWasFull) {
          const lastAc = expAc[pos]!;
          if (
            ac > lastAc ||
            (ac === lastAc && (score < expScore[pos]! || (score === expScore[pos]! && idx > expIdx[pos]!)))
          ) {
            beatsLast = false;
          }
        }
        if (beatsLast) {
          while (pos > 0) {
            const prevAc = expAc[pos - 1]!;
            const better =
              ac < prevAc ||
              (ac === prevAc &&
                (score > expScore[pos - 1]! || (score === expScore[pos - 1]! && idx < expIdx[pos - 1]!)));
            if (better) {
              expAc[pos] = prevAc;
              expScore[pos] = expScore[pos - 1]!;
              expIdx[pos] = expIdx[pos - 1]!;
              pos--;
            } else {
              break;
            }
          }
          expAc[pos] = ac;
          expScore[pos] = score;
          expIdx[pos] = idx;
          if (expLen === expCap) maxExpAc = expAc[expCap - 1]!;
        }
      }
    }

    cleanupDiffusion(g, touchedLen);

    const focusCount = Math.min(topLen, parameters.focus);
    const tipsCount = Math.min(Math.max(0, topLen - focusCount), parameters.tips);
    const focus: Recalled[] = new Array(focusCount);
    let weights = 0;
    for (let i = 0; i < focusCount; i++) {
      const node = nodeList[topIdx[i]!]!;
      const score = topScore[i]!;
      focus[i] = { node, score };
      weights += score;
    }

    let expNodeIdx = -1;
    for (let i = 0; i < expLen; i++) {
      const cand = expIdx[i]!;
      let inFocus = false;
      for (let f = 0; f < focusCount; f++) {
        if (topIdx[f] === cand) {
          inFocus = true;
          break;
        }
      }
      if (!inFocus) {
        expNodeIdx = cand;
        break;
      }
    }

    const tips: { id: string; title: string; whenToRecall: string }[] = new Array(tipsCount);
    let expAlreadyInTips = false;
    for (let i = 0; i < tipsCount; i++) {
      const idx = topIdx[focusCount + i]!;
      if (idx === expNodeIdx) expAlreadyInTips = true;
      const node = nodeList[idx]!;
      tips[i] = { id: node.id, title: node.title, whenToRecall: node.whenToRecall };
    }
    if (expNodeIdx !== -1 && tipsCount > 0 && !expAlreadyInTips) {
      const node = nodeList[expNodeIdx]!;
      tips[tipsCount - 1] = { id: node.id, title: node.title, whenToRecall: node.whenToRecall };
    }

    const markers = new Array(focusCount);
    for (let i = 0; i < focusCount; i++) {
      const f = focus[i]!;
      markers[i] = {
        valence: f.node.valence,
        arousal: f.node.arousal,
        dominance: 0,
        weight: f.score / weights,
      };
    }

    return { focus, tips, markers };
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
    const ops: Op[] = confirmed.flatMap(id => {
      const before = selectNodeById.get(id)!;
      const node = nodes.get(id)!;
      if (before.kind === 'episode' && hasRowSecrets(before, memoryTables.nodes.keys)) {
        return [];
      }
      return [
        memoryOp(
          'nodes',
          sanitizeRowSecrets(
            {
              ...before,
              access_count: node.accessCount + 1,
              recent_access: JSON.stringify([...node.recentAccess, input.now].slice(-8)),
            },
            memoryTables.nodes.keys,
          ) as never,
          sanitizeRowSecrets(before, memoryTables.nodes.keys) as never,
        ),
      ];
    });
    for (const src of confirmed)
      for (const dst of confirmed)
        if (src !== dst) {
          const before = selectCoActivated.get(src, dst) ?? null;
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
