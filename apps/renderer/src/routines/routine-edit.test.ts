import assert from 'node:assert/strict';
import test from 'node:test';
import type { Routine } from '@wivyn/contracts';
import { RoutineProposalSchema } from '@wivyn/contracts';
import {
  createEditSubmit, draftOf, editProblem, onceAt, renamedChoices, sameCapability, scheduleOf, staleCapabilities, wallInZone,
  type CapabilitySelection, type EditSubmitDraft,
} from './routine-edit';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const nextId = (() => { let n = 100; return () => uuid(++n); })();

const WEB: CapabilitySelection = { id: uuid(11), label: 'Web 访问' };
const FILES: CapabilitySelection = { id: uuid(12), label: '读取工作区文件' };

const makeRoutine = (): Routine => ({
  routineId: uuid(1), revision: 3, status: 'active', conversationId: uuid(21),
  title: '每日阅读摘要', content: '每天早上整理前一天保存的文章。',
  schedule: { kind: 'daily', zone: 'Asia/Shanghai', time: '08:00' },
  capabilities: [WEB], budget: { modelRequests: 8, toolCalls: 16, durationMs: 600_000 },
  confirmedAt: '2026-10-20T00:00:00.000Z', nextAt: null,
});

const draftOfRoutine = (over: Partial<EditSubmitDraft> = {}): EditSubmitDraft => ({
  attempt: 'attempt-1', routineId: uuid(1), expectedRevision: 3,
  definition: {
    conversationId: uuid(21), title: '每日阅读摘要', content: '每天早上整理前一天保存的文章。',
    schedule: { kind: 'daily', zone: 'Asia/Shanghai', time: '08:00' },
    capabilities: [WEB], budget: { modelRequests: 8, toolCalls: 16, durationMs: 600_000 },
  },
  ...over,
});

type Step = 'ok' | 'lost' | 'conflict' | 'capacity' | 'mismatch' | 'expired';

/** A fake Engine: echoes the proposal, can lose replies, misbehave or refuse, and records what arrived. */
function setup(script: { propose?: Step[]; lookup?: Step[] } = {}) {
  const seen: { propose: unknown[]; lookup: string[] } = { propose: [], lookup: [] };
  const sent = (n: number) => seen.propose[n] as { proposalId: string; title: string; expectedRevision: number };
  let saved: ReturnType<typeof RoutineProposalSchema.parse> | null = null;
  const client = {
    async propose(input: Record<string, unknown>) {
      seen.propose.push(structuredClone(input));
      const step = script.propose?.shift() ?? 'ok';
      if (step === 'lost') throw new Error('runtime_unavailable');
      if (step === 'conflict') throw new Error('conflict');
      if (step === 'capacity') throw new Error('capacity');
      saved = RoutineProposalSchema.parse({ ...input, ...(step === 'mismatch' ? { title: '被别处改过的标题' } : {}), digest: 'd'.repeat(64), expiresAt: '2026-10-23T16:00:00.000Z' });
      return saved;
    },
    async proposal({ proposalId }: { proposalId: string }) {
      seen.lookup.push(proposalId);
      const step = script.lookup?.shift() ?? 'ok';
      if (step === 'lost') throw new Error('runtime_unavailable');
      if (step === 'expired') return { state: 'expired' as const, proposal: saved! };
      return { state: 'pending' as const, proposal: saved! };
    },
  };
  return { seen, sent, submit: createEditSubmit(() => client, nextId) };
}

test('a lost reply keeps the frozen proposal: the retry is byte-identical, never a new id', async () => {
  const { seen, submit } = setup({ propose: ['lost', 'lost'] });
  assert.equal((await submit.submit(draftOfRoutine())).kind, 'lost');
  // Even a definition that changed meanwhile cannot reach the Engine while the attempt is unresolved.
  assert.equal((await submit.submit(draftOfRoutine({ definition: { ...draftOfRoutine().definition, title: '改过的名字' } }))).kind, 'lost');
  assert.equal(seen.propose.length, 2);
  assert.deepEqual(seen.propose[1], seen.propose[0]);
  assert.match(JSON.stringify(seen.propose[0]), /每日阅读摘要/);
});

