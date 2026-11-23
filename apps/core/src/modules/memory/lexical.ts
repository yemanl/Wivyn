export function bigrams(text: string): string {
  const terms = new Set<string>();
  for (const match of text.matchAll(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu,
  )) {
    const chars = [...match[0]];
    for (let i = 1; i < chars.length; i++) terms.add(chars[i - 1]! + chars[i]!);
  }
  return [...terms].join(' ');
}

type State = { next: Map<string, number>; fail: number; out: string[] };
export class TriggerIndex {
  private terms = new Map<string, { id: string; createdAt: number }[]>();
  private states: State[] = [];
  private dirty = true;
  update(term: string, id: string, present: boolean, createdAt: number) {
    const key = term.toLowerCase();
    const ranked = this.terms.get(key) ?? [];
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
  build() {
    this.states = [{ next: new Map(), fail: 0, out: [] }];
    for (const term of this.terms.keys()) {
      let at = 0;
      for (const char of term) {
        let next = this.states[at]!.next.get(char);
        if (next === undefined) {
          next = this.states.length;
          this.states[at]!.next.set(char, next);
          this.states.push({ next: new Map(), fail: 0, out: [] });
        }
        at = next;
      }
      this.states[at]!.out.push(term);
    }
    const queue = [...this.states[0]!.next.values()];
    for (let i = 0; i < queue.length; i++) {
      const at = queue[i]!;
      for (const [char, next] of this.states[at]!.next) {
        let fail = this.states[at]!.fail;
        while (fail && !this.states[fail]!.next.has(char)) fail = this.states[fail]!.fail;
        this.states[next]!.fail = this.states[fail]!.next.get(char) ?? 0;
        this.states[next]!.out.push(...this.states[this.states[next]!.fail]!.out);
        queue.push(next);
      }
    }
    this.dirty = false;
  }
  match(text: string): Set<string> {
    if (this.dirty) this.build();
    const hits = new Set<string>();
    let at = 0;
    for (const char of text.toLowerCase()) {
      while (at && !this.states[at]!.next.has(char)) at = this.states[at]!.fail;
      at = this.states[at]!.next.get(char) ?? 0;
      for (const term of this.states[at]!.out)
        for (const { id } of this.terms.get(term)!.slice(0, 64)) hits.add(id);
    }
    return hits;
  }
}
