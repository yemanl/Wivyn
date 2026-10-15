import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { Harness, createRegistry } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { join } from 'node:path';
import { providerFromEnvironment } from '../provider.js';
import { createActionStore } from '../actions/store.js';
import { proposalHash } from '../actions/domain.js';

/** Test-only crash checkpoint, after the owning Engine has shut down. No task scheduling or file mutation. */
export async function seedActionRecovery(dataDirectory: string) {
  const harness = await Harness.open(await openNodeSqliteStorage(join(dataDirectory, 'session.sqlite')), {
    registry: createRegistry(), models: providerFromEnvironment({}).models, onReport: () => {},
  }, context);
  try { await createActionStore(harness).transaction(state => {
    const interrupted = state.records[0]!; const p = interrupted.result.proposal;
    interrupted.result.status = 'executing'; interrupted.decision = { schemaVersion: 1, proposalId: p.proposalId, conversationId: p.conversationId, proposalDigest: p.proposalDigest, decision: 'approve' };
    const expired = state.records[1]!.result.proposal; expired.createdAt = 0; expired.expiresAt = 600_000; expired.proposalDigest = proposalHash(expired);
  }); } finally { await harness.close(context); }
}
