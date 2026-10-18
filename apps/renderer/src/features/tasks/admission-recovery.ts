import { sameTaskConfirmation } from './confirmation-identity.js';
import type { ProactiveClient } from '@wivyn/contracts';
import { ProactiveErrorSchema } from '@wivyn/contracts';
type Attempt = Parameters<ProactiveClient['admit']>[0];
/** In-window guards supplement production Main custody; legacy clients retain their old behavior. */
export function createTaskAdmissions(client: Pick<ProactiveClient, 'admit' | 'task' | 'confirmations'>) {
  const retained = new Map<string, Attempt>();
  const inFlight = new Set<string>();
  const accepted = new WeakSet<Attempt>();
  const released = new WeakSet<Attempt>();
  const listeners = new Set<() => void>();
  let connection = true; let epoch = 0;
  const notify = () => { for (const listener of listeners) listener(); };
  return {
    connection(value: boolean) { connection = value; epoch++; },
    resolve(value: Attempt, admitted: boolean) {
      const original = retained.get(value.conversationId);
      if (original && sameTaskConfirmation(original, value) && !inFlight.has(value.conversationId)) {
        retained.delete(value.conversationId); if (admitted) accepted.add(original); else released.add(original); notify();
      }
    },
    get: (origin: string) => retained.get(origin),
    busy: (origin: string) => inFlight.has(origin),
    accepted: (attempt: Attempt) => accepted.has(attempt),
    released: (attempt: Attempt) => released.has(attempt),
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async confirm(value: Attempt) {
      const origin = value.conversationId; const version = epoch;
      const current = () => { if (client.confirmations && (!connection || version !== epoch)) throw new Error('runtime_unavailable'); };
      if (inFlight.has(origin)) return;
      const original = retained.get(origin);
      if (original && !sameTaskConfirmation(original, value)) throw new Error('unresolved_admission');
      value = original ?? value;
      retained.set(origin, value); inFlight.add(origin); notify();
      try {
        await client.admit(value);
        if (client.confirmations) {
          current();
          const proof = await client.confirmations.reconcile(value); current();
          if (proof.disposition !== 'matched' || !sameTaskConfirmation(proof.input, value)) throw new Error('runtime_unavailable');
          await client.confirmations.acknowledge(proof);
        }
        retained.delete(origin); accepted.add(value);
      } catch (error) {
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
