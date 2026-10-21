import { OccurrenceSchema, OccurrenceGetValueSchema, RoutineSchema } from '@wivyn/contracts';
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
/** Mutation settlement lives in the window session; read publications belong to a mounted destination. */
export function createRunReceipt(client: Pick<ProactiveClient, 'runNow' | 'occurrence'>, session: ReturnType<typeof createRunReceiptSession>, options: { navigation?: () => number } = {}) {
  let alive = true, connected = true, generation = 0;
  function invalidate(message: string, force = false) {
    generation++;
    if (session.state().receipt && (force || session.state().status === 'loading')) session.publish({ status: 'unavailable', message });
  }
  return {
    state: session.state, subscribe: session.subscribe,
    operation(raw: Routine) {
      const routine = RoutineSchema.parse(raw);
      const input = Object.freeze({ routineId: routine.routineId, expectedRevision: routine.revision, requestId: crypto.randomUUID() });
      let version: number | undefined;
      return async () => {
        version ??= session.next();
        const reply = await client.runNow(input);
        const parsed = OccurrenceSchema.safeParse(reply);
        if (!parsed.success || parsed.data.routineId !== input.routineId || parsed.data.revision !== input.expectedRevision || parsed.data.kind !== 'run_now') throw new Error('runtime_unavailable');
        const acknowledgement = Object.freeze(parsed.data);
        if (!session.current(version)) return;
        const previous = session.state().receipt;
        if (previous?.requestId === input.requestId) {
          // A mutation retry is the original reservation ACK, never a status read.
          if (JSON.stringify(previous.acknowledgement) !== JSON.stringify(acknowledgement)) throw new Error('runtime_unavailable');
          return;
        }
        generation++;
        session.publish({ receipt: Object.freeze({ requestId: input.requestId, routineId: input.routineId, conversationId: routine.conversationId, title: routine.title, acknowledgement }), confirmed: null, status: 'idle', message: '' });
      };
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
