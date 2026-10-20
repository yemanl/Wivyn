import { RoutineProposalViewSchema } from '@wivyn/contracts';
import type { ProactiveClient, RoutineProposalView } from '@wivyn/contracts';
import type { createRepairSession, createRoutineRepair } from './repair-controller.js';
type State = { status: 'idle' | 'loading' | 'unavailable'; message: string };
/** Read-only eligibility. Only the exact Engine not_found result proves absence. */
export function createExpiredReview(client: Pick<ProactiveClient, 'proposal' | 'routine'>, repair: ReturnType<typeof createRoutineRepair>, session: ReturnType<typeof createRepairSession>) {
  let state: State = { status: 'idle', message: '' };
  let generation = 0, alive = true, connected = true;
  const listeners = new Set<() => void>();
  const publish = (value: State) => { state = value; for (const listener of listeners) listener(); };
  const invalidate = () => { generation++; publish({ status: 'idle', message: '' }); };
  return {
    state: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    invalidate,
    connection(value: boolean) { if (connected !== value) { connected = value; invalidate(); } },
    dispose() { alive = false; generation++; listeners.clear(); },
    async prepare(displayed: RoutineProposalView) {
      if (!alive || !connected || session.operation() || session.execution()) return false;
      const version = ++generation, draft = session.draft();
      const current = () => alive && connected && version === generation && session.draft() === draft && !session.operation() && !session.execution();
      const captured = RoutineProposalViewSchema.safeParse(displayed);
      publish({ status: 'loading', message: 'Checking the exact expired proposal and whether its routine remains unconfirmed…' });
      try {
        if (!captured.success || captured.data.state !== 'expired' || captured.data.proposal.expectedRevision !== 0) throw new Error('ineligible');
        const exact = RoutineProposalViewSchema.parse(await client.proposal({ proposalId: captured.data.proposal.proposalId }));
        if (!current()) return false;
        if (exact.state !== 'expired' || JSON.stringify(exact.proposal) !== JSON.stringify(captured.data.proposal)) throw new Error('ineligible');
        let absent = false;
        try { await client.routine({ routineId: exact.proposal.routineId }); }
        catch (error) { if (error instanceof Error && error.message === 'not_found') absent = true; else throw error; }
        if (!current()) return false;
        if (!absent) throw new Error('ineligible');
        repair.open(exact.proposal);
        publish({ status: 'idle', message: '' });
        return true;
      } catch {
        if (current()) publish({ status: 'unavailable', message: 'Could not prepare this expired first-time plan. It must still be expired and its exact routine unconfirmed. Retry Prepare a fresh review to check the original again; unavailable reads do not prove absence.' });
        return false;
      }
    },
  };
}
