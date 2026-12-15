import type { MemoryStore } from './store.js';
import type { EdgeKind, MemoryNode } from './types.js';
import type { ActivationCue } from './activation.js';

const EDGE_TYPES: Record<EdgeKind, number> = {
  evokes: 1,
  caused_by: 0.9,
  refines: 0.8,
  contradicts: 0.7,
  relates_to: 0.5,
  similar_cue: 0.7,
  co_activated: 1,
};

export type EdgeEntry = { dst: string; kind: EdgeKind; weight: number };

export type ActivationParams = {
  readonly alpha: number;
  readonly decay: number;
  readonly mood: number;
  readonly diffusion: number;
  readonly baseline: number;
  readonly context: number;
  readonly residual: number;
  readonly seeds: number;
  readonly pushes: number;
  readonly seedThreshold: number;
  readonly diffusionThreshold: number;
  readonly hebbDays: number;
  readonly hebbRate: number;
  readonly focus: number;
  readonly tips: number;
  readonly rewound: number;
};

/**
 * Dense CSR graph where node indices `0..N-1` are pre-sorted by `String.prototype.localeCompare`,
 * turning every runtime tie-break from an ICU string collation into a single integer compare (`a < b`).
 */
export type CompiledGraph = {
  idToIdx: Map<string, number>;
  nodeList: (MemoryNode | undefined)[];
  nodeIds: string[];
  scopeToId: Map<string, number>;
  nodeScopeId: Int32Array;
  scopeIdxLists: Map<string, Int32Array>;
  activeFlag: Uint8Array;
  rewoundMul: Float64Array;
  invSqrtInbound: Float64Array;
  onePlusSalience: Float64Array;
  valenceArr: Float64Array;
  arousalArr: Float64Array;
  accessCountArr: Int32Array;
  createdAtArr: Float64Array;
  recent0Arr: Float64Array;
  outStart: Int32Array;
  outEnd: Int32Array;
  edgeDst: Int32Array;
  edgeTransfer: Float64Array;
  // Diffusion scratch (flags bit 0 = touched, bit 1 = inQueue)
  residual: Float64Array;
  diffusion: Float64Array;
  flags: Uint8Array;
  touched: Int32Array;
  queue: Int32Array;
  // Seed accumulation scratch (epoch-stamped, O(seeds) reset)
  seedScore: Float64Array;
  seedStamp: Int32Array;
  seedList: Int32Array;
  seedEpoch: number;
  // Concern stamp scratch
  concernStamp: Int32Array;
  concernEpoch: number;
  // Baseline term cache keyed by exact `now`
  baseNow: number;
  baseEpoch: number;
  baseStamp: Int32Array;
  baseTerm: Float64Array;
  // Cached string[] -> Int32Array resolutions for lexicalIds & TriggerIndex outputs
  idArrayCache: WeakMap<readonly string[], Int32Array>;
};

