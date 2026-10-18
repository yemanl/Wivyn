import type { ProactiveClient } from '@wivyn/contracts';
import { ProactiveErrorSchema } from '@wivyn/contracts';
type Attempt = Parameters<ProactiveClient['admit']>[0];
/** Existing in-window recovery scope: an immutable confirmation survives panel loss, not window loss. */
export function createTaskAdmissions(client: Pick<ProactiveClient, 'admit' | 'task'>) {
  const retained = new Map<string, Attempt>();
  const inFlight = new Set<string>();
  const accepted = new WeakSet<Attempt>();
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };
  return {
    get: (origin: string) => retained.get(origin),
    busy: (origin: string) => inFlight.has(origin),
    accepted: (attempt: Attempt) => accepted.has(attempt),
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async confirm(value: Attempt) {
      const origin = value.conversationId;
      if (inFlight.has(origin)) return;
      const original = retained.get(origin);
      if (original && original !== value) throw new Error('unresolved_admission');
      retained.set(origin, value); inFlight.add(origin); notify();
      try {
        await client.admit(value);
        retained.delete(origin); accepted.add(value);
      } catch (error) {
        const failure = ProactiveErrorSchema.safeParse(error instanceof Error ? error.message : '');
        if (failure.success && !['runtime_unavailable', 'corrupt_store'].includes(failure.data)) {
          try { await client.task({ taskId: value.taskId, conversationId: origin }); }
          catch (lookupError) {
            if (lookupError instanceof Error && lookupError.message === 'not_found') retained.delete(origin);
          }
        }
        throw error;
      } finally { inFlight.delete(origin); notify(); }
    },
  };
}
