import { defineDoc } from '@earendil-works/pi-durable';
import type { Harness } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Context } from '@earendil-works/chord';
import { ActionError, validateState } from './domain.js';
import type { ActionDurablePort, ActionState } from './domain.js';

export const ActionsDoc = defineDoc<ActionState>({ kind: 'wivyn.actions', version: 1, scope: 'session', initial: () => ({ records: [] }) });
/** Uses the existing Engine Harness/SQLite; never opens a second database or runtime. */
export function createActionStore(harness: Harness, context: Context = BACKGROUND_CONTEXT): ActionDurablePort {
  return {
    async transaction(change) {
      try {
        return await harness.commit(async tx => {
          const live = await tx.doc(ActionsDoc);
          const next = validateState(live);
          const result = change(next);
          validateState(next);
          live.records = structuredClone(next.records);
          return structuredClone(result);
        }, context);
      } catch (error) {
        if (error instanceof ActionError) throw error;
        throw new ActionError('store_unavailable');
      }
    },
  };
}