export function compileCsrGraph(
  nodes: Map<string, MemoryNode>,
  adjacency: Map<string, Map<string, EdgeEntry>>,
  inbound: Map<string, number>,
  scopes: Map<string, Set<string>>,
  parameters: ActivationParams,
): CompiledGraph {
  const idSet = new Set<string>();
  for (const id of nodes.keys()) idSet.add(id);
  for (const [src, edges] of adjacency) {
    idSet.add(src);
    for (const edge of edges.values()) idSet.add(edge.dst);
  }
  // Pre-sort IDs by localeCompare ONCE at compile time so `a < b` === `nodeIds[a].localeCompare(nodeIds[b]) < 0`.
  const ids = Array.from(idSet);
  ids.sort((a, b) => a.localeCompare(b));

  const count = ids.length;
  const idToIdx = new Map<string, number>();
  for (let i = 0; i < count; i++) idToIdx.set(ids[i]!, i);

  const nodeList: (MemoryNode | undefined)[] = new Array(count);
  const scopeToId = new Map<string, number>();
  const nodeScopeId = new Int32Array(count);
  const activeFlag = new Uint8Array(count);
  const rewoundMul = new Float64Array(count);
  const invSqrtInbound = new Float64Array(count);
  const onePlusSalience = new Float64Array(count);
  const valenceArr = new Float64Array(count);
  const arousalArr = new Float64Array(count);
  const accessCountArr = new Int32Array(count);
  const createdAtArr = new Float64Array(count);
  const recent0Arr = new Float64Array(count);
  const outStart = new Int32Array(count);
  const outEnd = new Int32Array(count);

  let nextScopeId = 1;
  let totalEdges = 0;
  for (let i = 0; i < count; i++) {
    const id = ids[i]!;
    const node = nodes.get(id);
    nodeList[i] = node;
    if (node) {
      if (node.scope !== null) {
        let sid = scopeToId.get(node.scope);
        if (sid === undefined) {
          sid = nextScopeId++;
          scopeToId.set(node.scope, sid);
        }
        nodeScopeId[i] = sid;
      }
      activeFlag[i] = node.status === 'active' ? 1 : 0;
      rewoundMul[i] = node.rewound ? parameters.rewound : 1;
      onePlusSalience[i] = 1 + node.salience;
      valenceArr[i] = node.valence;
      arousalArr[i] = node.arousal;
      accessCountArr[i] = node.accessCount;
      createdAtArr[i] = node.createdAt;
      recent0Arr[i] = node.recentAccess.length === 1 ? node.recentAccess[0]! : Number.NaN;
    } else {
      recent0Arr[i] = Number.NaN;
    }
    invSqrtInbound[i] = 1 / Math.sqrt(Math.max(1, inbound.get(id) ?? 0));
    const edges = adjacency.get(id);
    if (edges?.size) totalEdges += edges.size;
  }

  const scopeIdxLists = new Map<string, Int32Array>();
  for (const [scopeKey, scIds] of scopes) {
    const cap = Math.min(scIds.size, parameters.seeds);
    const arr = new Int32Array(cap);
    let k = 0;
    for (const id of scIds) {
      arr[k++] = idToIdx.get(id)!;
      if (k >= cap) break;
    }
    scopeIdxLists.set(scopeKey, arr);
  }

  const edgeDst = new Int32Array(totalEdges);
  const edgeTransfer = new Float64Array(totalEdges);
  const oneMinusAlpha = 1 - parameters.alpha;
  let offset = 0;
  for (let i = 0; i < count; i++) {
    outStart[i] = offset;
    const edges = adjacency.get(ids[i]!);
    if (edges?.size) {
      let sum = 0;
      for (const e of edges.values()) sum += EDGE_TYPES[e.kind] * e.weight;
      if (sum > 0) {
        const factor = oneMinusAlpha / sum / Math.sqrt(edges.size);
        for (const e of edges.values()) {
          edgeDst[offset] = idToIdx.get(e.dst)!;
          edgeTransfer[offset] = EDGE_TYPES[e.kind] * e.weight * factor;
          offset++;
        }
      }
    }
    outEnd[i] = offset;
  }

  return {
    idToIdx,
    nodeList,
    nodeIds: ids,
    scopeToId,
    nodeScopeId,
    scopeIdxLists,
    activeFlag,
    rewoundMul,
    invSqrtInbound,
    onePlusSalience,
    valenceArr,
    arousalArr,
    accessCountArr,
    createdAtArr,
    recent0Arr,
    outStart,
    outEnd,
    edgeDst,
    edgeTransfer,
    residual: new Float64Array(count),
    diffusion: new Float64Array(count),
    flags: new Uint8Array(count),
    touched: new Int32Array(count),
    queue: new Int32Array(parameters.pushes + 1),
    seedScore: new Float64Array(count),
    seedStamp: new Int32Array(count),
    seedList: new Int32Array(count),
    seedEpoch: 0,
    concernStamp: new Int32Array(count),
    concernEpoch: 0,
    baseNow: Number.NaN,
    baseEpoch: 0,
    baseStamp: new Int32Array(count),
    baseTerm: new Float64Array(count),
    idArrayCache: new WeakMap(),
  };
}

