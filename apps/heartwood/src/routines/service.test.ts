import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { Harness, createRegistry, defineDoc } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { DEFAULT_EXECUTION_BUDGET, TaskSummarySchema } from '@wivyn/accord';
import type { RoutineProposal, TaskSummary } from '@wivyn/accord';
import type { OccurrenceAdmission, RoutineTaskPort } from '../proactive-ports.js';
import { providerFromEnvironment } from '../provider.js';
import { createRoutineService } from './service.js';
import { Documents, Manifest, RoutineError, hasRoutineHistory, put } from './storage.js';
const Tasks = defineDoc<{ rows: { occurrenceId: string; hash: string; summary: TaskSummary; nativeId: number }[] }>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'test.routines.tasks', scope: 'session', version: 1, initial: () => ({ rows: [] }) });
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-routines-'));
  const open = async () => Harness.open(await openNodeSqliteStorage(join(dir, 'db.sqlite')), { registry: createRegistry(), models: providerFromEnvironment({}).models, onReport() {} }, context);
  let h = await open(); let time = '2026-10-13T08:00:00.000Z';
  const conversationId = randomUUID(); let granted = ['read']; let policyError: string | null = null; let free = 4;
  let crash: 'before' | 'inside' | 'after' | null = null; let beforeAdmission: (() => Promise<void>) | null = null;
  const admissions: OccurrenceAdmission[] = [];
  const tasks: RoutineTaskPort = {
    async capacity() { return { free }; },
    async reconcile(id) { return (await h.snapshot(Tasks, context))?.rows.find(r => r.occurrenceId === id)?.summary ?? null; },
    async reserve(input) {
      admissions.push(structuredClone(input));
      if (beforeAdmission) { const f = beforeAdmission; beforeAdmission = null; await f(); }
      if (crash === 'before') { crash = null; throw new Error('synthetic crash before B'); }
      const result = await h.commit(async tx => {
        const rows = (await tx.doc(Tasks)).rows;
        const old = rows.find(r => r.occurrenceId === input.occurrence.occurrenceId);
        if (old) { assert.equal(old.hash, input.payloadHash); return old.summary; }
        if (rows.filter(r => ['queued', 'running', 'needs_attention'].includes(r.summary.status) && !r.summary.attentionClosedAt).length >= 4) throw new RoutineError('capacity');
        if (policyError) throw new RoutineError(policyError as 'provider_unavailable');
        await service.verifyAndBind(tx, input);
        if (crash === 'inside') { crash = null; throw new Error('synthetic rollback after authority'); }
        const native = await tx.createConversation({ ownership: { kind: 'ownerless' } });
        const summary = TaskSummarySchema.parse({ taskId: input.input.taskId, conversationId: input.input.conversationId, requestId: input.input.requestId,
          preview: input.input.content.slice(0, 240), status: 'queued', cancelRequested: false, reason: 'none', resultId: null, archived: false, attentionClosedAt: null, retryOf: null, createdAt: time, settledAt: null, execution: null });
        rows.push({ occurrenceId: input.occurrence.occurrenceId, hash: input.payloadHash, summary, nativeId: native.id }); return summary;
      }, context);
      if (crash === 'after') { crash = null; throw new Error('synthetic ACK lost'); }
      return result;
    },
  };
  const bind = () => createRoutineService({ harness: h, tasks, coordinate: f => f(), ceiling: async (_tx, p) => {
    if (p.conversationId !== conversationId) throw new RoutineError('not_found');
    return { tools: granted, identities: granted.map(g => `exact:${g}`) };
  } }, { now: () => time });
  let service = bind();
  const propose = (overrides: Partial<Parameters<typeof service.propose>[0]> = {}) => service.propose({ proposalId: randomUUID(), routineId: randomUUID(), expectedRevision: 0, conversationId,
    title: 'Synthetic routine', content: 'Read synthetic data', capabilities: [], budget: DEFAULT_EXECUTION_BUDGET, schedule: { kind: 'daily', zone: 'UTC', time: '09:00' }, ...overrides });
  const confirm = (p: RoutineProposal) => service.confirm({ proposalId: p.proposalId, expectedRevision: p.expectedRevision, digest: p.digest });
  return {
    get h() { return h; }, get service() { return service; }, conversationId, admissions, propose, confirm,
    set time(t: string) { time = t; }, get time() { return time; }, set free(n: number) { free = n; }, set grants(g: string[]) { granted = g; }, set policy(e: string | null) { policyError = e; }, set crash(c: typeof crash) { crash = c; }, set before(f: typeof beforeAdmission) { beforeAdmission = f; },
    async tick(t: string) { time = t; await service.reconcile(time); },
    async rows() { return (await h.snapshot(Tasks, context))?.rows ?? []; },
    async occurrences(id: string) { return (await service.occurrences({ routineId: id, limit: 32 })).items; },
    async settle() { await h.commit(async tx => { for (const r of (await tx.doc(Tasks)).rows) { r.summary.status = 'failed'; r.summary.reason = 'native_failed'; } }, context); },
    async restart() { await h.close(context); h = await open(); service = bind(); },
    async close() { await h.close(context); await rm(dir, { recursive: true, force: true }); },
  };
}
test('empty reads never commit; proposal exact recovery, origin/input/revision/expiry and owner-only confirmation', async () => {
  const f = await fixture(); try {
    let commits = 0; const unsub = f.h.subscribeCommits(() => { commits++; });
    assert.equal(await hasRoutineHistory(f.h), false);
    assert.deepEqual(await f.service.pendingProposals({ limit: 16 }), { items: [], next: null });
    assert.equal(await f.service.proposal(randomUUID()), null); await f.service.reconcile(f.time); assert.equal(commits, 0); unsub();
    await assert.rejects(f.propose({ conversationId: randomUUID() }), { code: 'not_found' }); assert.equal(await hasRoutineHistory(f.h), false);
    await assert.rejects(f.propose({ content: ' ' }), { code: 'invalid_input' });
    const p = await f.propose(); assert.equal(await hasRoutineHistory(f.h), true);
    await f.service.reconcile('2026-10-13T09:00:00.000Z'); assert.equal((await f.rows()).length, 0);
    await f.restart(); assert.deepEqual((await f.service.proposal(p.proposalId))?.proposal, p);
    assert.equal((await f.service.pendingProposals({ limit: 16 })).items[0]!.proposalId, p.proposalId);
    await assert.rejects(f.service.confirm({ proposalId: p.proposalId, expectedRevision: 0, digest: 'f'.repeat(64) }), { code: 'conflict' });
    f.time = p.expiresAt; await assert.rejects(f.confirm(p), { code: 'proposal_expired' });
    const q = await f.propose({ routineId: p.routineId }); const r = await f.confirm(q);
    f.time = '2026-10-14T00:00:00.000Z'; assert.deepEqual(await f.confirm(q), r);
    await assert.rejects(f.propose({ routineId: r.routineId, expectedRevision: 0 }), { code: 'conflict' });
    const changed = await f.propose({ routineId: r.routineId, expectedRevision: 1, content: 'Changed' });
    const newer = await f.propose({ routineId: r.routineId, expectedRevision: 1, content: 'Newer' });
    await assert.rejects(f.confirm(changed), { code: 'conflict' }); await f.confirm(newer);
    assert.equal((await f.service.proposal(changed.proposalId))?.state, 'superseded');
    await assert.rejects(f.service.runNow({ routineId: randomUUID(), expectedRevision: 1, requestId: randomUUID() }), { code: 'not_found' });
    assert.equal((await f.rows()).length, 0);
  } finally { await f.close(); }
});
for (const crash of ['before', 'inside', 'after'] as const) test(`durable reservation / B ${crash} crash / reopen / duplicate wake preserves one native task identity`, async () => {
  const f = await fixture(); try {
    const r = await f.confirm(await f.propose()); f.crash = crash;
    await assert.rejects(f.tick('2026-10-13T09:00:00.000Z'), { code: 'runtime_unavailable' });
    const reserved = (await f.occurrences(r.routineId))[0]!; assert.ok(reserved);
    const first = f.admissions[0]!;
    await f.restart(); await f.tick('2026-10-13T09:00:30.000Z');
    await Promise.all([f.service.reconcile(f.time), f.service.reconcile(f.time)]);
    const rows = await f.rows(); assert.equal(rows.length, 1); assert.equal(rows[0]!.summary.taskId, first.input.taskId); assert.equal(rows[0]!.summary.requestId, first.input.requestId);
    assert.equal((await f.occurrences(r.routineId)).length, 1);
    assert.equal((await f.occurrences(r.routineId))[0]!.status, 'admitted');
    assert.ok(f.admissions.every(a => a.payloadHash === first.payloadHash && a.input.taskId === first.input.taskId));
    await f.tick('2026-10-12T08:00:00.000Z'); assert.equal((await f.rows()).length, 1);
  } finally { await f.close(); }
});
test('latest only / inclusive grace / expired once / gap missed / unresolved does not build a task backlog', async () => {
  const f = await fixture(); try {
    const r = await f.confirm(await f.propose()); await f.tick('2026-10-16T10:00:00.000Z');
    assert.equal((await f.rows()).length, 1); assert.equal((await f.occurrences(r.routineId)).length, 2);
    const aggregate = await f.h.snapshot(Documents, `occurrence/${(await f.occurrences(r.routineId))[0]!.occurrenceId}`, context);
    assert.equal(JSON.parse(aggregate!.json!).count, 3); assert.match(JSON.parse(aggregate!.json!).lastKey, /2026-10-15/);
    await f.tick('2026-10-17T09:00:00.000Z'); assert.equal((await f.rows()).length, 1);
    assert.equal((await f.occurrences(r.routineId)).at(-1)!.reason, 'capacity');
    const once = await f.confirm(await f.propose({ schedule: { kind: 'once', zone: 'UTC', at: '2026-10-17T10:00:00.000Z' } }));
    await f.tick('2026-10-17T11:00:00.001Z'); assert.equal((await f.service.routine(once.routineId))!.status, 'ended'); assert.equal((await f.occurrences(once.routineId))[0]!.reason, 'expired');
  } finally { await f.close(); }
});
test('bounded 30s retries, provider/connection/permission refusals, no automatic widening, grace release', async () => {
  const f = await fixture(); try {
    const r = await f.confirm(await f.propose()); f.free = 0;
    await f.tick('2026-10-13T09:00:00.000Z'); assert.equal((await f.occurrences(r.routineId))[0]!.reason, 'capacity');
    await f.tick('2026-10-13T09:00:29.999Z'); assert.equal(f.admissions.length, 0);
    f.free = 4; f.policy = 'provider_unavailable'; await f.tick('2026-10-13T09:00:30.000Z'); assert.equal((await f.occurrences(r.routineId))[0]!.reason, 'provider_unavailable');
    f.policy = 'connection_required'; await f.tick('2026-10-13T09:01:00.000Z'); assert.equal((await f.occurrences(r.routineId))[0]!.reason, 'connection_required');
    f.policy = null; f.grants = []; await f.tick('2026-10-13T09:01:30.000Z'); assert.equal((await f.occurrences(r.routineId))[0]!.reason, 'policy_denied');
    f.grants = ['read', 'new-tool']; await f.tick('2026-10-13T10:00:00.000Z'); assert.deepEqual(f.admissions.at(-1)!.ceiling.tools, ['read']); assert.equal((await f.rows()).length, 1);
    await f.settle(); await f.tick('2026-10-13T10:00:30.000Z'); assert.equal((await f.occurrences(r.routineId))[0]!.status, 'settled');
    f.free = 0; await f.tick('2026-10-14T09:00:00.000Z'); await f.tick('2026-10-14T10:00:00.001Z'); assert.equal((await f.occurrences(r.routineId)).at(-1)!.status, 'missed');
  } finally { await f.close(); }
});
test('pause wins B race; paused run-now retry identity, later pause cancels; resume skips interval; edit invalidates reservation', async () => {
  const f = await fixture(); try {
    let r = await f.confirm(await f.propose());
    // Simulate an independently composed owner service committing while B is about to reserve.
    const owner = createRoutineService({ harness: f.h, tasks: { capacity: async () => ({ free: 4 }), reserve: async () => { throw new Error(); }, reconcile: async () => null }, coordinate: fn => fn(), ceiling: async () => ({ tools: ['read'], identities: ['exact:read'] }) }, { now: () => f.time });
    f.before = async () => { r = await owner.pause({ routineId: r.routineId, expectedRevision: 1, requestId: randomUUID() }); };
    await f.tick('2026-10-13T09:00:00.000Z'); assert.equal((await f.rows()).length, 0); assert.equal((await f.occurrences(r.routineId))[0]!.reason, 'paused');
    const control = { routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() };
    const run = await f.service.runNow(control); assert.deepEqual(await f.service.runNow(control), run);
    await assert.rejects(f.service.runNow({ ...control, requestId: randomUUID() }), { code: 'capacity' });
    await f.service.pause({ ...control, requestId: randomUUID() }); assert.equal((await f.occurrences(r.routineId)).at(-1)!.reason, 'paused');
    await f.tick('2026-10-16T10:00:00.000Z'); r = (await f.service.routine(r.routineId))!;
    const resumed = await f.service.resume({ routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() }); assert.equal(resumed.nextAt, '2026-10-17T09:00:00.000Z');
    f.free = 0; await f.tick('2026-10-17T09:00:00.000Z');
    const p = await f.propose({ routineId: r.routineId, expectedRevision: resumed.revision, content: 'Changed instructions' }); await f.confirm(p);
    f.free = 4; await f.tick('2026-10-17T09:01:00.000Z'); assert.equal((await f.rows()).length, 0); assert.equal((await f.occurrences(r.routineId)).at(-1)!.reason, 'superseded');
  } finally { await f.close(); }
});
test('admission wins edit race: original payload is immutable, current dispatch ceiling remains B responsibility', async () => {
  const f = await fixture(); try {
    const r = await f.confirm(await f.propose()); await f.tick('2026-10-13T09:00:00.000Z');
    const p = await f.propose({ routineId: r.routineId, expectedRevision: 1, content: 'Changed after admission' }); await f.confirm(p);
    assert.equal(f.admissions[0]!.input.content, 'Read synthetic data'); await f.tick('2026-10-14T09:00:00.000Z'); assert.equal((await f.rows()).length, 1);
    await f.settle(); await f.tick('2026-10-14T09:00:30.000Z');
    assert.equal((await f.occurrences(r.routineId))[0]!.status, 'settled');
  } finally { await f.close(); }
});
test('authenticated paging / empty filtered pages / durable facts / no listener / corrupt store fail closed', async () => {
  const f = await fixture(); try {
    for (let i = 0; i < 34; i++) { const p = await f.propose(); await f.confirm(p); }
    const p1 = await f.service.routines({ limit: 16 }); assert.equal(p1.items.length, 16); assert.ok(p1.next);
    const empty = await f.service.pendingProposals({ limit: 16 }); assert.equal(empty.items.length, 0); assert.ok(empty.next);
    await assert.rejects(f.service.pendingProposals({ limit: 16, cursor: p1.next! }), { code: 'cursor_invalid' });
    await assert.rejects(f.service.routines({ limit: 16, cursor: `${p1.next}x` }), { code: 'cursor_invalid' });
    await f.restart(); assert.equal((await f.service.routines({ limit: 32, cursor: p1.next! })).items.length, 18);
    let after = 0; const ids: string[] = []; do { const p = await f.service.events({ source: 'routines', after, limit: 32 }); ids.push(...p.items.map(e => e.eventId)); after = p.through; if (!p.more) break; } while (true);
    assert.equal(ids.length, 68); assert.equal(new Set(ids).size, 68);
    f.time = '2026-10-13T08:15:00.000Z'; await assert.rejects(f.service.routines({ limit: 16, cursor: p1.next! }), { code: 'cursor_expired' });
    await f.h.commit(async tx => { (await tx.doc(Manifest)).active.push(randomUUID()); }, context);
    await assert.rejects(f.tick('2026-10-13T09:00:00.000Z'), { code: 'corrupt_store' });
    await f.h.commit(async tx => { (await tx.doc(Manifest)).version = 2 as 1; }, context);
    await assert.rejects(hasRoutineHistory(f.h), { code: 'corrupt_store' });
  } finally { await f.close(); }
});
test('A reservation rollback is atomic with watermark, catalog, event and privacy state', async () => {
  const f = await fixture(); try {
    const r = await f.confirm(await f.propose());
    const before = await f.h.snapshot(Manifest, context);
    await f.h.commit(async tx => { (await tx.doc(Manifest)).events = Number.MAX_SAFE_INTEGER; }, context);
    await assert.rejects(f.tick('2026-10-13T09:00:00.000Z'), { code: 'capacity' });
    assert.equal((await f.occurrences(r.routineId)).length, 0); assert.equal((await f.rows()).length, 0);
    const unchanged = await f.h.snapshot(Documents, `routine/${r.routineId}`, context); assert.equal(JSON.parse(unchanged!.json!).floor, '2026-10-13T08:00:00.000Z');
    await f.h.commit(async tx => { (await tx.doc(Manifest)).events = before!.events; }, context);
    await f.restart(); await f.tick('2026-10-13T09:00:00.000Z'); assert.equal((await f.rows()).length, 1);
  } finally { await f.close(); }
});
test('all four real synthetic B slots / fair rotation / attention holds slot / same run-now does not consume once cadence', async () => {
  const f = await fixture(); try {
    const routines = []; for (let i = 0; i < 6; i++) routines.push(await f.confirm(await f.propose()));
    await f.tick('2026-10-13T09:00:00.000Z'); assert.equal((await f.rows()).length, 4);
    for (const r of routines.slice(4)) assert.equal((await f.occurrences(r.routineId))[0]!.reason, 'capacity');
    await f.h.commit(async tx => { for (const r of (await tx.doc(Tasks)).rows) r.summary.status = 'needs_attention'; }, context);
    await f.restart(); await f.tick('2026-10-13T09:00:30.000Z'); assert.equal((await f.rows()).length, 4);
    await f.h.commit(async tx => { for (const r of (await tx.doc(Tasks)).rows) r.summary.attentionClosedAt = f.time; }, context);
    await f.tick('2026-10-13T09:01:00.000Z'); assert.equal((await f.rows()).length, 6);
    await f.settle(); await f.tick('2026-10-13T09:01:30.000Z');
    const once = await f.confirm(await f.propose({ schedule: { kind: 'once', at: '2026-10-13T10:00:00.000Z', zone: 'UTC' } }));
    const paused = await f.service.pause({ routineId: once.routineId, expectedRevision: 1, requestId: randomUUID() });
    const c = { routineId: once.routineId, expectedRevision: paused.revision, requestId: randomUUID() }; const o = await f.service.runNow(c);
    await f.tick('2026-10-13T09:02:00.000Z'); assert.equal((await f.occurrences(once.routineId))[0]!.status, 'admitted');
    await f.settle(); await f.tick('2026-10-13T09:02:30.000Z'); assert.equal((await f.service.routine(once.routineId))!.status, 'paused');
    await f.restart(); assert.deepEqual(await f.service.runNow(c), o);
    const resumed = await f.service.resume({ routineId: once.routineId, expectedRevision: paused.revision, requestId: randomUUID() });
    assert.equal(resumed.nextAt, '2026-10-13T10:00:00.000Z'); await f.tick('2026-10-13T10:00:00.000Z');
    assert.equal((await f.occurrences(once.routineId)).length, 2); await f.settle(); await f.tick('2026-10-13T10:00:30.000Z'); assert.equal((await f.service.routine(once.routineId))!.status, 'ended');
  } finally { await f.close(); }
});
test('persisted gap and fold fixtures create no shifted or repeated executions', async () => {
  const f = await fixture(); try {
    f.time = '2026-03-07T12:00:00.000Z';
    const gap = await f.confirm(await f.propose({ schedule: { kind: 'daily', time: '02:30', zone: 'America/New_York' } }));
    await f.tick('2026-03-08T08:00:00.000Z'); assert.equal((await f.occurrences(gap.routineId))[0]!.reason, 'dst_gap'); assert.equal((await f.rows()).length, 0);
    f.time = '2026-10-31T12:00:00.000Z';
    const fold = await f.confirm(await f.propose({ schedule: { kind: 'daily', time: '01:30', zone: 'America/New_York' } }));
    await f.tick('2026-11-01T05:30:00.000Z'); await f.restart(); await f.tick('2026-11-01T06:30:00.000Z');
    const slots = await f.occurrences(fold.routineId); assert.equal(slots.length, 1); assert.equal(slots[0]!.scheduledAt, '2026-11-01T05:30:00.000Z');
  } finally { await f.close(); }
});
test('changed payload, cross-origin admission, missing/corrupt mapping and forbidden tools fail closed', async () => {
  const f = await fixture(); try {
    const r = await f.confirm(await f.propose()); f.crash = 'before'; await assert.rejects(f.tick('2026-10-13T09:00:00.000Z'));
    const a = f.admissions[0]!;
    await assert.rejects(f.h.commit(tx => f.service.verifyAndBind(tx, { ...a, input: { ...a.input, conversationId: randomUUID() } }), context), { code: 'conflict' });
    await assert.rejects(f.h.commit(tx => f.service.verifyAndBind(tx, { ...a, payloadHash: 'f'.repeat(64) }), context), { code: 'conflict' });
    await f.h.commit(async tx => { await put(tx, `occurrence/${a.occurrence.occurrenceId}`, { invalid: true }); }, context);
    await assert.rejects(f.tick('2026-10-13T09:00:30.000Z'), { code: 'corrupt_store' });
    assert.equal((await f.rows()).length, 0);
    f.grants = ['propose_routine']; await assert.rejects(f.propose(), { code: 'policy_denied' });
    await assert.rejects(f.propose({ ...({ extra: true } as {}) }), { code: 'invalid_input' });
    assert.equal((await f.service.routine(r.routineId))!.revision, 1);
  } finally { await f.close(); }
});
test('64 pending/live caps, same-input proposal retries, changed request conflicts, no silent eviction', async () => {
  const f = await fixture(); try {
    const proposals = []; for (let i = 0; i < 64; i++) proposals.push(await f.propose());
    await assert.rejects(f.propose(), { code: 'capacity' });
    const p = proposals[0]!; const { digest, expiresAt, ...original } = p;
    assert.deepEqual(await f.service.propose(original), p);
    await assert.rejects(f.service.propose({ ...original, content: 'changed retry' }), { code: 'conflict' });
    for (const proposal of proposals) await f.confirm(proposal);
    const extra = await f.propose(); await assert.rejects(f.confirm(extra), { code: 'capacity' });
    const r = (await f.service.routine(p.routineId))!;
    const c = { routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() };
    const paused = await f.service.pause(c); assert.deepEqual(await f.service.pause(c), paused);
    await assert.rejects(f.service.end(c), { code: 'conflict' });
    await f.service.end({ routineId: r.routineId, expectedRevision: paused.revision, requestId: randomUUID() });
    await f.confirm(extra); assert.equal((await f.service.proposal(p.proposalId))!.state, 'confirmed');
  } finally { await f.close(); }
});
test('once skipped while paused ends on resume; run-now vs due races retain one unresolved identity', async () => {
  const f = await fixture(); try {
    const once = await f.confirm(await f.propose({ schedule: { kind: 'once', at: '2026-10-13T09:00:00.000Z', zone: 'UTC' } }));
    const paused = await f.service.pause({ routineId: once.routineId, expectedRevision: 1, requestId: randomUUID() });
    await f.tick('2026-10-14T10:00:00.000Z');
    const ended = await f.service.resume({ routineId: once.routineId, expectedRevision: paused.revision, requestId: randomUUID() }); assert.equal(ended.status, 'ended');
    assert.equal((await f.occurrences(once.routineId))[0]!.reason, 'paused'); assert.equal((await f.rows()).length, 0);
    const r = await f.confirm(await f.propose()); f.time = '2026-10-15T09:00:00.000Z';
    await Promise.all([f.service.runNow({ routineId: r.routineId, expectedRevision: 1, requestId: randomUUID() }), f.service.reconcile(f.time)]);
    assert.equal((await f.rows()).length, 1); assert.equal((await f.occurrences(r.routineId)).filter(o => ['reserved', 'blocked', 'admitted'].includes(o.status)).length, 1);
  } finally { await f.close(); }
});
test('121 bounded evaluations include the 60-minute boundary; +1ms releases reservation, never a burst', async () => {
  const f = await fixture(); try {
    const r = await f.confirm(await f.propose()); f.free = 0;
    const base = Date.parse('2026-10-13T09:00:00.000Z');
    for (let i = 0; i <= 120; i++) await f.tick(new Date(base + i * 30000).toISOString());
    const o = (await f.occurrences(r.routineId))[0]!;
    const raw = await f.h.snapshot(Documents, `occurrence/${o.occurrenceId}`, context); assert.equal(JSON.parse(raw!.json!).evaluations, 121); assert.equal(o.status, 'blocked');
    await f.tick('2026-10-13T10:00:00.001Z'); assert.equal((await f.occurrences(r.routineId))[0]!.status, 'missed'); assert.equal((await f.rows()).length, 0);
  } finally { await f.close(); }
});
test('lost ACK past grace reconciles admitted task; missing B mapping never produces replacement; changed reserved time is corrupt', async () => {
  const f = await fixture(); try {
    const r = await f.confirm(await f.propose()); f.crash = 'after'; await assert.rejects(f.tick('2026-10-13T09:00:00.000Z'));
    await f.restart(); await f.tick('2026-10-13T11:00:00.000Z'); assert.equal((await f.rows()).length, 1); assert.equal((await f.occurrences(r.routineId))[0]!.status, 'admitted');
    await f.h.commit(async tx => { (await tx.doc(Tasks)).rows = []; }, context);
    await assert.rejects(f.tick('2026-10-13T11:01:00.000Z'), { code: 'corrupt_store' }); assert.equal(f.admissions.length, 1);
    const id = (await f.occurrences(r.routineId))[0]!.occurrenceId;
    await f.h.commit(async tx => { const doc = await tx.doc(Documents, `occurrence/${id}`, null); const o = JSON.parse(doc.json!); o.view.scheduledAt = '2026-10-13T10:00:00.000Z'; doc.json = JSON.stringify(o); }, context);
    await assert.rejects(f.occurrences(r.routineId), { code: 'corrupt_store' });
  } finally { await f.close(); }
});
test('rollback after a paused run-now reservation waits instead of expiring or admitting a future slot', async () => {
  const f = await fixture(); try {
    const r = await f.confirm(await f.propose()); const paused = await f.service.pause({ routineId: r.routineId, expectedRevision: 1, requestId: randomUUID() });
    f.time = '2026-10-13T09:00:00.000Z'; await f.service.runNow({ routineId: r.routineId, expectedRevision: paused.revision, requestId: randomUUID() });
    await f.restart(); await f.tick('2026-10-13T08:30:00.000Z'); assert.equal((await f.occurrences(r.routineId))[0]!.status, 'reserved'); assert.equal((await f.rows()).length, 0);
    await f.tick('2026-10-13T09:00:00.000Z'); assert.equal((await f.rows()).length, 1);
  } finally { await f.close(); }
});

