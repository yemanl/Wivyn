import type { TestCore } from '../../../apps/core/src/testing/core.js';
import { ScriptedOwner } from '../owner.js';

export async function liveSmoke(core: TestCore) {
  const owner = new ScriptedOwner(core);
  const snapshots = await owner.run([
    { action: 'new', window: 'A' },
    { action: 'say', text: 'We are discussing a synthetic design. Give one sentence about testing a local queue.' },
    { action: 'say', text: 'Give one concrete failure case for that queue.' },
    { action: 'new', window: 'B' },
    { action: 'say', text: 'Give one sentence about a synthetic notebook.' },
    { action: 'select', window: 'A' },
    { action: 'say', text: 'Return to the queue and name its failure case in one sentence.' },
  ]);
  return snapshots.map(snapshot => ({ conversationId: snapshot.conversationId, statuses: snapshot.turns.map(turn => turn.status) }));
}
