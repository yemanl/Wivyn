function isCjkCodePoint(cp: number): boolean {
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK Unified Ideographs
    (cp >= 0x3400 && cp <= 0x4dbf) || // CJK Ext A
    (cp >= 0x3040 && cp <= 0x30ff) || // Hiragana & Katakana
    (cp >= 0xac00 && cp <= 0xd7af) || // Hangul Syllables
    (cp >= 0x1100 && cp <= 0x11ff) || // Hangul Jamo
    (cp >= 0x3130 && cp <= 0x318f) || // Hangul Compatibility Jamo
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK Compatibility Ideographs
    (cp >= 0x20000 && cp <= 0x2ebef) // CJK Ext B-F
  );
}

export function bigrams(text: string): string {
  const len = text.length;
  if (len < 2) return '';
  let terms: Set<string> | undefined;
  let out = '';
  let prevChar = '';
  for (let i = 0; i < len; ) {
    const cp = text.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    if (isCjkCodePoint(cp)) {
      const ch = step === 1 ? text[i]! : text.slice(i, i + 2);
      if (prevChar) {
        const pair = prevChar + ch;
        if (!terms) {
          terms = new Set<string>();
          terms.add(pair);
          out = pair;
        } else if (!terms.has(pair)) {
          terms.add(pair);
          out += ' ' + pair;
        }
      }
      prevChar = ch;
    } else {
      prevChar = '';
    }
    i += step;
  }
  return out;
}

type TermEntry = { id: string; createdAt: number };

function growInt32(arr: Int32Array<ArrayBuffer>, needed: number, fill = 0): Int32Array<ArrayBuffer> {
  let cap = arr.length;
  while (cap < needed) cap <<= 1;
  const next = new Int32Array(cap);
  if (fill !== 0) next.fill(fill, arr.length);
  next.set(arr);
  return next;
}

export class TriggerIndex {
  private terms = new Map<string, TermEntry[]>();
  private unsorted = new Set<string>();
  private dirty = true;

  // Compiled flat Aho-Corasick automaton:
  // Tier 1 (instant build): flat CSR trie + failure links (minimal startup memory/time).
  // Tier 2 (hot match >= 4): power-of-2 dense ASCII DFA (`asciiDfa[(at << strideShift) | sym]`, 1-cycle step).
  private stateCount = 0;
  private asciiSym = new Uint16Array(128);
  private asciiAlpha = 0;
  private strideShift = 0;
  private asciiDfa: Int32Array | null = null;
  private unicodeSym: Map<number, number> | null = null;
  private unicodeNext: (Map<number, number> | undefined)[] = [];
  private fail: Int32Array = new Int32Array(0);
  private outIds: (readonly string[] | undefined)[] = [];
  private matchCalls = 0;
  // Saved trie edges for lazy Tier-2 DFA promotion.
  private trieHead: Int32Array = new Int32Array(0);
  private trieEdgeSym: Int32Array = new Int32Array(0);
  private trieEdgeDst: Int32Array = new Int32Array(0);
  private trieEdgeNext: Int32Array = new Int32Array(0);
  private bfsOrder: Int32Array = new Int32Array(0);
  private bfsLen = 0;

  bulkAdd(term: string, id: string, createdAt: number) {
    const key = term.toLowerCase();
    let ranked = this.terms.get(key);
    if (!ranked) {
      ranked = [];
      this.terms.set(key, ranked);
    }
    ranked.push({ id, createdAt });
    this.unsorted.add(key);
    this.dirty = true;
  }

