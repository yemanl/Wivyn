import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { openCore } from '../../testing/core.js';

test('forgetting turns erases sole-evidence typed facts, retains multi-turn facts, blocks re-entry and survives restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-forget-typed-'));
  const now = Date.UTC(2026, 9, 25, 10, 0, 0);
  let ctx!: ModuleContext;
  const extra = [
    defineModule(c => ({
      name: 'fixture-forget',
      start() {
        ctx = c;
      },
    })),
  ];
  let core = await openCore(root, { env: {}, now: () => now, extra });
  try {
    const turnA = { conversationId: 'conv-a', requestId: 'req-a' };
    const turnB = { conversationId: 'conv-b', requestId: 'req-b' };

    const solePlan = ctx.use('memory').planTypedWrite(
      { type: 'workstream', fact: 'Alpha workstream uses canary deploy.', meta: { name: 'Alpha' } },
      {
        provenance: 'owner',
        now,
        turn: turnA,
        evidenceList: [{ turn: turnA, provenanceOrigin: 'owner', role: 'owner', quote: 'canary deploy', start: 0, end: 13 }],
      },
    );
    assert.equal(solePlan.action, 'written');
    await ctx.use('pulse').commit({ origin: 'turn', kind: 'introspect', turn: turnA, summary: 'Sole fact', ops: solePlan.ops });

    const sharedA = ctx.use('memory').planTypedWrite(
      { type: 'workstream', fact: 'Beta workstream runs nightly benchmarks.', meta: { name: 'Beta' } },
      {
        provenance: 'owner',
        now: now + 1000,
        turn: turnA,
        evidenceList: [{ turn: turnA, provenanceOrigin: 'owner', role: 'owner', quote: 'nightly benchmarks', start: 0, end: 18 }],
      },
    );
    assert.equal(sharedA.action, 'written');
    await ctx.use('pulse').commit({ origin: 'turn', kind: 'introspect', turn: turnA, summary: 'Shared A', ops: sharedA.ops });

    const sharedB = ctx.use('memory').planTypedWrite(
      { type: 'workstream', fact: 'Beta workstream runs nightly benchmarks.', meta: { name: 'Beta' } },
      {
        provenance: 'owner',
        now: now + 2000,
        turn: turnB,
        evidenceList: [{ turn: turnB, provenanceOrigin: 'owner', role: 'owner', quote: 'nightly benchmarks', start: 0, end: 18 }],
      },
    );
    assert.equal(sharedB.action, 'dedup_exact');
    await ctx.use('pulse').commit({ origin: 'turn', kind: 'introspect', turn: turnB, summary: 'Shared B', ops: sharedB.ops });

    const res = await ctx.use('pulse').forget({ turns: [turnA] });
    assert.deepEqual(res.rejected, []);
    assert.equal(ctx.use('memory').recall({ path: 'workstream/alpha' }).hits.length, 0);
    assert.equal(ctx.use('memory').recall({ path: 'workstream/beta' }).hits.length, 1);
    assert.equal(ctx.use('memory').blocked([turnA]), true);
    assert.equal(ctx.use('memory').blocked([turnB]), false);

    // Tombstone barrier survives restart
    await core.close();
    core = await openCore(root, { env: {}, now: () => now + 5000, extra });
    assert.equal(ctx.use('memory').blocked([turnA]), true);
    assert.equal(ctx.use('memory').recall({ path: 'workstream/alpha' }).hits.length, 0);
    assert.equal(ctx.use('memory').recall({ path: 'workstream/beta' }).hits.length, 1);
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});
