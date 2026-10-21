import { runNowRecoverySession } from './run-now-recovery.js';
import { RunNowComparisonSchema, sameRunNowInput, OccurrenceSchema, OccurrenceGetValueSchema, RoutineSchema } from '@wivyn/contracts';
import type { Occurrence, ProactiveClient, Routine, TaskBinding } from '@wivyn/contracts';
export type RunReceipt = { requestId: string; conversationId: string; routineId: string; title: string; acknowledgement: Occurrence };
export type RunReceiptState = { receipt: RunReceipt | null; confirmed: Occurrence | null; status: 'idle' | 'loading' | 'ready' | 'unavailable'; message: string };
const initial = (): RunReceiptState => ({ receipt: null, confirmed: null, status: 'idle', message: '' });
export function createRunReceiptSession() {
  let state = initial();
  let sequence = 0;
  const listeners = new Set<() => void>();
  return {
    state: () => state,
    next: () => ++sequence,
    current: (value: number) => value === sequence,
    publish(patch: Partial<RunReceiptState>) { state = { ...state, ...patch }; for (const listener of listeners) listener(); },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
const matches = (a: Occurrence, b: Occurrence) => a.occurrenceId === b.occurrenceId && a.routineId === b.routineId && a.revision === b.revision && a.kind === b.kind && a.scheduledAt === b.scheduledAt;
const sameOccurrence = (a: Occurrence, b: Occurrence) => matches(a, b) && a.taskId === b.taskId && a.status === b.status && a.reason === b.reason;
/** Mutation settlement lives in the window session; read publications belong to a mounted destination. */
export function createRunReceipt(client: Pick<ProactiveClient, 'runNow' | 'occurrence' | 'runNowRequests'> & { legacyAck?: (input: import('@wivyn/contracts').RunNowInput & { occurrenceId: string }) => Promise<void> }, session: ReturnType<typeof createRunReceiptSession>, options: { navigation?: () => number; settled?: (operation: () => Promise<void>) => void } = {}) {
  let alive = true, connected = true, generation = 0;
  function invalidate(message: string, force = false) {
    generation++;
    if (session.state().receipt && (force || session.state().status === 'loading')) session.publish({ status: 'unavailable', message });
  }
  return {
    state: session.state, subscribe: session.subscribe,
    recover(proof: import('@wivyn/contracts').RunNowComparison, options: { replace?: boolean } = {}) {
      if (proof.disposition !== 'accepted' || !alive || !connected) return false;
      const previous = session.state().receipt;
      // Same request can be re-published only with its exact acknowledgement; never
      // let a mismatched correlation masquerade as the retained original.
      if (previous?.requestId === proof.input.requestId) return sameOccurrence(previous.acknowledgement, proof.acknowledgement);
      // Automatic publication never replaces a newer destination. Only the owner's
      // explicit View action establishes a different exact receipt.
      if (previous && !options.replace) return false;
      session.next(); generation++;
      session.publish({ receipt: { requestId: proof.input.requestId, conversationId: proof.input.conversationId, routineId: proof.input.routineId, title: 'Recovered requested run', acknowledgement: proof.acknowledgement }, confirmed: null, status: 'idle', message: '' });
      return true;
    },
    operation(raw: Routine) {
      const routine = RoutineSchema.parse(raw);
      const input = Object.freeze({ routineId: routine.routineId, expectedRevision: routine.revision, requestId: crypto.randomUUID() });
      const retainedInput = { ...input, conversationId: routine.conversationId };
      let version: number | undefined;
      const operation = async () => {
        version ??= session.next();
        let reply;
        try { reply = client.runNowRequests ? await client.runNowRequests.capture(retainedInput) : await client.runNow(input); }
        finally { if (client.runNowRequests) runNowRecoverySession.touch(); }
        const parsed = OccurrenceSchema.safeParse(reply);
        if (!parsed.success || parsed.data.routineId !== input.routineId || parsed.data.revision !== input.expectedRevision || parsed.data.kind !== 'run_now') throw new Error('runtime_unavailable');
        const acknowledgement = Object.freeze(parsed.data);
        const current = session.state().receipt;
        const reusing = current?.requestId === input.requestId;
        if (reusing && !sameOccurrence(current!.acknowledgement, acknowledgement)) throw new Error('runtime_unavailable');
        // Presentation (an existing receipt or a newer status read) is separate from
        // custody settlement: an exact retry must still finish comparison/cleanup.
        // Publication is fenced by presentation ownership; durable comparison/cleanup
        // below is not, so a superseded view still settles its own captured tuple.
        const ownsPresentation = session.current(version);
        if (!reusing && ownsPresentation) {
          generation++;
          // The exact Engine acknowledgement reaches the receipt path before cleanup.
          session.publish({ receipt: Object.freeze({ requestId: input.requestId, routineId: input.routineId, conversationId: routine.conversationId, title: routine.title, acknowledgement }), confirmed: null, status: 'idle', message: '' });
        }
        // Only now, with the exact acknowledgement retained in this window session, is
        // legacy custody retired. A crash before this point, or a superseded
        // presentation that never retained it, keeps Main custody.
        if (!client.runNowRequests && client.legacyAck && (reusing || ownsPresentation)) {
          try { await client.legacyAck({ ...retainedInput, occurrenceId: acknowledgement.occurrenceId }); }
          catch { /* custody stays recoverable; the retained receipt remains authoritative */ }
        }
        if (client.runNowRequests) {
          let proof: import('@wivyn/contracts').RunNowComparison;
          try {
            proof = RunNowComparisonSchema.parse(await client.runNowRequests.reconcile(retainedInput));
            if (!sameRunNowInput(proof.input, retainedInput) || proof.disposition !== 'accepted' || JSON.stringify(proof.acknowledgement) !== JSON.stringify(acknowledgement)) throw new Error('runtime_unavailable');
          } catch (error) {
            // Presentation belongs to this exact receipt destination only.
            if (session.state().receipt?.requestId === input.requestId) session.publish({ message: 'The Engine acknowledged this exact request. Authoritative comparison is unavailable, so local cleanup remains unresolved; do not resend.' });
            throw error;
          }
          runNowRecoverySession.accept(proof);
          try { await client.runNowRequests.acknowledge(proof); runNowRecoverySession.settle(retainedInput); }
          catch (error) {
            // Keep local cleanup uncertainty separate from authoritative status
            // freshness: never downgrade a newer ready read for this same receipt.
            // Never let this receipt's cleanup failure alter another destination's
            // status/message, and never downgrade this receipt's newer ready read.
            const now = session.state();
            if (now.receipt?.requestId === input.requestId && now.status !== 'ready') {
              session.publish({ status: 'unavailable', message: 'Verified accepted. Local request cleanup is unresolved; do not resend. Inspect retained Run now requests.' });
            }
            throw error;
          }
        }
      };
      if (client.runNowRequests) runNowRecoverySession.register(retainedInput, () => options.settled?.(operation));
      return operation;
    },
    invalidate() { invalidate('Run status freshness unavailable. Refresh run status explicitly.'); },
    connection(value: boolean) { if (connected !== value) { connected = value; invalidate('Engine connection changed. Showing last confirmed content; refresh run status explicitly.', true); } },
    dispose() { alive = false; generation++; if (session.state().status === 'loading') session.publish({ status: 'unavailable', message: 'Status read interrupted. Refresh run status explicitly.' }); },
    binding(): TaskBinding | null {
      const state = session.state();
      return alive && connected && state.status === 'ready' && state.receipt && state.confirmed?.taskId
        ? { conversationId: state.receipt.conversationId, taskId: state.confirmed.taskId } : null;
    },
    async refresh() {
      const receipt = session.state().receipt;
      if (!alive || !connected || !receipt) return;
      const version = ++generation; const navigation = options.navigation?.();
      const current = () => alive && connected && generation === version && navigation === options.navigation?.() && session.state().receipt === receipt;
      session.publish({ status: 'loading', message: '' });
      try {
        if (!client.occurrence) throw new Error('unsupported');
        const value = OccurrenceGetValueSchema.parse(await client.occurrence({ conversationId: receipt.conversationId, routineId: receipt.routineId, occurrenceId: receipt.acknowledgement.occurrenceId }));
        if (!current()) return;
        const previous = session.state().confirmed;
        if (value.conversationId !== receipt.conversationId || !matches(value.occurrence, receipt.acknowledgement) || previous?.taskId && previous.taskId !== value.occurrence.taskId || receipt.acknowledgement.taskId && receipt.acknowledgement.taskId !== value.occurrence.taskId) throw new Error('mismatch');
        session.publish({ confirmed: value.occurrence, status: 'ready', message: '' });
      } catch (error) {
        if (current()) session.publish({ status: 'unavailable', message: error instanceof Error && error.message === 'unsupported' ? 'Exact run status is unsupported by this client.' : 'Run status unavailable. Refresh run status to retry. Last confirmed content may be out of date.' });
      }
    },
  };
}