test('active-only scans >64 retained real routines with exact position bounds, current lifecycle, high-water and reopen', async t => {
  const f = await fixture();
  try {
    let commits = 0; const unsubscribe = f.h.subscribeCommits(() => { commits++; });
    assert.deepEqual(await f.service.routinesFiltered({}), { items: [], next: null });
    assert.deepEqual(await f.service.routinesFiltered({ activeOnly: true }), { items: [], next: null });
    assert.equal(commits, 0); assert.equal(await hasRoutineHistory(f.h), false); unsubscribe();
    const saved = [];
    for (let i = 0; i < 70; i++) {
      let r = await f.confirm(await f.propose({ title: `Retained ${i}`, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-17T09:00:00.000Z' } }));
      if (i < 66) r = await f.service.end({ routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() });
      else if (i === 66) r = await f.service.pause({ routineId: r.routineId, expectedRevision: r.revision, requestId: randomUUID() });
      saved.push(r);
    }
    const snapshot = f.h.snapshot.bind(f.h); const reads: string[] = [];
    // Capture every overload: Parameters<typeof snapshot> selects only the last
    // Task-family overload, which cannot describe these Session-family reads.
    const spy = t.mock.method(f.h, 'snapshot', ((...args: unknown[]) => {
      if (args[0] === Documents) reads.push(String(args[1]));
      return Reflect.apply(snapshot, f.h, args);
    }) as typeof f.h.snapshot);
    for (const limit of [1, 16, 32]) {
      reads.length = 0;
      const p = await f.service.routinesFiltered({ activeOnly: true, limit });
      assert.deepEqual(p.items, []); assert.ok(p.next);
      assert.equal(reads.filter(k => k.startsWith('routine/')).length, limit);
      assert.equal(reads.filter(k => k.startsWith('catalog/routines/')).length, 1);
      assert.ok(reads.every(k => k.startsWith('routine/') || k.startsWith('catalog/routines/')));
    }
    const first = await f.service.routinesFiltered({ activeOnly: true, limit: 32 });
    const second = await f.service.routinesFiltered({ activeOnly: true, limit: 32, cursor: first.next! });
    assert.deepEqual(second.items, []); assert.ok(second.next);
    const legacy = await f.service.routines({ limit: 32 }); assert.deepEqual(legacy.items, saved.slice(0, 32));
    const appended = await f.confirm(await f.propose({ title: 'After traversal high-water' }));
    const paused = await f.service.pause({ routineId: saved[67]!.routineId, expectedRevision: 1, requestId: randomUUID() });
    reads.length = 0;
    const tail = await f.service.routinesFiltered({ activeOnly: true, limit: 32, cursor: second.next! });
    assert.deepEqual(tail.items.map(r => r.routineId), saved.slice(68).map(r => r.routineId)); assert.equal(tail.next, null);
    assert.equal(reads.filter(k => k.startsWith('routine/')).length, 6);
    assert.equal(tail.items.some(r => r.routineId === appended.routineId), false);
    // A fresh traversal reads current status while an existing cursor keeps its membership high-water.
    await f.service.resume({ routineId: paused.routineId, expectedRevision: paused.revision, requestId: randomUUID() });
    const all = []; let cursor: string | undefined;
    do { const p: import('@wivyn/accord').PublicPage<import('@wivyn/accord').Routine> = await f.service.routinesFiltered({ limit: 32, ...(cursor ? { cursor } : {}) }); all.push(...p.items); cursor = p.next ?? undefined; } while (cursor);
    assert.equal(all.length, 71); assert.deepEqual(all.map(r => r.routineId), [...saved.map(r => r.routineId), appended.routineId]);
    const before = await f.service.routine(saved[67]!.routineId); assert.equal(before!.revision, 3);
    spy.mock.restore(); await f.restart();
    assert.deepEqual(await f.service.routine(saved[67]!.routineId), before);
    const recovered = await f.service.routinesFiltered({ activeOnly: true, limit: 32, cursor: second.next! });
    assert.deepEqual(recovered.items.map(r => r.routineId), saved.slice(67).map(r => r.routineId)); assert.equal(recovered.next, null);
    const fresh = []; let refreshedCursor: string | undefined;
    do {
      const p: import('@wivyn/accord').PublicPage<import('@wivyn/accord').Routine> = await f.service.routinesFiltered({ activeOnly: true, limit: 16, ...(refreshedCursor ? { cursor: refreshedCursor } : {}) });
      fresh.push(...p.items); refreshedCursor = p.next ?? undefined;
    } while (refreshedCursor);
    assert.deepEqual(fresh.map(r => r.routineId), [...saved.slice(67).map(r => r.routineId), appended.routineId]);

    assert.equal(f.admissions.length, 0); assert.equal((await f.rows()).length, 0);
  } finally { await f.close(); }
});

test('filtered routine cursor binds filter/store/protocol/signature/expiry and preserves proposal/occurrence cursors', async () => {
  const f = await fixture(), other = await fixture();
  try {
    for (const store of [f, other]) for (let i = 0; i < 3; i++) await store.confirm(await store.propose());
    const filtered = await f.service.routinesFiltered({ limit: 1, activeOnly: true });
    const unfiltered = await f.service.routinesFiltered({ limit: 1 });
    const legacy = await f.service.routines({ limit: 1 });
    const proposals = await f.service.pendingProposals({ limit: 1 }); assert.deepEqual(proposals.items, []); assert.ok(proposals.next);
    for (const cursor of [legacy.next!, proposals.next!, filtered.next! + 'x', unfiltered.next!]) await assert.rejects(f.service.routinesFiltered({ activeOnly: true, cursor }), { code: 'cursor_invalid' });
    await assert.rejects(other.service.routinesFiltered({ activeOnly: true, cursor: filtered.next! }), { code: 'cursor_invalid' });
    const key = (await f.h.snapshot(Manifest, context))!.key;
    const original = JSON.parse(Buffer.from(filtered.next!.split('.')[0]!, 'base64url').toString());
    for (const change of [{ high: 999 }, { position: 999 }, { position: -1 }, { store: 'other' }, { version: 1 }]) {
      const body = Buffer.from(JSON.stringify({ ...original, ...change })).toString('base64url');
      const token = `${body}.${createHmac('sha256', key).update(body).digest('base64url')}`;
      await assert.rejects(f.service.routinesFiltered({ activeOnly: true, cursor: token }), { code: 'cursor_invalid' });
    }

    for (const cursor of [filtered.next!, unfiltered.next!]) {
      await assert.rejects(f.service.routines({ cursor }), { code: 'cursor_invalid' });
      await assert.rejects(f.service.pendingProposals({ limit: 1, cursor }), { code: 'cursor_invalid' });
    }
    assert.equal((await f.service.routines({ cursor: legacy.next! })).items.length, 2);
    assert.equal((await f.service.pendingProposals({ limit: 1, cursor: proposals.next! })).items.length, 0);
    const r = filtered.items[0]!;
    await f.service.runNow({ routineId: r.routineId, expectedRevision: 1, requestId: randomUUID() });
    await f.service.pause({ routineId: r.routineId, expectedRevision: 1, requestId: randomUUID() });
    await f.service.runNow({ routineId: r.routineId, expectedRevision: 2, requestId: randomUUID() });
    const runs = await f.service.occurrences({ routineId: r.routineId, limit: 1 }); assert.ok(runs.next);
    await assert.rejects(f.service.routinesFiltered({ cursor: runs.next! }), { code: 'cursor_invalid' });
    await assert.rejects(f.service.occurrences({ routineId: r.routineId, limit: 1, cursor: filtered.next! }), { code: 'cursor_invalid' });
    assert.equal((await f.service.occurrences({ routineId: r.routineId, limit: 1, cursor: runs.next! })).items.length, 1);
    f.time = '2026-10-13T08:15:00.000Z';
    await assert.rejects(f.service.routinesFiltered({ activeOnly: true, cursor: filtered.next! }), { code: 'cursor_expired' });
    await assert.rejects(f.service.routines({ cursor: legacy.next! }), { code: 'cursor_expired' });
    // Persisted corruption is preserved, never fabricated as an empty filtered success.
    await f.h.commit(tx => put(tx, `routine/${r.routineId}`, { invalid: true }), context);
    await assert.rejects(f.service.routinesFiltered({ activeOnly: true }), { code: 'corrupt_store' });
    assert.equal((await f.h.snapshot(Documents, `routine/${r.routineId}`, context))!.json, '{"invalid":true}');
    await f.h.commit(async tx => { (await tx.doc(Manifest)).version = 2 as 1; }, context);
    await assert.rejects(f.service.routinesFiltered({}), { code: 'corrupt_store' });
  } finally { await f.close(); await other.close(); }
});


test('fresh stores reject known-empty-key filtered cursors without commits or private markers', async () => {
  const stores = [await fixture(), await fixture()];
  try {
    for (const f of stores) {
      let commits = 0; const unsubscribe = f.h.subscribeCommits(() => { commits++; });
      try {
        for (const activeOnly of [false, true]) {
          const body = Buffer.from(JSON.stringify({ version: 2, store: 'routines-filtered', filter: 'routines', activeOnly, high: 0, position: 0, expires: Date.parse('2099-10-17T00:00:00.000Z') })).toString('base64url');
          const cursor = `${body}.${createHmac('sha256', '').update(body).digest('base64url')}`;
          await assert.rejects(f.service.routinesFiltered({ activeOnly, cursor }), { code: 'cursor_invalid' });
          assert.deepEqual(await f.service.routinesFiltered({ activeOnly }), { items: [], next: null });
        }
        assert.equal(commits, 0); assert.equal(await hasRoutineHistory(f.h), false);
        assert.equal(await f.h.snapshot(Manifest, context), undefined);
      } finally { unsubscribe(); }
    }
  } finally { for (const f of stores) await f.close(); }
});

test('expired first-time review: exact deadline, marker-free inspection, immutable retry, fresh UUID authority and concurrent-confirmation conflict survive reopen', async () => {
  const f = await fixture(); try {
    const input = { proposalId: randomUUID(), routineId: randomUUID(), schedule: { kind: 'once' as const, zone: 'UTC', at: f.time } };
    const original = await f.propose(input);
    f.time = new Date(Date.parse(original.expiresAt) - 1).toISOString();
    assert.equal((await f.service.proposal(original.proposalId))!.state, 'pending');
    f.time = original.expiresAt;
    const before = await f.h.snapshot(Manifest, context); let commits = 0; const unsub = f.h.subscribeCommits(() => { commits++; });
    assert.deepEqual(await f.service.proposal(original.proposalId), { proposal: original, state: 'expired' });
    assert.equal(await f.service.routine(original.routineId), null);
    assert.deepEqual((await f.service.pendingProposals({ limit: 32 })).items, []);
    assert.equal(commits, 0); unsub(); assert.deepEqual(await f.h.snapshot(Manifest, context), before);
    assert.deepEqual(await f.propose(input), original); await assert.rejects(f.confirm(original), { code: 'proposal_expired' });
    await f.restart(); assert.deepEqual((await f.service.proposal(original.proposalId))!.proposal, original);
    const replacement = await f.propose({ ...input, proposalId: randomUUID(), content: 'Edited definition', schedule: { kind: 'once', zone: 'Asia/Shanghai', at: '2099-01-01T00:00:00.000Z' } });
    assert.notEqual(replacement.proposalId, original.proposalId); assert.notEqual(replacement.digest, original.digest);
    assert.equal(Date.parse(replacement.expiresAt) - Date.parse(f.time), 900000); assert.equal(await f.service.routine(original.routineId), null);
    f.grants = []; await assert.rejects(f.confirm(replacement), { code: 'policy_denied' }); assert.equal(await f.service.routine(original.routineId), null);
    f.grants = ['read']; const confirmed = await f.confirm(replacement);
    await assert.rejects(f.propose({ ...input, proposalId: randomUUID() }), { code: 'conflict' });
    await assert.rejects(f.confirm(original), { code: 'proposal_expired' });
    await f.restart(); assert.deepEqual(await f.service.routine(original.routineId), confirmed);
    assert.deepEqual((await f.service.proposal(original.proposalId))!.proposal, original);
    assert.equal((await f.rows()).length, 0);
  } finally { await f.close(); }
});
