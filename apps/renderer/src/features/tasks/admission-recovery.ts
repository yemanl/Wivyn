import { sameTaskConfirmation } from './confirmation-identity.js';
import type { ProactiveClient, TaskAdmissionComparison } from '@wivyn/contracts';
import { ProactiveErrorSchema } from '@wivyn/contracts';
type Attempt = Parameters<ProactiveClient['admit']>[0];
/** In-window guards supplement production Main custody; legacy clients retain their old behavior. */
export function createTaskAdmissions(client: Pick<ProactiveClient, 'admit' | 'task' | 'confirmations'>, onVerified: (proof: TaskAdmissionComparison, cleanupError?: unknown) => void = () => {}) {
  const retained = new Map<string, Attempt>();
  const inFlight = new Set<string>();
  const accepted = new WeakSet<Attempt>();
  const proven = new WeakSet<Attempt>();
  const released = new WeakSet<Attempt>();
  const listeners = new Set<() => void>();
  let connection = true; let epoch = 0;
  const notify = () => { for (const listener of listeners) listener(); };
  return {
    connection(value: boolean) { connection = value; epoch++; },
    resolve(value: Attempt, admitted: boolean) {
      const original = retained.get(value.conversationId);
      if (original && sameTaskConfirmation(original, value) && !inFlight.has(value.conversationId)) {
        retained.delete(value.conversationId); proven.delete(original); if (admitted) accepted.add(original); else released.add(original); notify();
      }
    },
    get: (origin: string) => retained.get(origin),
    busy: (origin: string) => inFlight.has(origin),
    accepted: (attempt: Attempt) => accepted.has(attempt),
    verified(value: Attempt) {
      const original = retained.get(value.conversationId);
      return !!original && sameTaskConfirmation(original, value) && proven.has(original);
    },
    released: (attempt: Attempt) => released.has(attempt),
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async confirm(value: Attempt) {
      const origin = value.conversationId; const version = epoch;
      const current = () => { if (client.confirmations && (!connection || version !== epoch)) throw new Error('runtime_unavailable'); };
      if (inFlight.has(origin)) return;
      const original = retained.get(origin);
      if (original && !sameTaskConfirmation(original, value)) throw new Error('unresolved_admission');
      if (original && proven.has(original)) throw new Error('confirmation_cleanup_pending');
      value = original ?? value;
      retained.set(origin, value); inFlight.add(origin); notify();
      try {
        await client.admit(value);
        if (client.confirmations) {
          current();
          const proof = await client.confirmations.reconcile(value); current();
          if (proof.disposition !== 'matched' || !sameTaskConfirmation(proof.input, value)) throw new Error('runtime_unavailable');
          // Admission and cleanup are separate facts. Publish exact proof before
          // any cleanup await, even if the panel disappears while it is pending.
          proven.add(value); onVerified({ input: structuredClone(value), disposition: 'matched' }); notify();
          current(); await client.confirmations.acknowledge(proof);
        }
        retained.delete(origin); proven.delete(value); accepted.add(value);
      } catch (error) {
        if (proven.has(value)) {
          onVerified({ input: structuredClone(value), disposition: 'matched' }, error ?? new Error('runtime_unavailable'));
          throw error;
        }
        if (client.confirmations && error instanceof Error && error.message === 'confirmation_not_attempted') {
          if (retained.get(origin) === value) { retained.delete(origin); released.add(value); }
          throw error;
        }
        const failure = ProactiveErrorSchema.safeParse(error instanceof Error ? error.message : '');
        if (failure.success && !['runtime_unavailable', 'corrupt_store'].includes(failure.data)) {
          try {
            if (client.confirmations) {
              current();
              const proof = await client.confirmations.reconcile(value); current();
              if (proof.disposition === 'absent' && sameTaskConfirmation(proof.input, value)) { await client.confirmations.release(value); retained.delete(origin); }
            } else await client.task({ taskId: value.taskId, conversationId: origin });
          }
          catch (lookupError) {
            if (!client.confirmations && lookupError instanceof Error && lookupError.message === 'not_found') retained.delete(origin);
          }
        }
        throw error;
      } finally { inFlight.delete(origin); notify(); }
    },
  };
}
