import { OccurrenceSchema, RoutineFilteredPageSchema, RoutineSchema, pageSchema } from '@wivyn/contracts';
import type { Occurrence, ProactiveClient, PublicPage, Routine } from '@wivyn/contracts';

export type RoutinePageState = {
  targetId: string | null; activeOnly: boolean; status: 'idle' | 'loading' | 'ready' | 'unavailable';
  page: PublicPage<Routine> | null; occurrences: Occurrence[];
  occurrenceNext: Record<string, string | null>; occurrencesUnavailable: boolean;
};
export const initialRoutinePage: RoutinePageState = {
  targetId: null, activeOnly: false, status: 'idle', page: null, occurrences: [], occurrenceNext: {}, occurrencesUnavailable: false,
};
/** Read lifetime only. Proposals, modification drafts and retained mutations belong to the panel. */
export function createRoutinePages(client: Pick<ProactiveClient, 'routinesFiltered' | 'routine' | 'occurrences'>, publish: (state: RoutinePageState) => void) {
  let state = initialRoutinePage, generation = 0, alive = true, connected = true;
  const occurrenceRequests = new Map<string, symbol>(), occurrenceFailures = new Set<string>();
  const current = (version: number) => alive && connected && version === generation;
  function update(value: RoutinePageState) { state = value; if (alive) publish(state); }
  function invalidate() { generation++; update({ ...state, status: state.page ? 'ready' : 'idle' }); }
  function clear(activeOnly: boolean) { generation++; update({ ...initialRoutinePage, activeOnly }); }
  function checkedRuns(raw: unknown, routineId: string) {
    const page = pageSchema(OccurrenceSchema).parse(raw);
    if (page.items.some(o => o.routineId !== routineId)) throw new Error();
    return page;
  }
  async function occurrences(version: number, page: PublicPage<Routine>) {
    try {
      const runs = await Promise.all(page.items.map(async r => checkedRuns(await client.occurrences({ routineId: r.routineId, limit: 32 }), r.routineId)));
      if (current(version)) {
        occurrenceFailures.clear();
        update({ ...state, occurrences: runs.flatMap(p => p.items), occurrenceNext: Object.fromEntries(page.items.map((r, i) => [r.routineId, runs[i]!.next])), occurrencesUnavailable: false });
      }
    } catch { if (current(version)) update({ ...state, occurrencesUnavailable: true }); }
  }
  async function load(cursor?: string) {
    if (!alive || !connected) return;
    const version = ++generation, { activeOnly } = state;
    update({ ...state, status: 'loading' });
    try {
      const raw = await client.routinesFiltered({ activeOnly, limit: 16, ...(cursor ? { cursor } : {}) });
      if (!current(version)) return;
      const page = RoutineFilteredPageSchema.parse(raw);
      if (page.items.length > 16 || activeOnly && page.items.some(r => r.status !== 'active')) throw new Error();
      update({ ...state, targetId: null, page, status: 'ready', occurrences: [], occurrenceNext: {}, occurrencesUnavailable: false });
      await occurrences(version, page);
    } catch { if (current(version)) update({ ...state, status: 'unavailable' }); }
  }
  return {
    getSnapshot: () => state,
    activate() { alive = true; },
    dispose() { alive = false; generation++; },
    connection(value: boolean) { connected = value; if (!value) invalidate(); },
    invalidateReads: invalidate,
    async filter(activeOnly: boolean) { if (!alive || !connected) return; clear(activeOnly); await load(); },
    refresh: () => load(),
    next: () => state.status === 'ready' && state.page?.next ? load(state.page.next) : Promise.resolve(),
    async navigate(routineId: string, conversationId?: string) {
      if (!alive || !connected) return;
      clear(false); const version = ++generation; update({ ...state, status: 'loading' });
      try {
        const raw = await client.routine({ routineId });
        if (!current(version)) return;
        const value = RoutineSchema.parse(raw); if (value.routineId !== routineId || conversationId !== undefined && value.conversationId !== conversationId) throw new Error();
        const page = { items: [value], next: null };
        update({ ...state, targetId: routineId, page, status: 'ready' }); await occurrences(version, page);
      } catch { if (current(version)) update({ ...state, status: 'unavailable' }); }
    },
    async moreOccurrences(routineId: string) {
      const cursor = state.occurrenceNext[routineId];
      if (!alive || !connected || state.status !== 'ready' || !cursor) return;
      const version = generation, request = Symbol();
      occurrenceRequests.set(routineId, request);
      const latest = () => current(version) && occurrenceRequests.get(routineId) === request && state.occurrenceNext[routineId] === cursor;
      try {
        const page = checkedRuns(await client.occurrences({ routineId, limit: 32, cursor }), routineId);
        if (latest()) {
          occurrenceFailures.delete(routineId);
          update({ ...state, occurrences: [...state.occurrences, ...page.items], occurrenceNext: { ...state.occurrenceNext, [routineId]: page.next }, occurrencesUnavailable: occurrenceFailures.size > 0 });
        }
      } catch {
        if (latest()) { occurrenceFailures.add(routineId); update({ ...state, occurrencesUnavailable: true }); }
      } finally { if (occurrenceRequests.get(routineId) === request) occurrenceRequests.delete(routineId); }
    },
  };
}