function resolveIdArray(g: CompiledGraph, ids: readonly string[]): Int32Array {
  let cached = g.idArrayCache.get(ids);
  if (cached !== undefined) return cached;
  const n = ids.length;
  const tmp = new Int32Array(n);
  let k = 0;
  const idToIdx = g.idToIdx;
  const activeFlag = g.activeFlag;
  for (let i = 0; i < n; i++) {
    const idx = idToIdx.get(ids[i]!);
    if (idx !== undefined && activeFlag[idx]) tmp[k++] = idx;
  }
  cached = k === n ? tmp : tmp.subarray(0, k);
  g.idArrayCache.set(ids, cached);
  return cached;
}

/**
 * In-place quickselect + sort of the top `k` indices in `list[0..<len]` ordered by
 * highest `score[idx]` then smallest `idx` (which equals `localeCompare` order).
 * Zero heap allocation.
 */
function selectTopSeedsInPlace(list: Int32Array, score: Float64Array, len: number, k: number): void {
  let lo = 0;
  let hi = len - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const pivotIdx = list[mid]!;
    const pivotScore = score[pivotIdx]!;
    list[mid] = list[hi]!;
    list[hi] = pivotIdx;
    let store = lo;
    for (let i = lo; i < hi; i++) {
      const idx = list[i]!;
      const sc = score[idx]!;
      if (sc > pivotScore || (sc === pivotScore && idx < pivotIdx)) {
        const tmp = list[store]!;
        list[store] = idx;
        list[i] = tmp;
        store++;
      }
    }
    list[hi] = list[store]!;
    list[store] = pivotIdx;
    if (store === k) break;
    if (store < k) lo = store + 1;
    else hi = store - 1;
  }
}

