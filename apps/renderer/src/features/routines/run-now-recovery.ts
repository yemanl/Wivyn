import { RunNowEntrySchema, RunNowSummariesSchema, RunNowComparisonSchema, sameRunNowInput } from '@wivyn/contracts';
import type { RunNowEntry, RunNowInput, RunNowComparison, RunNowCustodyClient } from '@wivyn/contracts';
export function createRunNowRecoverySession() {
  const accepted = new Map<string, RunNowComparison>();
  const settlements = new Map<string, { input: RunNowInput; settle(): void }>();
  // Monotone per-request settlement marker; survives remount and blocks stale facts.
  const settledAt = new Map<string, number>();
  const listeners = new Set<() => void>();
  let version = 0;
  const touch = () => { version++; for (const l of listeners) l(); };
  return {
    version: () => version, touch,
    settled: (input: RunNowInput) => settledAt.get(input.requestId),
    /**
     * Records an authoritative local removal. An exactly matching registered operation
     * is settled (its parent-ownership callback runs) before the record is discarded;
     * removal is still recorded when no in-window operation exists.
     */
    retire(input: RunNowInput) {
      const entry = settlements.get(input.requestId);
      const operationMatches = !!entry && sameRunNowInput(entry.input, input);
      accepted.delete(input.requestId);
      if (operationMatches) settlements.delete(input.requestId);
      settledAt.set(input.requestId, (settledAt.get(input.requestId) ?? 0) + 1);
      if (operationMatches) entry!.settle();
      touch();
    },
    filter(entries: RunNowEntry[]) { return entries.filter(e => settledAt.get(e.input.requestId) === undefined); },
    latest(): Extract<RunNowComparison, { disposition: 'accepted' }> | null { const proof = [...accepted.values()].at(-1); return proof?.disposition === 'accepted' ? proof : null; },
    subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
    fact(input: RunNowInput): Extract<RunNowComparison, { disposition: 'accepted' }> | null { const proof = accepted.get(input.requestId); return proof?.disposition === 'accepted' && sameRunNowInput(proof.input, input) ? proof : null; },
    accept(proof: RunNowComparison) {
      if (proof.disposition !== 'accepted') throw new Error('runtime_unavailable');
      // A comparison issued before this exact operation settled must not resurrect it.
      if (settledAt.get(proof.input.requestId) !== undefined) return;
      accepted.set(proof.input.requestId, structuredClone(proof)); touch();
    },
    register(input: RunNowInput, settle: () => void) { settlements.set(input.requestId, { input, settle }); },
    settle(input: RunNowInput) {
      // A delayed completion retires only its exact operation. Release has no accepted
      // fact, so settlement must not depend on one being present, and an unmatched
      // tuple must never touch another request's fact or callback.
      const proof = accepted.get(input.requestId);
      const factMatches = !!proof && sameRunNowInput(proof.input, input);
      const entry = settlements.get(input.requestId);
      const operationMatches = !!entry && sameRunNowInput(entry.input, input);
      if (!factMatches && !operationMatches) return;
      if (factMatches) accepted.delete(input.requestId);
      if (operationMatches) { settlements.delete(input.requestId); }
      settledAt.set(input.requestId, (settledAt.get(input.requestId) ?? 0) + 1);
      if (operationMatches) entry!.settle();
      touch();
    },
  };
}
export const runNowRecoverySession = createRunNowRecoverySession();
export type AcceptedRunNow = Extract<RunNowComparison, { disposition: 'accepted' }>;
export type RunNowRecoveryState = { entries: RunNowEntry[]; entry: RunNowEntry | null; proof: RunNowComparison | null; accepted: AcceptedRunNow | null; phase: 'idle' | 'checking' | 'accepted' | 'absent' | 'unavailable' | 'uncertain'; ready: boolean; busy: boolean; lastDisposition: 'accepted' | 'absent' | null; message: string; removed: boolean };
export function createRunNowRecovery(client: RunNowCustodyClient, session = runNowRecoverySession, onAccepted: (proof: RunNowComparison) => void = () => {}, navigation: () => number = () => 0) {
  let state: RunNowRecoveryState = { entries: [], entry: null, proof: null, accepted: session.latest(), phase: 'idle', ready: false, busy: false, lastDisposition: null, message: '', removed: false };
  let generation = 0, discovery = 0, alive = true, connected = true, uncertain = false, acting = false;
  // The exact tuple this controller is presenting or currently reading. Shared
  // settlement is checked against it so a held reply for a removed request cannot
  // leave the view stuck in a pending phase.
  let focused: RunNowInput | null = null;
  // The owning read releases its own busy flag even when navigation makes it stale.
  let busyOwner: number | null = null;
  const startBusy = (token: number) => { busyOwner = token; set({ busy: true }); };
  const endBusy = (token: number) => { if (busyOwner === token) { busyOwner = null; if (alive) set({ busy: acting }); } };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<RunNowRecoveryState>) => { state = { ...state, ...patch }; for (const l of listeners) l(); };
  /**
   * Authoritative settlement can happen in any controller (automatic cleanup, the
   * receipt's own cleanup, another mounted view). The shared record is the only source
   * of truth, so a matching displayed entry/detail/proof is invalidated immediately
   * rather than waiting for the next discovery read.
   */
  const invalidateSettled = () => {
    const target = state.entry?.input ?? focused;
    if (!target || session.settled(target) === undefined) return;
    // Consume the tracked tuple so a later shared-session change cannot re-announce the
    // same removal and replay its focus transfer.
    focused = null;
    // Nothing about a removed request stays actionable or displayed in any controller.
    set({ entry: null, proof: null, accepted: null, lastDisposition: null, phase: 'idle', removed: true, entries: state.entries.filter(e => !sameRunNowInput(e.input, target)), message: 'This retained request was removed locally. Nothing was resent.' });
  };
  const unsubscribeSettlement = session.subscribe(invalidateSettled);
  function failure(error: unknown) {
    const retained = state.entry ? session.fact(state.entry.input) : session.latest();
    state = { ...state, accepted: retained ?? state.accepted };
    // Only a local-persistence failure has uncertain disk state; transient reads/cleanup do not erase known acceptance.
    uncertain ||= error instanceof Error && error.message === 'run_now_uncertain';
    const accepted = state.entry ? session.fact(state.entry.input) : session.latest() ?? state.accepted;
    // A failed cleanup after a verified match retains the known accepted fact even after custody reads fail.
    const retainedAccepted = accepted?.disposition === 'accepted' ? accepted : state.accepted?.disposition === 'accepted' ? state.accepted : null;
    set({ accepted: retainedAccepted, phase: uncertain ? 'uncertain' : 'unavailable', proof: null, message: (retainedAccepted?.disposition === 'accepted' ? `Verified accepted. Occurrence: ${retainedAccepted.acknowledgement.occurrenceId}. Source: ${retainedAccepted.input.conversationId}. Local cleanup remains unresolved. ` : 'Engine acceptance is unresolved. ') + (uncertain ? 'Local persistence is uncertain; quit and reopen Wivyn to reread custody.' : 'Refresh and compare before another decision. No request was resent by inspection.') });
  }
  async function refresh() {
    if (!alive || !connected) return;
    const token = ++discovery;
    try {
      const entries = RunNowSummariesSchema.parse(await client.summaries());
      if (!alive || !connected || token !== discovery) return;
      // A stale snapshot must never reinstate an exactly settled tuple, and a settled
      // detail/proof must not survive discovery.
      const current = session.filter(entries);
      const shown = state.entry;
      const settledEntry = !!shown && session.settled(shown.input) !== undefined;
      const accepted = shown && !settledEntry ? session.fact(shown.input) : session.latest();
      set(settledEntry
        ? { entries: current, ready: true, entry: null, proof: null, accepted, lastDisposition: null, phase: 'idle', removed: true, message: 'This retained request was removed locally. Nothing was resent.' }
        : { entries: current, ready: true, accepted });
    } catch (error) { if (alive && connected && token === discovery) { generation++; set({ ready: false }); failure(error); } }
  }
  // A read is publishable only while it is current AND its exact tuple has not been
  // settled by any path (automatic cleanup, recovery removal, another controller).
  const valid = (token: number, nav: number, input?: RunNowInput) =>
    alive && connected && generation === token && navigation() === nav
    && (!input || session.settled(input) === undefined);
  async function inspect(input: RunNowInput) {
    if (!alive || !connected || acting || uncertain) return;
    const token = ++generation, nav = navigation(); focused = input;
    set({ entry: null, proof: null, lastDisposition: null, accepted: session.fact(input), phase: 'checking', message: 'Reading the retained request. Local capture alone does not establish Engine acceptance.' });
    startBusy(token);
    try {
      const entry = RunNowEntrySchema.parse(await client.read(input));
      if (alive && connected && generation === token && navigation() === nav && session.settled(input) !== undefined) {
        // Another path authoritatively removed this tuple while the read was held.
        set({ entry: null, proof: null, lastDisposition: null, accepted: null, phase: 'idle', message: 'This retained request was removed locally while the read was in progress. It was not resent.' });
        return;
      }
      if (!valid(token, nav, input)) return;
      if (!sameRunNowInput(entry.input, input)) throw new Error();
      const accepted = session.fact(input);
      set({ entry, accepted, proof: null, lastDisposition: accepted ? 'accepted' : null, phase: accepted ? 'accepted' : 'idle', message: accepted ? `Verified accepted. Occurrence: ${accepted.acknowledgement.occurrenceId}. Source: ${accepted.input.conversationId}. Local cleanup remains unresolved. No request was resent.` : 'Request captured locally. Compare with Engine explicitly; inspection never sends work.' });
    } catch (error) {
      // A rejected read for an authoritatively removed tuple resolves to the removal,
      // never to an unresolved 'checking' phase that still shows the entry.
      if (session.settled(input) !== undefined && alive && connected && generation === token) { invalidateSettled(); return; }
      if (valid(token, nav, input)) failure(error);
    }
    finally { endBusy(token); }
  }
  async function compare() {
    const entry = state.entry;
    if (!entry || !alive || !connected || state.busy || acting || uncertain) return;
    const token = ++generation, nav = navigation(); focused = entry.input; set({ proof: null, phase: 'checking', message: 'Comparing the exact request without resending…' }); startBusy(token);
    try {
      const proof = RunNowComparisonSchema.parse(await client.reconcile(entry.input));
      if (!sameRunNowInput(proof.input, entry.input) || proof.disposition === 'absent' && session.fact(entry.input)) throw new Error();
      // Publication is fenced by read ownership AND shared settlement: a held reply
      // arriving after the exact tuple settled must not publish detail, proof or
      // invoke the acceptance callback.
      if (alive && connected && generation === token && navigation() === nav && session.settled(entry.input) !== undefined) {
        // Settled by another path while this comparison was held: publish the removal,
        // never the stale accepted/absent detail or the acceptance callback.
        set({ entry: null, proof: null, lastDisposition: null, accepted: null, phase: 'idle', message: 'This retained request was removed locally while the comparison was in progress. It was not resent.' });
        return;
      }
      if (!valid(token, nav, entry.input)) return;
      if (proof.disposition === 'accepted') session.accept(proof);
      set({ proof, lastDisposition: proof.disposition, accepted: session.fact(entry.input), phase: proof.disposition, message: proof.disposition === 'accepted' ? 'Verified accepted. Reservation is not successful task execution. Acknowledge removes only local custody.' : 'Verified absent. Retry original request or release retained request explicitly. Capture time is not an Engine reservation.' });
      if (proof.disposition === 'accepted') onAccepted(proof);
    } catch (error) { if (valid(token, nav, entry.input)) failure(error); }
    finally { endBusy(token); }
  }
  async function act(kind: 'retry' | 'acknowledge' | 'release') {
    const entry = state.entry, proof = state.proof;
    if (!entry || !proof || !alive || !connected || state.busy || acting || uncertain || (kind === 'acknowledge' ? proof.disposition !== 'accepted' : proof.disposition !== 'absent')) return;
    acting = true; const token = ++generation, nav = navigation(); set({ proof: null, phase: 'checking', message: 'Rechecking authority and ordering before the explicit action…' }); startBusy(token);
    try {
      if (kind === 'retry') {
        const result = RunNowComparisonSchema.parse(await client.retry(entry.input));
        if (!sameRunNowInput(result.input, entry.input) || result.disposition !== 'accepted') throw new Error();
        // A retry reply held past authoritative removal must not republish accepted
        // proof, display actions or invoke the acceptance callback.
        if (session.settled(entry.input) !== undefined) return;
        session.accept(result);
        if (valid(token, nav, entry.input)) { set({ proof: result, lastDisposition: 'accepted', accepted: result, phase: 'accepted', message: 'Verified accepted. The Engine reservation time is shown in the requested run receipt, separately from local capture.' }); onAccepted(result); }
      } else {
        if (kind === 'acknowledge') {
          // Record exact accepted proof before cleanup, so failure cannot downgrade it.
          session.accept(proof);
          await client.acknowledge(proof);
        } else await client.release(entry.input);
        // Removal invalidates any discovery already in flight, and the settled tuple
        // is recorded even when there is no registered in-window operation.
        discovery++;
        // Durable settlement is independent of the initiating mounted view, and an
        // authoritative removal is recorded even without a registered operation.
        session.retire(entry.input);
        if (valid(token, nav)) set({ entry: null, proof: null, accepted: null, lastDisposition: null, phase: 'idle', removed: true, entries: state.entries.filter(e => !sameRunNowInput(e.input, entry.input)), message: 'Matching local request removed. This does not cancel work or undo effects.' });
      }
    } catch (error) { if (valid(token, nav, entry.input)) failure(error); }
    finally { acting = false; endBusy(token); }
  }
  return {
    state: () => state, subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
    /** Consumes the one-shot removal signal so later commits cannot replay focus. */
    consumeRemoval() { if (state.removed) set({ removed: false }); },
    refresh, inspect, compare, retry: () => act('retry'), acknowledge: () => act('acknowledge'), release: () => act('release'),
    connection(value: boolean) { if (connected === value) return; connected = value; generation++; discovery++; set({ proof: null, ready: value ? state.ready : false, phase: uncertain ? 'uncertain' : 'unavailable' }); failure(new Error()); },
    invalidate() { generation++; set({ proof: null, phase: 'unavailable' }); },
    dispose() { alive = false; generation++; discovery++; unsubscribeSettlement(); },
  };
}
