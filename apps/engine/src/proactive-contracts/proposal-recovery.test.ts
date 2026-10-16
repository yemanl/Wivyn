import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { Harness, createRegistry, defineDoc, defineDocFamily } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { DEFAULT_EXECUTION_BUDGET, InboxItemSchema, ProactiveRequestSchema, ProactiveReplySchema, RoutineProposalSchema,
  RoutineProposalSummarySchema } from '@wivyn/contracts';
import type { RoutineProposal, RoutineProposalView } from '@wivyn/contracts';
import type { RoutineProposalReadPort } from './ports.js';
import { providerFromEnvironment } from '../provider.js';

// Test-only bounded discovery seam, not A's production catalog/confirmation implementation.
const Catalog = defineDoc<{ ids: string[]; privateHistory: boolean }>({ kind: 'preflight.proposal.catalog', scope: 'session', version: 1,
  initial: () => ({ ids: [], privateHistory: false }) });
const Proposals = defineDocFamily<{ proposal: RoutineProposal | null; disposition: 'pending' | 'confirmed' | 'superseded' }, null>({
  kind: 'preflight.proposal', scope: 'session', version: 1, family: true, initial: () => ({ proposal: null, disposition: 'pending' }) });

test('lost Renderer payload: discover pending identity, recover exact persisted preview after reopen without writes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-stage0-proposals-'));
  const open = async () => Harness.open(await openNodeSqliteStorage(join(directory, 'session.sqlite')), {
    registry: createRegistry(), models: providerFromEnvironment({}).models, onReport() {},
  }, context);
  let h = await open();
  let now = Date.parse('2026-10-16T09:00:00.000Z');
  function readPort(): RoutineProposalReadPort {
    return {
      async proposal(id) {
        const record = await h.snapshot(Proposals, id, context);
        if (!record?.proposal) return null;
        return { proposal: record.proposal, state: record.disposition === 'pending' && now >= Date.parse(record.proposal.expiresAt) ? 'expired' : record.disposition };
      },
      async pendingProposals({ limit, cursor }) {
        assert.equal(cursor, undefined); // fixture fits one page; production cursor proof is pagination.test.ts
        const catalog = await h.snapshot(Catalog, context);
        const items = [];
        for (const id of catalog?.ids ?? []) {
          const view = await this.proposal(id);
          if (view?.state === 'pending') {
            const { proposalId, routineId, conversationId, title, expectedRevision, expiresAt } = view.proposal;
            items.push(RoutineProposalSummarySchema.parse({ proposalId, routineId, conversationId, title, expectedRevision, expiresAt }));
          }
        }
        assert.ok(items.length <= limit);
        return { items, next: null };
      },
    };
  }
  // This adapter has ONLY the new read routes; reconstructing the original write input is impossible here.
  async function readRequest(raw: unknown) {
    const request = ProactiveRequestSchema.parse(raw);
    if (request.operation === 'routine_proposal_page') return ProactiveReplySchema.parse({ schemaVersion: 7, id: request.id, kind: 'proposals', value: await readPort().pendingProposals(request.input) });
    if (request.operation !== 'routine_proposal_get') throw new Error('read-only seam');
    const value = await readPort().proposal(request.input.proposalId);
    return ProactiveReplySchema.parse(value ? { schemaVersion: 7, id: request.id, kind: 'proposal_view', value } : { schemaVersion: 7, id: request.id, kind: 'error', code: 'not_found' });
  }
  const request = (operation: string, input: unknown) => ({ schemaVersion: 7, id: randomUUID(), operation, input });
  const discover = () => readRequest(request('routine_proposal_page', {}));
  try {
    let readCommits = 0;
    let unsubscribe = h.subscribeCommits(() => { readCommits++; });
    assert.deepEqual((await discover()).kind, 'proposals');
    const absent = await readRequest(request('routine_proposal_get', { proposalId: randomUUID() }));
    assert.equal(absent.kind, 'error');
    assert.equal(await h.snapshot(Catalog, context), undefined);
    assert.equal(readCommits, 0); unsubscribe();
    await h.commit(async tx => {
      const original = RoutineProposalSchema.parse({ proposalId: randomUUID(), routineId: randomUUID(), conversationId: randomUUID(),
        title: 'Synthetic unconfirmed plan', content: 'Read only synthetic sources', schedule: { kind: 'daily', time: '09:30', zone: 'Asia/Shanghai' },
        capabilities: [{ id: randomUUID(), label: 'Synthetic read' }], budget: DEFAULT_EXECUTION_BUDGET, expectedRevision: 0,
        digest: 'a'.repeat(64), expiresAt: '2026-10-16T09:15:00.000Z' });
      (await tx.doc(Proposals, original.proposalId, null)).proposal = original;
      const catalog = await tx.doc(Catalog); catalog.ids.push(original.proposalId); catalog.privateHistory = true;
    }, context);
    await h.close(context); h = await open();
    readCommits = 0; unsubscribe = h.subscribeCommits(() => { readCommits++; });
    const page = await discover(); assert.equal(page.kind, 'proposals');
    if (page.kind !== 'proposals') throw new Error('wrong page kind');
    assert.equal(page.value.items.length, 1);
    const summary = page.value.items[0]!;
    assert.ok(!('content' in summary)); assert.ok(!('digest' in summary));
    const inbox = InboxItemSchema.parse({ itemId: randomUUID(), eventId: randomUUID(), conversationId: summary.conversationId,
      taskId: null, routineId: summary.routineId, target: { kind: 'routine_proposal', proposalId: summary.proposalId },
      createdAt: '2026-10-16T09:00:00.000Z', read: false, hidden: false });
    assert.equal(inbox.target.kind, 'routine_proposal');
    if (inbox.target.kind !== 'routine_proposal') throw new Error('wrong navigation kind');
    const original = (await h.snapshot(Proposals, inbox.target.proposalId, context))!.proposal;
    const recovered = await readRequest(request('routine_proposal_get', { proposalId: inbox.target.proposalId }));
    assert.equal(recovered.kind, 'proposal_view');
    if (recovered.kind !== 'proposal_view') throw new Error('wrong detail kind');
    assert.deepEqual(recovered.value, { proposal: original, state: 'pending' });
    now = Date.parse(summary.expiresAt);
    const expired = await readRequest(request('routine_proposal_get', { proposalId: summary.proposalId }));
    assert.equal(expired.kind, 'proposal_view');
    if (expired.kind !== 'proposal_view') throw new Error('wrong expired detail kind');
    assert.deepEqual(expired.value, { proposal: original, state: 'expired' });
    const pending = await discover(); assert.equal(pending.kind, 'proposals');
    if (pending.kind === 'proposals') assert.deepEqual(pending.value.items, []);
    assert.equal(readCommits, 0); // no re-proposal, refreshed expiry, confirmation, marker or scheduling write
    assert.deepEqual((await h.snapshot(Proposals, summary.proposalId, context))!.proposal, original);
    unsubscribe();
    for (const disposition of ['confirmed', 'superseded'] as const) {
      await h.commit(async tx => { (await tx.doc(Proposals, summary.proposalId, null)).disposition = disposition; }, context);
      const view: RoutineProposalView | null = await readPort().proposal(summary.proposalId);
      assert.deepEqual(view, { proposal: original, state: disposition });
      assert.deepEqual((await readPort().pendingProposals({ limit: 16 })).items, []);
    }
  } finally { await h.close(context); await rm(directory, { recursive: true, force: true }); }
});
