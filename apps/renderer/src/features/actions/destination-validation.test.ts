import assert from 'node:assert/strict';
import test from 'node:test';
import { ActionResultSchema } from '@wivyn/contracts';
import type { ActionClient } from './destination-controller.js';
import { createActionDestination } from './destination-controller.js';
import { actionSession } from './destination-validation.js';

test('production destination validation rejects malformed previews before enabling any decision', async () => {
  for (const value of [{}, { proposal: { proposalId: 'bad' }, status: 'proposed' }, null]) {
    let mutations = 0;
    const client: ActionClient = { actions: async () => [value] as never, decide: async () => { mutations++; throw new Error(); }, resume: async () => { mutations++; throw new Error(); } };
    const session = actionSession(client); const controller = createActionDestination(client, session, () => {});
    controller.connection(true); await controller.open({ conversationId: '00000000-0000-4000-8000-000000000001', proposalId: '00000000-0000-4000-8000-000000000002' });
    assert.equal(controller.state().phase, 'unavailable'); await controller.mutate('approve'); assert.equal(mutations, 0);
    assert.throws(() => ActionResultSchema.parse(value)); controller.dispose();
  }
});

test('schema-shaped but unrenderable dates and contradictory immutable preview data remain unavailable', async () => {
  const result = { status: 'proposed', reason: 'none', proposal: { schemaVersion: 1, proposalId: '00000000-0000-4000-8000-000000000002', conversationId: '00000000-0000-4000-8000-000000000001', operation: 'create_text', workspaceIdentity: 'synthetic:1', path: 'note.txt', parentIdentity: '1:2', baseline: null, content: 'exact', proposedDigest: 'a'.repeat(64), previewDigest: 'b'.repeat(64), proposalDigest: 'c'.repeat(64), preview: { before: null, after: 'exact', diff: '+exact' }, createdAt: 1, expiresAt: 600001 } };
  for (const proposal of [{ ...result.proposal, expiresAt: 9_000_000_000_000_000 }, { ...result.proposal, expiresAt: 1 }, { ...result.proposal, preview: { ...result.proposal.preview, after: 'different' } }, { ...result.proposal, operation: 'replace_text' }]) {
    const client: ActionClient = { actions: async () => [{ ...result, proposal }] as never, decide: async () => { throw new Error('unexpected'); }, resume: async () => { throw new Error('unexpected'); } };
    const controller = createActionDestination(client, actionSession(client), () => {}); controller.connection(true);
    await controller.open(result.proposal); assert.equal(controller.state().phase, 'unavailable'); assert.equal(controller.state().result, null); controller.dispose();
  }
});