  update(term: string, id: string, present: boolean, createdAt: number) {
    const key = term.toLowerCase();
    let ranked = this.terms.get(key);
    if (ranked && this.unsorted.has(key)) {
      this.sortRanked(ranked);
      this.unsorted.delete(key);
    }
    if (!ranked) {
      if (!present) return;
      ranked = [{ id, createdAt }];
      this.terms.set(key, ranked);
      this.dirty = true;
      return;
    }
    const old = ranked.findIndex(row => row.id === id);
    if (old >= 0) ranked.splice(old, 1);
    if (present) {
      let lo = 0,
        hi = ranked.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1,
          row = ranked[mid]!;
        if (row.createdAt > createdAt || (row.createdAt === createdAt && row.id.localeCompare(id) < 0))
          lo = mid + 1;
        else hi = mid;
      }
      ranked.splice(lo, 0, { id, createdAt });
    }
    if (ranked.length) this.terms.set(key, ranked);
    else this.terms.delete(key);
    this.dirty = true;
  }

  private sortRanked(ranked: TermEntry[]) {
    ranked.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
  }

  build() {
    if (this.unsorted.size) {
      for (const key of this.unsorted) {
        const ranked = this.terms.get(key);
        if (ranked && ranked.length > 1) this.sortRanked(ranked);
      }
      this.unsorted.clear();
    }

    if (this.terms.size === 0) {
      this.stateCount = 1;
      this.asciiSym.fill(0);
      this.asciiAlpha = 0;
      this.strideShift = 0;
      this.asciiDfa = null;
      this.unicodeSym = null;
      this.unicodeNext = [];
      this.fail = new Int32Array(1);
      this.outIds = [undefined];
      this.matchCalls = 0;
      this.dirty = false;
      return;
    }

    // Step 1: Compress alphabet (dense ASCII symbols 1..asciiAlpha, optional Unicode symbols).
    const asciiSym = this.asciiSym;
    asciiSym.fill(0);
    let asciiAlpha = 0;
    let unicodeSym: Map<number, number> | null = null;
    let unicodeAlpha = 0;

    for (const term of this.terms.keys()) {
      for (let i = 0; i < term.length; i++) {
        const c = term.charCodeAt(i);
        if (c < 128) {
          if (asciiSym[c] === 0) asciiSym[c] = ++asciiAlpha;
        } else {
          if (!unicodeSym) unicodeSym = new Map();
          if (!unicodeSym.has(c)) unicodeSym.set(c, ++unicodeAlpha);
        }
      }
    }
    // Fold ASCII uppercase A-Z to the same symbol as a-z so match() never allocates text.toLowerCase().
    for (let c = 65; c <= 90; c++) {
      asciiSym[c] = asciiSym[c + 32]!;
    }

    // Step 2: Build trie using flat adjacency linked-list arrays (zero per-state JS Map objects).
    let stateCap = Math.max(256, this.terms.size * 4);
    let edgeCap = stateCap;
    let headEdge = new Int32Array(stateCap).fill(-1);
    let edgeSym = new Int32Array(edgeCap);
    let edgeDst = new Int32Array(edgeCap);
    let edgeNext = new Int32Array(edgeCap);
    let stateCount = 1;
    let edgeCount = 0;
    const rawOut: (string[] | undefined)[] = [undefined];

    for (const term of this.terms.keys()) {
      let at = 0;
      for (let i = 0; i < term.length; i++) {
        const c = term.charCodeAt(i);
        const sym = c < 128 ? asciiSym[c]! : asciiAlpha + unicodeSym!.get(c)!;
        let e = headEdge[at]!;
        let next = -1;
        while (e !== -1) {
          if (edgeSym[e] === sym) {
            next = edgeDst[e]!;
            break;
          }
          e = edgeNext[e]!;
        }
        if (next === -1) {
          next = stateCount++;
          if (stateCount > stateCap) {
            headEdge = growInt32(headEdge, stateCount, -1);
            stateCap = headEdge.length;
          }
          if (edgeCount >= edgeCap) {
            const newCap = edgeCap << 1;
            edgeSym = growInt32(edgeSym, newCap);
            edgeDst = growInt32(edgeDst, newCap);
            edgeNext = growInt32(edgeNext, newCap);
            edgeCap = newCap;
          }
          edgeSym[edgeCount] = sym;
          edgeDst[edgeCount] = next;
          edgeNext[edgeCount] = headEdge[at]!;
          headEdge[at] = edgeCount++;
          rawOut.push(undefined);
        }
        at = next;
      }
      let out = rawOut[at];
      if (!out) {
        out = [term];
        rawOut[at] = out;
      } else {
        out.push(term);
      }
    }

    // Step 3: Build Aho-Corasick failure links in flat arrays (deferred dense ASCII DFA compilation until hot).
    const fail = new Int32Array(stateCount);
    const unicodeNext: (Map<number, number> | undefined)[] = new Array(stateCount);
    const findTrieChild = (st: number, sym: number): number => {
      for (let e = headEdge[st]!; e !== -1; e = edgeNext[e]!) {
        if (edgeSym[e] === sym) return edgeDst[e]!;
      }
      return -1;
    };

    const queue = new Int32Array(stateCount);
    let qHead = 0;
    let qTail = 0;

    for (let e = headEdge[0]!; e !== -1; e = edgeNext[e]!) {
      const sym = edgeSym[e]!;
      const dst = edgeDst[e]!;
      if (sym > asciiAlpha) {
        let m = unicodeNext[0];
        if (!m) {
          m = new Map();
          unicodeNext[0] = m;
        }
        m.set(sym, dst);
      }
      fail[dst] = 0;
      queue[qTail++] = dst;
    }

    while (qHead < qTail) {
      const at = queue[qHead++]!;
      const f = fail[at]!;
      for (let e = headEdge[at]!; e !== -1; e = edgeNext[e]!) {
        const sym = edgeSym[e]!;
        const dst = edgeDst[e]!;
        if (sym > asciiAlpha) {
          let m = unicodeNext[at];
          if (!m) {
            m = new Map();
            unicodeNext[at] = m;
          }
          m.set(sym, dst);
        }
        let cur = f;
        let target = -1;
        while (cur !== 0) {
          target = findTrieChild(cur, sym);
          if (target !== -1) break;
          cur = fail[cur]!;
        }
        if (target === -1) {
          target = findTrieChild(0, sym);
          if (target === -1) target = 0;
        }
        fail[dst] = target;
        const failOut = rawOut[target];
        if (failOut) {
          let dstOut = rawOut[dst];
          if (!dstOut) {
            dstOut = failOut.slice();
            rawOut[dst] = dstOut;
          } else {
            for (let k = 0; k < failOut.length; k++) dstOut.push(failOut[k]!);
          }
        }
        queue[qTail++] = dst;
      }
    }

    // Step 4: Pre-materialize deduplicated top-64 node IDs per accepting state.
    const outIds: (readonly string[] | undefined)[] = new Array(stateCount);
    for (let s = 0; s < stateCount; s++) {
      const out = rawOut[s];
      if (!out) continue;
      if (out.length === 1) {
        const ranked = this.terms.get(out[0]!)!;
        const limit = Math.min(64, ranked.length);
        const ids: string[] = new Array(limit);
        for (let k = 0; k < limit; k++) ids[k] = ranked[k]!.id;
        outIds[s] = ids;
      } else {
        const dedup = new Set<string>();
        for (let j = 0; j < out.length; j++) {
          const ranked = this.terms.get(out[j]!)!;
          const limit = Math.min(64, ranked.length);
          for (let k = 0; k < limit; k++) dedup.add(ranked[k]!.id);
        }
        outIds[s] = [...dedup];
      }
    }

    this.stateCount = stateCount;
    this.asciiAlpha = asciiAlpha;
    this.strideShift = 0;
    this.asciiDfa = null;
    this.unicodeSym = unicodeSym;
    this.unicodeNext = unicodeNext;
    this.fail = fail;
    this.outIds = outIds;
    this.trieHead = headEdge;
    this.trieEdgeSym = edgeSym;
    this.trieEdgeDst = edgeDst;
    this.trieEdgeNext = edgeNext;
    this.bfsOrder = queue;
    this.bfsLen = qTail;
    this.matchCalls = 0;
    this.dirty = false;
  }

  /** Lazily promote ASCII transitions to a power-of-2 dense DFA once the index is actively queried. */
  private promoteAsciiDfa(): void {
    const asciiAlpha = this.asciiAlpha;
    if (asciiAlpha === 0) return;
    let shift = 1;
    while ((1 << shift) <= asciiAlpha) shift++;
    const stride = 1 << shift;
    const stateCount = this.stateCount;
    if (stateCount * stride > 4_000_000) return;

    const dfa = new Int32Array(stateCount * stride);
    const { trieHead: headEdge, trieEdgeSym: edgeSym, trieEdgeDst: edgeDst, trieEdgeNext: edgeNext, fail, bfsOrder: bfs, bfsLen } = this;

    for (let e = headEdge[0]!; e !== -1; e = edgeNext[e]!) {
      const sym = edgeSym[e]!;
      if (sym <= asciiAlpha) dfa[sym] = edgeDst[e]!;
    }
    for (let i = 0; i < bfsLen; i++) {
      const at = bfs[i]!;
      const atOff = at << shift;
      const fOff = fail[at]! << shift;
      dfa.copyWithin(atOff, fOff, fOff + stride);
      for (let e = headEdge[at]!; e !== -1; e = edgeNext[e]!) {
        const sym = edgeSym[e]!;
        if (sym <= asciiAlpha) dfa[atOff | sym] = edgeDst[e]!;
      }
    }
    this.strideShift = shift;
    this.asciiDfa = dfa;
  }

  private stepTrie(at: number, sym: number): number {
    const { trieHead: headEdge, trieEdgeSym: edgeSym, trieEdgeDst: edgeDst, trieEdgeNext: edgeNext, fail } = this;
    for (;;) {
      for (let e = headEdge[at]!; e !== -1; e = edgeNext[e]!) {
        if (edgeSym[e] === sym) return edgeDst[e]!;
      }
      if (at === 0) return 0;
      at = fail[at]!;
    }
  }

  private stepUnicode(at: number, sym: number): number {
    const { unicodeNext, fail } = this;
    for (;;) {
      const m = unicodeNext[at];
      if (m !== undefined) {
        const next = m.get(sym);
        if (next !== undefined) return next;
      }
      if (at === 0) return 0;
      at = fail[at]!;
    }
  }

  /** Zero-Set-allocation streaming callback variant for hot internal callers (`activationEngine`). */
  matchEach(text: string, visit: (ids: readonly string[]) => void): void {
    if (this.dirty) this.build();
    if (this.stateCount <= 1) return;
    if (++this.matchCalls === 3 && this.asciiDfa === null) this.promoteAsciiDfa();

    const { asciiSym, asciiDfa, strideShift: shift, asciiAlpha, unicodeSym, outIds } = this;
    const len = text.length;
    let at = 0;

    if (asciiDfa) {
      for (let i = 0; i < len; i++) {
        const c = text.charCodeAt(i);
        if (c < 128) {
          const sym = asciiSym[c]!;
          if (sym === 0) { at = 0; continue; }
          at = asciiDfa[(at << shift) | sym]!;
        } else {
          if (!unicodeSym) { at = 0; continue; }
          const uSym = unicodeSym.get(c < 0x3000 ? text[i]!.toLowerCase().charCodeAt(0) : c);
          if (uSym === undefined) { at = 0; continue; }
          at = this.stepUnicode(at, asciiAlpha + uSym);
        }
        const ids = outIds[at];
        if (ids !== undefined) visit(ids);
      }
      return;
    }

    for (let i = 0; i < len; i++) {
      const c = text.charCodeAt(i);
      let sym = 0;
      if (c < 128) sym = asciiSym[c]!;
      else if (unicodeSym) {
        const uSym = unicodeSym.get(c < 0x3000 ? text[i]!.toLowerCase().charCodeAt(0) : c);
        if (uSym !== undefined) sym = asciiAlpha + uSym;
      }
      if (sym === 0) { at = 0; continue; }
      at = this.stepTrie(at, sym);
      const ids = outIds[at];
      if (ids !== undefined) visit(ids);
    }
  }

  match(text: string): Set<string> {
    const hits = new Set<string>();
    if (this.dirty) this.build();
    if (this.stateCount <= 1) return hits;
    if (++this.matchCalls === 3 && this.asciiDfa === null) this.promoteAsciiDfa();

    const { asciiSym, asciiDfa, strideShift: shift, asciiAlpha, unicodeSym, outIds } = this;
    const len = text.length;
    let at = 0;

    if (asciiDfa) {
      for (let i = 0; i < len; i++) {
        const c = text.charCodeAt(i);
        if (c < 128) {
          const sym = asciiSym[c]!;
          if (sym === 0) { at = 0; continue; }
          at = asciiDfa[(at << shift) | sym]!;
        } else {
          if (!unicodeSym) { at = 0; continue; }
          const uSym = unicodeSym.get(c < 0x3000 ? text[i]!.toLowerCase().charCodeAt(0) : c);
          if (uSym === undefined) { at = 0; continue; }
          at = this.stepUnicode(at, asciiAlpha + uSym);
        }
        const ids = outIds[at];
        if (ids !== undefined) {
          for (let j = 0; j < ids.length; j++) hits.add(ids[j]!);
        }
      }
      return hits;
    }

    for (let i = 0; i < len; i++) {
      const c = text.charCodeAt(i);
      let sym = 0;
      if (c < 128) sym = asciiSym[c]!;
      else if (unicodeSym) {
        const uSym = unicodeSym.get(c < 0x3000 ? text[i]!.toLowerCase().charCodeAt(0) : c);
        if (uSym !== undefined) sym = asciiAlpha + uSym;
      }
      if (sym === 0) { at = 0; continue; }
      at = this.stepTrie(at, sym);
      const ids = outIds[at];
      if (ids !== undefined) {
        for (let j = 0; j < ids.length; j++) hits.add(ids[j]!);
      }
    }
    return hits;
  }
}
