import type { InboxItem, ProactiveClient } from '@wivyn/contracts';
import { createResultLookup } from '../tasks/result-lookup';
import type { ResultLookupState } from '../tasks/result-lookup';

/** Saved item lookup precedes the result lookup; both share a selected lifetime. */
export function createInboxSelection(client: Pick<ProactiveClient, 'inboxItem' | 'result'>, selected: (item: InboxItem | null) => void, answer: (state: ResultLookupState) => void, initial: ResultLookupState = { status: 'idle', result: null }) {
  let epoch = 0; let disposed = false;
  let status: ResultLookupState['status'] = initial.status;
  function emit(state: ResultLookupState) { status = state.status; answer(state); }
  const result = createResultLookup(resultId => client.result({ resultId }), emit, initial);
  return {
    dispose() { disposed = true; epoch++; result.dispose(); if (status === 'loading') emit({ status: 'unavailable', result: null }); },
    invalidate() { epoch++; result.invalidate(); },
    suspend() { epoch++; result.suspend(); if (status === 'loading') emit({ status: 'unavailable', result: null }); },
    async select(itemId: string) {
      if (disposed) return null;
      const version = ++epoch;
      result.invalidate(); selected(null); emit({ status: 'loading', result: null });
      try {
        const item = await client.inboxItem({ itemId });
        if (version !== epoch) return null;
        if (item.itemId !== itemId) throw new Error('unavailable');
        selected(item);
        if (item.target.kind === 'result') await result.load({ resultId: item.target.resultId, taskId: item.taskId, conversationId: item.conversationId });
        else result.invalidate();
        return version === epoch ? item : null;
      } catch {
        if (version !== epoch) return null;
        emit({ status: 'unavailable', result: null });
        throw new Error('unavailable');
      }
    },
  };
}