export function runDiffusion(
  g: CompiledGraph,
  store: MemoryStore,
  cue: ActivationCue,
  parameters: ActivationParams,
): { touchedLen: number; peak: number; hasConcerns: boolean; cwdScopeId: number } | null {
  const {
    idToIdx,
    nodeScopeId,
    scopeToId,
    scopeIdxLists,
    activeFlag,
    outStart,
    outEnd,
    edgeDst,
    edgeTransfer,
    residual,
    diffusion,
    flags,
    touched,
    queue,
    seedScore,
    seedStamp,
    seedList,
    concernStamp,
  } = g;

  let epoch = ++g.seedEpoch;
  if (epoch >= 0x7fffffff) {
    seedStamp.fill(0);
    epoch = g.seedEpoch = 1;
  }
  let seedLen = 0;

  const addActiveSeed = (idx: number, weight: number) => {
    if (seedStamp[idx] !== epoch) {
      seedStamp[idx] = epoch;
      seedScore[idx] = weight;
      seedList[seedLen++] = idx;
    } else {
      seedScore[idx]! += weight;
    }
  };

  const lexIdxs = resolveIdArray(g, store.lexicalIds(cue.text, parameters.seeds));
  for (let i = 0; i < lexIdxs.length; i++) addActiveSeed(lexIdxs[i]!, 1);

  const concerns = cue.concerns;
  const hasConcerns = concerns.length > 0;
  if (hasConcerns) {
    const cLexIdxs = resolveIdArray(
      g,
      store.lexicalIds(concerns.length === 1 ? concerns[0]! : concerns.join(' '), parameters.seeds),
    );
    for (let i = 0; i < cLexIdxs.length; i++) addActiveSeed(cLexIdxs[i]!, 1);

    let cEpoch = ++g.concernEpoch;
    if (cEpoch >= 0x7fffffff) {
      concernStamp.fill(0);
      cEpoch = g.concernEpoch = 1;
    }
    for (let i = 0; i < concerns.length; i++) {
      const idx = idToIdx.get(concerns[i]!);
      if (idx !== undefined && activeFlag[idx]) {
        concernStamp[idx] = cEpoch;
        addActiveSeed(idx, 1);
      }
    }
  }

  const cwd = cue.cwd;
  const cwdScopeId = cwd !== null ? (scopeToId.get(cwd) ?? -1) : -1;
  if (cwd !== null) {
    const scoped = scopeIdxLists.get(cwd);
    if (scoped) {
      const ctxW = parameters.context;
      for (let i = 0; i < scoped.length; i++) {
        const idx = scoped[i]!;
        if (activeFlag[idx]) addActiveSeed(idx, ctxW);
      }
    }
  }

  // Use `flags` transiently (all zeros here) to deduplicate trigger hits in O(hits) with zero Set allocation.
  let trigCount = 0;
  store.triggers.matchEach(cue.text, ids => {
    const idxs = resolveIdArray(g, ids);
    for (let i = 0; i < idxs.length; i++) {
      const idx = idxs[i]!;
      if (!flags[idx]) {
        flags[idx] = 1;
        touched[trigCount++] = idx;
        addActiveSeed(idx, 2);
      }
    }
  });
  for (let i = 0; i < trigCount; i++) flags[touched[i]!] = 0;

  if (seedLen === 0) return null;

  if (cwdScopeId > 0) {
    const ctxW = parameters.context;
    for (let i = 0; i < seedLen; i++) {
      const idx = seedList[i]!;
      if (nodeScopeId[idx] === cwdScopeId) seedScore[idx]! += ctxW;
    }
  }

  let maxSeed = 0;
  for (let i = 0; i < seedLen; i++) {
    const sc = seedScore[seedList[i]!]!;
    if (sc > maxSeed) maxSeed = sc;
  }
  if (maxSeed < parameters.seedThreshold) return null;

  const maxSeeds = parameters.seeds;
  let seedCount = seedLen;
  if (seedLen > maxSeeds) {
    selectTopSeedsInPlace(seedList, seedScore, seedLen, maxSeeds);
    seedCount = maxSeeds;
  }

  let total = 0;
  for (let i = 0; i < seedCount; i++) total += seedScore[seedList[i]!]!;
  const invTotal = 1 / total;
  let qLen = 0;
  let touchedLen = 0;
  for (let i = 0; i < seedCount; i++) {
    const idx = seedList[i]!;
    residual[idx] = seedScore[idx]! * invTotal;
    queue[qLen++] = idx;
    flags[idx] = 3; // bit 0 = touched, bit 1 = inQueue
    touched[touchedLen++] = idx;
  }

  const alpha = parameters.alpha;
  const minRes = parameters.residual;
  const maxPushes = parameters.pushes;
  let peak = 0;

  for (let cursor = 0; cursor < qLen && cursor < maxPushes; cursor++) {
    const idx = queue[cursor]!;
    flags[idx] = 1; // still touched, no longer inQueue
    const mass = residual[idx]!;
    residual[idx] = 0;
    const dVal = diffusion[idx]! + alpha * mass;
    diffusion[idx] = dVal;
    if (dVal > peak) peak = dVal;
    const start = outStart[idx]!;
    const end = outEnd[idx]!;
    for (let e = start; e < end; e++) {
      const dst = edgeDst[e]!;
      const value = residual[dst]! + mass * edgeTransfer[e]!;
      residual[dst] = value;
      const fl = flags[dst]!;
      if (fl === 0) {
        touched[touchedLen++] = dst;
        if (value >= minRes && qLen < maxPushes) {
          flags[dst] = 3;
          queue[qLen++] = dst;
        } else {
          flags[dst] = 1;
        }
      } else if (fl === 1 && value >= minRes && qLen < maxPushes) {
        flags[dst] = 3;
        queue[qLen++] = dst;
      }
    }
  }

  if (cue.now !== g.baseNow) {
    g.baseNow = cue.now;
    g.baseEpoch++;
    if (g.baseEpoch >= 0x7fffffff) {
      g.baseStamp.fill(0);
      g.baseEpoch = 1;
    }
  }

  return { touchedLen, peak, hasConcerns, cwdScopeId };
}

export function cleanupDiffusion(g: CompiledGraph, touchedLen: number): void {
  const { touched, residual, diffusion, flags } = g;
  for (let t = 0; t < touchedLen; t++) {
    const idx = touched[t]!;
    residual[idx] = 0;
    diffusion[idx] = 0;
    flags[idx] = 0;
  }
}
