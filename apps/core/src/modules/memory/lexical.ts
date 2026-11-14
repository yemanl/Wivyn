export function bigrams(text: string): string {
  const terms = new Set<string>();
  for (const match of text.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu)) {
    const chars = [...match[0]];
    for (let i = 1; i < chars.length; i++) terms.add(chars[i - 1]! + chars[i]!);
  }
  return [...terms].join(' ');
}

type State = { next: Map<string, number>; fail: number; out: string[] };
export class TriggerIndex {
  private terms = new Map<string, Set<string>>();
  private states: State[] = [];
  private dirty = true;
  update(term: string, id: string, present: boolean) {
    const key = term.toLowerCase();
    if (present) { const ids = this.terms.get(key) ?? new Set<string>(); ids.add(id); this.terms.set(key, ids); }
    else { this.terms.get(key)?.delete(id); if (!this.terms.get(key)?.size) this.terms.delete(key); }
    this.dirty = true;
  }
  build() {
    this.states = [{ next: new Map(), fail: 0, out: [] }];
    for (const term of this.terms.keys()) {
      let at = 0;
      for (const char of term) {
        let next = this.states[at]!.next.get(char);
        if (next === undefined) { next = this.states.length; this.states[at]!.next.set(char, next); this.states.push({ next: new Map(), fail: 0, out: [] }); }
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
      for (const term of this.states[at]!.out) for (const id of this.terms.get(term)!) hits.add(id);
    }
    return hits;
  }
}