test('the frozen input is deeply immutable, so a late edit cannot leak into an outstanding attempt', async () => {
  const held: unknown[] = [];
  const client = { async propose(input: object) { held.push(input); throw new Error('runtime_unavailable'); }, async proposal() { throw new Error('runtime_unavailable'); } };
  const submit = createEditSubmit(() => client, nextId);
  await submit.submit(draftOfRoutine());
  const input = held[0] as { schedule: object; capabilities: object };
  assert.ok(Object.isFrozen(input) && Object.isFrozen(input.schedule) && Object.isFrozen(input.capabilities));
});

test('a confirmed attempt is settled: the next submit draws a fresh id with the new content', async () => {
  const { sent, submit } = setup({ propose: ['ok', 'ok'], lookup: ['ok', 'ok'] });
  const first = await submit.submit(draftOfRoutine());
  assert.equal(first.kind, 'confirmed');
  const second = await submit.submit(draftOfRoutine({
    attempt: 'attempt-2', expectedRevision: 4,
    definition: { ...draftOfRoutine().definition, title: '改过的名字' },
  }));
  assert.equal(second.kind, 'confirmed');
  assert.notEqual(sent(0).proposalId, sent(1).proposalId);
  assert.equal(sent(1).title, '改过的名字');
  assert.equal(sent(1).expectedRevision, 4);
});

test('a definite conflict ends the attempt and frees the id: re-aiming draws a fresh proposal', async () => {
  const { sent, submit } = setup({ propose: ['conflict', 'ok'], lookup: ['ok'] });
  assert.equal((await submit.submit(draftOfRoutine())).kind, 'conflict');
  assert.equal((await submit.submit(draftOfRoutine({ expectedRevision: 4 }))).kind, 'confirmed');
  assert.notEqual(sent(0).proposalId, sent(1).proposalId);
});

test('a refusal saved nothing and frees the id', async () => {
  const { sent, submit } = setup({ propose: ['capacity', 'ok'], lookup: ['ok'] });
  assert.equal((await submit.submit(draftOfRoutine())).kind, 'refused');
  assert.equal((await submit.submit(draftOfRoutine())).kind, 'confirmed');
  assert.notEqual(sent(0).proposalId, sent(1).proposalId);
});

test('a lost lookup after a saved proposal retries propose with the identical input and converges', async () => {
  const { seen, submit } = setup({ propose: ['ok', 'ok'], lookup: ['lost', 'ok'] });
  assert.equal((await submit.submit(draftOfRoutine())).kind, 'lost');
  assert.equal((await submit.submit(draftOfRoutine())).kind, 'confirmed');
  assert.deepEqual(seen.propose[1], seen.propose[0]);
  assert.equal(seen.lookup[0], seen.lookup[1]);
});

test('a reply that does not match what was sent counts as lost and keeps the frozen input', async () => {
  const { seen, submit } = setup({ propose: ['mismatch', 'mismatch'] });
  assert.equal((await submit.submit(draftOfRoutine())).kind, 'lost');
  assert.equal((await submit.submit(draftOfRoutine())).kind, 'lost');
  assert.deepEqual(seen.propose[1], seen.propose[0]);
  assert.equal(seen.lookup.length, 0);
});

test('a proposal view that is no longer pending counts as lost', async () => {
  const { submit } = setup({ propose: ['ok'], lookup: ['expired'] });
  assert.equal((await submit.submit(draftOfRoutine())).kind, 'lost');
});

// --- schedule ----------------------------------------------------------------

test('once converts the wall-clock moment in the plan zone to a UTC instant', () => {
  assert.equal(onceAt('2026-10-25', '08:00', 'Asia/Shanghai'), '2026-10-25T00:00:00.000Z');
  assert.deepEqual(wallInZone(Date.parse('2026-10-25T00:00:00.000Z'), 'Asia/Shanghai'), { date: '2026-10-25', time: '08:00' });
});

test('a moment inside a DST gap does not exist and a fold takes the earlier instant', () => {
  // New Zealand starts DST on 2026-09-27 at 02:00 and ends it on 2027-04-04 at 03:00.
  assert.equal(onceAt('2026-09-27', '02:30', 'Pacific/Auckland'), null);
  assert.equal(onceAt('2027-04-04', '02:30', 'Pacific/Auckland'), '2027-04-03T13:30:00.000Z');
});

test('scheduleOf reports which field is wrong', () => {
  const base = { kind: 'daily' as const, zone: 'Asia/Shanghai', time: '08:00', date: '', weekdays: [1] };
  assert.deepEqual(scheduleOf(base), { ok: true, schedule: { kind: 'daily', zone: 'Asia/Shanghai', time: '08:00' } });
  assert.deepEqual(scheduleOf({ ...base, kind: 'weekly', weekdays: [] }), { ok: false, reason: 'weekdays' });
  assert.deepEqual(scheduleOf({ ...base, zone: '本地时间' }), { ok: false, reason: 'zone' });
  assert.deepEqual(scheduleOf({ ...base, kind: 'once', date: '2026-02-30', time: '08:00' }), { ok: false, reason: 'date' });
  assert.deepEqual(scheduleOf({ ...base, kind: 'once', date: '2026-09-27', time: '02:30', zone: 'Pacific/Auckland' }), { ok: false, reason: 'gap' });
  assert.deepEqual(scheduleOf({ ...base, kind: 'once', date: '2026-10-25', time: '08:00' }),
    { ok: true, schedule: { kind: 'once', zone: 'Asia/Shanghai', at: '2026-10-25T00:00:00.000Z' } });
});

test('draftOf keeps the saved plan verbatim and prefills the once moment in its own zone', () => {
  const saved = { ...makeRoutine(), schedule: { kind: 'once' as const, zone: 'Asia/Tokyo', at: '2026-10-25T00:00:00.000Z' } };
  const draft = draftOf(saved, 'attempt-9');
  assert.deepEqual(draft.schedule, { kind: 'once', zone: 'Asia/Tokyo', time: '09:00', date: '2026-10-25', weekdays: [1, 2, 3, 4, 5] });
  assert.deepEqual(draft.capabilities, saved.capabilities);
  assert.notEqual(draft.capabilities, saved.capabilities);
});

// --- capabilities ------------------------------------------------------------

test('a renamed capability is stale, never auto-checked, and blocks its new name until removed', () => {
  const offered = [{ id: WEB.id, label: 'Web 访问（新）' }];
  const selected = [WEB];
  assert.deepEqual(staleCapabilities(offered, selected), [WEB]);
  assert.deepEqual(renamedChoices(offered, selected), [{ id: WEB.id, label: 'Web 访问（新）' }]);
  assert.ok(!sameCapability(WEB, offered[0]!));
});

test('an unchanged capability stays checked and nothing is stale', () => {
  const offered = [WEB, FILES];
  assert.deepEqual(staleCapabilities(offered, [WEB]), []);
  assert.deepEqual(renamedChoices(offered, [WEB]), []);
});

// --- the gate ----------------------------------------------------------------

test('editProblem passes a valid draft and blocks an unready or stale capability pick', () => {
  const draft = draftOf(makeRoutine(), 'attempt-3');
  assert.equal(editProblem(draft, { ready: true, available: [WEB] }), null);
  assert.match(editProblem(draft, { ready: false, available: [] })!, /还没有读到/);
  const stale = { ...draft, capabilities: [FILES] };
  assert.match(editProblem(stale, { ready: true, available: [WEB] })!, /移除/);
});

test('editProblem guards the plain fields', () => {
  const draft = draftOf(makeRoutine(), 'attempt-3');
  assert.match(editProblem({ ...draft, title: ' ' }, { ready: true, available: [WEB] })!, /名字/);
  assert.match(editProblem({ ...draft, content: '' }, { ready: true, available: [WEB] })!, /定期/);
  assert.match(editProblem({ ...draft, modelRequests: 0 }, { ready: true, available: [WEB] })!, /额度/);
  assert.match(editProblem({ ...draft, schedule: { ...draft.schedule, time: '25:00' } }, { ready: true, available: [WEB] })!, /时间/);
});
