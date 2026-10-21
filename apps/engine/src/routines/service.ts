import { isDeepStrictEqual } from 'node:util';
import { RunNowInputSchema, RunNowComparisonSchema } from '@wivyn/contracts';
import { TaskRecords, TaskIdentities, TaskManifestDoc, RecordSchema, ManifestSchema as TaskManifestSchema } from '../tasks/storage.js';
import { BindingDoc } from '../tasks/service.js';
import { z } from 'zod';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import type { Tx, ConversationId } from '@earendil-works/pi-durable';
import { OccurrenceGetInputSchema, RoutineFilteredInputSchema, RoutineDefinitionSchema, RoutineDecisionSchema, RoutineControlSchema, PublicTimeSchema, RoutineSchema, OccurrenceSchema, RoutineProposalSummarySchema, TaskSummarySchema } from '@wivyn/contracts';
import type { Routine, RoutineProposal, Occurrence, ProactiveClient, ProactiveRequest } from '@wivyn/contracts';
import type { RoutineModule, RoutineModulePorts, OccurrenceAuthorityPort, OccurrenceAdmission, PermissionCeiling, DurableEvent } from '../proactive-contracts/ports.js';
import { due, next } from './calendar.js';
import { Documents, Manifest, readManifest, manifestSchema, proposalRow, routineRow, occurrenceRow, receiptRow, eventSchema, ceilingSchema, checked, parse, fail, safeError, hash, identity, increment, read, get, put, append, page } from './storage.js';

type R = z.infer<typeof routineRow>;
type O = z.infer<typeof occurrenceRow>;
type M = z.infer<typeof manifestSchema>;
type Propose = Extract<ProactiveRequest, { operation: 'routine_propose' }>['input'];
const proposeSchema = RoutineDefinitionSchema.extend({ proposalId: z.uuid(), routineId: z.uuid(), expectedRevision: z.number().int().nonnegative().safe() });
type Control = 'pause' | 'resume' | 'end';
const iso = (n: number) => new Date(n).toISOString();
const ms = (s: string) => Date.parse(s);
const unresolved = (o: O) => ['reserved', 'blocked', 'admitted'].includes(o.view.status);
const view = (r: R): Routine => RoutineSchema.parse(r.view);
const occurrence = (o: O): Occurrence => OccurrenceSchema.parse(o.view);
const subset = (a: PermissionCeiling, b: PermissionCeiling) => a.tools.every(t => b.tools.includes(t)) && a.identities.every(t => b.identities.includes(t));
const definition = (p: RoutineProposal | Routine) => RoutineDefinitionSchema.parse(Object.fromEntries(Object.keys(RoutineDefinitionSchema.shape).map(k => [k, p[k as keyof typeof p]])));
export type RoutineService = RoutineModule & OccurrenceAuthorityPort & Pick<ProactiveClient, 'propose' | 'confirm' | 'pause' | 'resume' | 'end' | 'runNow' | 'routines' | 'routinesFiltered'> & {
  compareRunNow(input: import('@wivyn/contracts').RunNowInput): Promise<import('@wivyn/contracts').RunNowComparison>;
  occurrence(input: import('@wivyn/contracts').OccurrenceGetInput): Promise<import('@wivyn/contracts').OccurrenceGetValue>;
  events(input: { source: 'routines' | 'tasks'; after: number; limit: number }): Promise<{ items: DurableEvent[]; through: number; more: boolean }>;
};
/** Owner methods are Engine-private. A tool receives ONLY propose, never this object. */
export function createRoutineService(ports: RoutineModulePorts, options: { now?: () => string; registeredRead?: (id: string) => Promise<boolean> } = {}): RoutineService {
  const h = ports.harness;
  const now = () => parse(PublicTimeSchema, options.now?.() ?? new Date().toISOString());
  let queue = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = queue.then(fn).catch(e => { throw safeError(e); }); queue = p.then(() => {}, () => {}); return p;
  }
  const commit = <T>(fn: (tx: Tx, m: M) => Promise<T>) => ports.coordinate(() => h.commit(async tx => {
    const m = await tx.doc(Manifest); checked(manifestSchema, m); const result = await fn(tx, m); checked(manifestSchema, m); return result;
  }, context));
  const manifest = () => readManifest(h);
  const row = async (id: string) => read(h, `routine/${parse(z.uuid(), id)}`, routineRow);
  async function authority(tx: Tx, p: RoutineProposal, ceiling?: PermissionCeiling) {
    const current = parse(ceilingSchema, await ports.ceiling(tx, p), 'policy_denied');
    if (current.tools.some(t => /memory|skill|routine|propose_plan/i.test(t))) fail('policy_denied');
    if (ceiling && !subset(ceiling, current)) fail('policy_denied');
    return ceiling ?? current;
  }
  async function event(tx: Tx, m: M, r: { routineId: string; conversationId: string }, transition: string, at: string, proposalId?: string, taskId: string | null = null) {
    m.events = increment(m.events);
    const e: DurableEvent = { eventId: identity('event', `${r.routineId}/${transition}/${m.events}`), sequence: m.events, conversationId: r.conversationId, at,
      target: proposalId ? { kind: 'routine_proposal', proposalId } : { kind: 'routine', routineId: r.routineId }, taskId, routineId: r.routineId };
    const offset = (m.events - 1) % 32;
    const key = `events/${Math.floor((m.events - 1) / 32)}`;
    const entries = offset ? await get(tx, key, z.array(eventSchema).min(1).max(32)) : [];
    if (entries.length !== offset) fail('corrupt_store');
    entries.push(checked(eventSchema, e)); await put(tx, key, entries);
  }
  async function saveRoutine(tx: Tx, r: R) { checked(routineRow, r); await put(tx, `routine/${r.view.routineId}`, r); }
  async function saveOccurrence(tx: Tx, o: O) { checked(occurrenceRow, o); await put(tx, `occurrence/${o.view.occurrenceId}`, o); }
  async function transition(tx: Tx, m: M, r: R, o: O, status: O['view']['status'], reason: O['view']['reason'], at: string) {
    if (o.view.status === status && o.view.reason === reason) return;
    o.view.status = status; o.view.reason = reason;
    await saveOccurrence(tx, o); await event(tx, m, r.view, `${o.view.occurrenceId}/${status}/${reason}`, at, undefined, o.view.taskId);
  }
  async function reserve(tx: Tx, m: M, r: R, key: string, at: string, kind: Occurrence['kind'], observed: string, missed?: { reason: Occurrence['reason']; firstKey: string; lastKey: string; count: number }): Promise<O> {
    const id = identity('occurrence', key);
    // The watermark/receipt and reservation share a commit. Existing key reuse is never overwritten.
    const existing = await tx.doc(Documents, `occurrence/${id}`, null);
    if (existing.json !== null) fail('conflict');
    const input = { taskId: identity('task', key), requestId: identity('request', key), conversationId: r.view.conversationId, content: r.view.content };
    const o: O = { view: { occurrenceId: id, routineId: r.view.routineId, revision: r.view.revision, kind, scheduledAt: at, taskId: null, status: missed ? 'missed' : 'reserved', reason: missed?.reason ?? 'none' },
      key, input, schedule: r.view.schedule, ceiling: r.ceiling, budget: r.view.budget, payloadHash: hash({ key, input, ceiling: r.ceiling, budget: r.view.budget, schedule: r.view.schedule, scheduledAt: at, kind }), evaluations: 0, lastAttempt: null,
      firstKey: missed?.firstKey ?? key, lastKey: missed?.lastKey ?? key, count: missed?.count ?? 1 };
    await append(tx, `occurrences/${r.view.routineId}`, r.occurrences, id); r.occurrences = increment(r.occurrences);
    if (!missed) r.unresolved = id;
    await saveOccurrence(tx, o); await event(tx, m, r.view, `${id}/${o.view.status}/${o.view.reason}`, observed);
    return o;
  }
  async function cancelPending(tx: Tx, m: M, r: R, reason: 'paused' | 'superseded', at: string) {
    if (!r.unresolved) return;
    const o = await get(tx, `occurrence/${r.unresolved}`, occurrenceRow);
    if (o.view.status !== 'admitted') { await transition(tx, m, r, o, 'missed', reason, at); r.unresolved = null; }
  }
  async function clearProposal(tx: Tx, m: M, routineId: string) {
    for (const id of [...m.pending]) {
      const p = await get(tx, `proposal/${id}`, proposalRow);
      if (p.preview.routineId === routineId) { p.disposition = 'superseded'; await put(tx, `proposal/${id}`, p); m.pending = m.pending.filter(v => v !== id); }
    }
  }
  async function finishOnce(tx: Tx, m: M, r: R, o: O, at: string) {
    if (r.view.schedule.kind === 'once' && o.view.kind === 'scheduled' && r.preview.expectedRevision < o.view.revision && !unresolved(o)) {
      r.view.status = 'ended'; r.view.nextAt = null; if (!r.unresolved) m.active = m.active.filter(id => id !== r.view.routineId);
      await event(tx, m, r.view, `ended/${r.view.revision}`, at);
    }
  }
  async function attempt(id: string, at: string) {
    let o = await read(h, `occurrence/${id}`, occurrenceRow) ?? fail('corrupt_store');
    // Always reconcile first, even outside grace: an ambiguous B commit may already own the task.
    const task = await ports.tasks.reconcile(id);
    if (task) {
      const t = parse(TaskSummarySchema, task, 'corrupt_store');
      if (t.taskId !== o.input.taskId || t.requestId !== o.input.requestId || t.conversationId !== o.input.conversationId) fail('corrupt_store');
      await commit(async (tx, m) => {
        const current = await get(tx, `occurrence/${id}`, occurrenceRow); const r = await get(tx, `routine/${current.view.routineId}`, routineRow);
        if (current.view.status !== 'admitted' || current.view.taskId !== t.taskId) fail('corrupt_store');
        if (['completed', 'failed', 'cancelled'].includes(t.status) || (t.status === 'needs_attention' && t.attentionClosedAt !== null)) {
          await transition(tx, m, r, current, 'settled', 'none', at); if (r.unresolved === id) r.unresolved = null; await finishOnce(tx, m, r, current, at); if (r.view.status === 'ended' && !r.unresolved) m.active = m.active.filter(v => v !== r.view.routineId); await saveRoutine(tx, r);
        }
      }); return;
    }
    if (!unresolved(o)) return;
    if (o.view.status === 'admitted') fail('corrupt_store');
    if (ms(at) < ms(o.view.scheduledAt)) return;
    let input: OccurrenceAdmission | null = null;
    await commit(async (tx, m) => {
      o = await get(tx, `occurrence/${id}`, occurrenceRow); const r = await get(tx, `routine/${o.view.routineId}`, routineRow);
      if (ms(at) > ms(o.view.scheduledAt) + 3_600_000) {
        await transition(tx, m, r, o, 'missed', 'expired', at); r.unresolved = null; await finishOnce(tx, m, r, o, at); await saveRoutine(tx, r); return;
      }
      if (o.evaluations >= 121 || (o.lastAttempt && ms(at) - ms(o.lastAttempt) < 30_000)) return;
      o.lastAttempt = at; o.evaluations++; await saveOccurrence(tx, o);
      input = { input: o.input, occurrence: occurrence(o), ceiling: o.ceiling, budget: o.budget, payloadHash: o.payloadHash };
    });
    if (!input) return;
    try {
      // B rechecks capacity and calls verifyAndBind inside its SAME admission Tx.
      if ((await ports.tasks.capacity()).free <= 0) fail('capacity');
      await ports.tasks.reserve(input);
    } catch (e) {
      const error = safeError(e);
      if (!['capacity', 'provider_unavailable', 'connection_required', 'policy_denied', 'deadline_exceeded'].includes(error.code)) throw error;
      await commit(async (tx, m) => {
        const current = await get(tx, `occurrence/${id}`, occurrenceRow);
        if (current.view.status !== 'reserved' && current.view.status !== 'blocked') return;
        const r = await get(tx, `routine/${current.view.routineId}`, routineRow);
        if (error.code === 'deadline_exceeded') {
          await transition(tx, m, r, current, 'missed', 'expired', at); r.unresolved = null; await finishOnce(tx, m, r, current, at); await saveRoutine(tx, r);
        } else await transition(tx, m, r, current, 'blocked', error.code as 'capacity', at);
      });
    }
  }
  const service: RoutineService = {
    compareRunNow(raw) { return serial(async () => {
      const input = parse(RunNowInputSchema, raw);
      if (!options.registeredRead || !await options.registeredRead(input.conversationId)) fail('not_found');
      const r = await row(input.routineId) ?? fail('not_found');
      if (r.view.conversationId !== input.conversationId) fail('not_found');
      const { conversationId: _source, ...control } = input;
      const key = [input.routineId, input.expectedRevision, input.requestId].join('/');
      const occurrenceId = identity('occurrence', key), taskId = identity('task', key), requestId = identity('request', key);
      const receipt = await read(h, 'control/' + input.requestId, receiptRow);
      const o = await read(h, 'occurrence/' + occurrenceId, occurrenceRow);
      const m = await manifest();
      if (!m || r.view.revision < input.expectedRevision || m.routines === 0 || r.view.status !== 'ended' && !m.active.includes(input.routineId)) fail('corrupt_store');
      // Permanent B associations only: no task refresh, reconciliation or handle lookup.
      const ids = await Promise.all(['task/' + taskId, 'request/' + input.conversationId + '/' + requestId, 'occurrence/' + occurrenceId].map(async k => {
        const doc = await h.snapshot(TaskIdentities, k, context);
        return doc === undefined ? null : checked(z.strictObject({ taskId: z.uuid() }), doc).taskId;
      }));
      const saved = await h.snapshot(TaskRecords, taskId, context);
      const task = saved === undefined ? null : checked(z.strictObject({ value: RecordSchema }), saved).value;
      // Absent task records need manifest evidence that no stale active slot survived.
      // Only an absent document proves absence; a present null/malformed manifest is corrupt.
      const taskManifest = task ? undefined : await h.snapshot(TaskManifestDoc, context);
      const activeTask = taskManifest === undefined ? false : checked(TaskManifestSchema, taskManifest).active.includes(taskId);
      if (!receipt && !o) {
        if (r.unresolved === occurrenceId || ids.some(id => id !== null) || task || activeTask || r.occurrences === 0 && r.unresolved !== null) fail('corrupt_store');
        return { input, disposition: 'absent' };
      }
      if (!receipt || !o) fail('conflict');
      if (!o.view.taskId && activeTask || receipt.hash !== hash({ operation: 'run_now', input: control })) fail('corrupt_store');
      const proof = parse(RunNowComparisonSchema, { input, disposition: 'accepted', acknowledgement: receipt.result }, 'corrupt_store');
      if (proof.disposition !== 'accepted') fail('corrupt_store');
      const ack = proof.acknowledgement;
      if (o.firstKey !== key || o.lastKey !== key || o.count !== 1 || unresolved(o) && r.unresolved !== occurrenceId || !unresolved(o) && r.unresolved === occurrenceId || o.key !== key || o.view.kind !== 'run_now' || o.view.occurrenceId !== ack.occurrenceId || ack.occurrenceId !== occurrenceId || o.view.scheduledAt !== ack.scheduledAt || o.input.conversationId !== input.conversationId || o.view.revision !== input.expectedRevision || r.occurrences === 0) fail('corrupt_store');
      if (o.view.taskId) {
        if (!task || ids.some(id => id !== taskId) || task.row.taskId !== taskId || task.row.requestId !== requestId || task.row.conversationId !== input.conversationId || task.row.content !== o.input.content || task.routineId !== input.routineId || task.occurrenceId !== occurrenceId || task.admissionHash !== o.payloadHash || !task.occurrence || task.occurrence.occurrenceId !== occurrenceId || task.occurrence.scheduledAt !== ack.scheduledAt || task.occurrence.revision !== input.expectedRevision || task.occurrence.kind !== 'run_now' || task.occurrence.routineId !== input.routineId || !isDeepStrictEqual(task.lifecycle.execution?.limit, o.budget) || !isDeepStrictEqual(task.row.tools, o.ceiling.tools) || !isDeepStrictEqual(task.row.permissions, o.ceiling.identities)) fail('corrupt_store');
        const binding = await h.snapshot(BindingDoc, task.row.nativeId as ConversationId, context);
        if (!binding || !isDeepStrictEqual(binding.binding, { taskId, requestId, conversationId: input.conversationId, content: o.input.content })) fail('corrupt_store');
      } else if (task || ids.some(id => id !== null)) fail('corrupt_store');
      return proof;
    }); },

    occurrence(raw) { return serial(async () => {
      const input = parse(OccurrenceGetInputSchema, raw);
      if (!options.registeredRead || !await options.registeredRead(input.conversationId)) fail('not_found');
      const r = await row(input.routineId);
      const o = await read(h, `occurrence/${input.occurrenceId}`, occurrenceRow);
      if (!r || !o) fail('not_found');
      // A present row with contradictory frozen provenance is corruption, not absence.
      if (o.input.conversationId !== r.view.conversationId && o.view.routineId === r.view.routineId) fail('corrupt_store');
      if (r.view.conversationId !== input.conversationId || o.view.routineId !== input.routineId || o.input.conversationId !== input.conversationId) fail('not_found');
      return { conversationId: input.conversationId, occurrence: occurrence(o) };
    }); },
    propose(raw: Propose) { return serial(async () => {
      const input = parse(proposeSchema, raw); const old = await read(h, `proposal/${input.proposalId}`, proposalRow);
      if (old) { if (old.inputHash !== hash(input)) fail('conflict'); return old.preview; }
      const routineExists = await row(input.routineId);
      return commit(async (tx, m) => {
        const at = now(); const r = routineExists ? await get(tx, `routine/${input.routineId}`, routineRow) : null;
        if (r ? r.view.revision !== input.expectedRevision || r.view.status === 'ended' || r.view.conversationId !== input.conversationId : input.expectedRevision !== 0) fail('conflict');
        for (const id of [...m.pending]) { const p = await get(tx, `proposal/${id}`, proposalRow); if (p.preview.expiresAt <= at) m.pending = m.pending.filter(v => v !== id); }
        await clearProposal(tx, m, input.routineId); if (m.pending.length >= 64) fail('capacity');
        const { expectedRevision, proposalId, routineId, ...def } = input;
        const p: RoutineProposal = { ...def, expectedRevision, proposalId, routineId, digest: '0'.repeat(64), expiresAt: iso(ms(at) + 900_000) };
        const ceiling = await authority(tx, p); p.digest = hash({ ...p, ceiling });
        await put(tx, `proposal/${proposalId}`, { preview: p, ceiling, inputHash: hash(input), disposition: 'pending', result: null });
        await append(tx, 'proposals', m.proposals, proposalId); m.proposals = increment(m.proposals); m.pending.push(proposalId);
        await event(tx, m, p, `proposal/${proposalId}`, at, proposalId); return p;
      });
    }); },
    confirm(raw) { return serial(async () => {
      const input = parse(RoutineDecisionSchema, raw);
      const preview = await read(h, `proposal/${input.proposalId}`, proposalRow) ?? fail('not_found');
      const routineExists = await row(preview.preview.routineId);
      return commit(async (tx, m) => {
        const p = await get(tx, `proposal/${input.proposalId}`, proposalRow); const at = now();
        if (p.preview.digest !== input.digest || p.preview.expectedRevision !== input.expectedRevision) fail('conflict');
        if (p.disposition === 'confirmed') return p.result ?? fail('corrupt_store');
        if (p.disposition !== 'pending') fail('conflict'); if (p.preview.expiresAt <= at) fail('proposal_expired');
        const old = routineExists ? await get(tx, `routine/${p.preview.routineId}`, routineRow) : null;
        if (old ? old.view.revision !== input.expectedRevision || old.view.status === 'ended' : input.expectedRevision !== 0) fail('conflict');
        await authority(tx, p.preview, p.ceiling);
        if (!old && m.active.length >= 64) fail('capacity');
        if (old) await cancelPending(tx, m, old, 'superseded', at);
        const revision = increment(input.expectedRevision);
        const floor = p.preview.schedule.kind === 'once' ? iso(Math.min(ms(at), ms(p.preview.schedule.at) - 1)) : at;
        const r: R = { view: { ...definition(p.preview), routineId: p.preview.routineId, revision, status: 'active', confirmedAt: at, nextAt: next(p.preview.schedule, floor) },
          preview: p.preview, ceiling: p.ceiling, floor, unresolved: old?.unresolved ?? null, occurrences: old?.occurrences ?? 0 };
        if (!old) { await append(tx, 'routines', m.routines, r.view.routineId); m.routines = increment(m.routines); m.active.push(r.view.routineId); }
        await saveRoutine(tx, r); p.disposition = 'confirmed'; p.result = view(r); await put(tx, `proposal/${input.proposalId}`, p); m.pending = m.pending.filter(id => id !== input.proposalId);
        await event(tx, m, r.view, `confirmed/${revision}`, at); return view(r);
      });
    }); },
    pause: raw => control('pause', raw), resume: raw => control('resume', raw), end: raw => control('end', raw),
    runNow(raw) { return serial(async () => {
      const input = parse(RoutineControlSchema, raw); const receiptKey = `control/${input.requestId}`; const fingerprint = hash({ operation: 'run_now', input });
      const old = await read(h, receiptKey, receiptRow); if (old) { if (old.hash !== fingerprint) fail('conflict'); return parse(OccurrenceSchema, old.result, 'corrupt_store'); }
      if (!await row(input.routineId)) fail('not_found');
      return commit(async (tx, m) => {
        const r = await get(tx, `routine/${input.routineId}`, routineRow); if (r.view.revision !== input.expectedRevision || r.view.status === 'ended') fail('conflict'); if (r.unresolved) fail('capacity');
        const at = now(); const o = await reserve(tx, m, r, `${input.routineId}/${r.view.revision}/${input.requestId}`, at, 'run_now', at);
        await saveRoutine(tx, r); await put(tx, receiptKey, { hash: fingerprint, result: occurrence(o) }); return occurrence(o);
      });
    }); },
    async routine(id) { const r = await row(id); return r ? view(r) : null; },
    async proposal(id) {
      const p = await read(h, `proposal/${parse(z.uuid(), id)}`, proposalRow); return p ? { proposal: p.preview, state: p.disposition === 'pending' && p.preview.expiresAt <= now() ? 'expired' : p.disposition } : null;
    },
    async pendingProposals(input) {
      const m = await manifest();
      return page(h, 'proposals', m?.proposals ?? 0, m?.key ?? '', ms(now()), input, async id => {
        const p = await service.proposal(id) ?? fail('corrupt_store'); if (p.state !== 'pending') return null;
        const { proposalId, routineId, conversationId, title, expectedRevision, expiresAt } = p.proposal;
        return RoutineProposalSummarySchema.parse({ proposalId, routineId, conversationId, title, expectedRevision, expiresAt });
      });
    },
    async routinesFiltered(raw) {
      const input = parse(RoutineFilteredInputSchema, raw); const m = await manifest();
      if (!m && input.cursor !== undefined) fail('cursor_invalid');
      return page(h, 'routines', m?.routines ?? 0, m?.key ?? '', ms(now()), input, async id => {
        const r = await row(id) ?? fail('corrupt_store');
        return !input.activeOnly || r.view.status === 'active' ? view(r) : null;
      }, { activeOnly: input.activeOnly });
    },
    async routines(input) { const m = await manifest(); return page(h, 'routines', m?.routines ?? 0, m?.key ?? '', ms(now()), { ...input, limit: input.limit ?? 16 }, async id => (await row(id))?.view ?? fail('corrupt_store')); },
    async occurrences(input) {
      const r = await row(input.routineId); if (!r) fail('not_found'); const m = await manifest() ?? fail('corrupt_store');
      return page(h, `occurrences/${input.routineId}`, r.occurrences, m.key, ms(now()), input, async id => { const o = await read(h, `occurrence/${id}`, occurrenceRow) ?? fail('corrupt_store'); if (o.view.routineId !== input.routineId) fail('corrupt_store'); return occurrence(o); });
    },
    async events(input) {
      if (input.source !== 'routines' || !Number.isSafeInteger(input.after) || input.after < 0 || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 32) fail('invalid_input');
      const m = await manifest(); const high = m?.events ?? 0; if (input.after > high) fail('invalid_input'); const items: DurableEvent[] = [];
      let through = input.after;
      let entries: DurableEvent[] = []; let loaded = -1;
      for (; through < Math.min(high, input.after + input.limit);) {
        through++; const number = Math.floor((through - 1) / 32);
        if (loaded !== number) { entries = await read(h, `events/${number}`, z.array(eventSchema).min(1).max(32)) ?? fail('corrupt_store'); loaded = number; }
        const e = entries[(through - 1) % 32] ?? fail('corrupt_store'); if (e.sequence !== through) fail('corrupt_store'); items.push(e);
      }
      return { items, through, more: through < high };
    },
    async verifyAndBind(tx, input) {
      const o = await get(tx, `occurrence/${parse(z.uuid(), input.occurrence.occurrenceId)}`, occurrenceRow); const r = await get(tx, `routine/${o.view.routineId}`, routineRow);
      const expected = { input: o.input, occurrence: occurrence(o), ceiling: o.ceiling, budget: o.budget, payloadHash: o.payloadHash };
      const immutable = (a: OccurrenceAdmission) => ({ ...a, occurrence: { ...a.occurrence, status: 'reserved', reason: 'none', taskId: null } });
      if (hash(immutable(expected)) !== hash(immutable(input))) fail('conflict');
      if (!['reserved', 'blocked'].includes(o.view.status) || r.unresolved !== o.view.occurrenceId || r.view.revision !== o.view.revision || r.view.status === 'ended' || (r.view.status === 'paused' && o.view.kind !== 'run_now')) fail('policy_denied');
      const at = now(); if (ms(at) < ms(o.view.scheduledAt)) fail('runtime_unavailable');
      if (ms(at) > ms(o.view.scheduledAt) + 3_600_000) fail('deadline_exceeded');
      await authority(tx, r.preview, o.ceiling);
      const m = await tx.doc(Manifest); checked(manifestSchema, m);
      o.view.taskId = o.input.taskId; await transition(tx, m, r, o, 'admitted', 'none', at);
    },
    reconcile(observed) { return serial(async () => {
      parse(PublicTimeSchema, observed); const initial = await manifest(); if (!initial || !initial.active.length) return;
      const start = initial.rotation % initial.active.length;
      const ids = [...initial.active.slice(start), ...initial.active.slice(0, start)];
      for (const id of ids) {
        const existing = await row(id) ?? fail('corrupt_store'); const at = iso(Math.max(ms(observed), ms(existing.floor)));
        if (existing.unresolved) await attempt(existing.unresolved, at);
        let candidate: string | null = null;
        await commit(async (tx, m) => {
          const r = await get(tx, `routine/${id}`, routineRow); if (r.view.status !== 'active') { candidate = r.unresolved; return; }
          const slots = due(r.view.schedule, r.floor, at); r.floor = at;
          if (slots) {
            const key = `${id}/${r.view.revision}/${slots.latest.key}`;
            if (slots.count > 1) await reserve(tx, m, r, `${key}/missed-range`, slots.latest.at, 'scheduled', at, { reason: 'expired', firstKey: slots.first.key, lastKey: slots.previous!.key, count: slots.count - 1 });
            const missed = r.unresolved ? 'capacity' : slots.latest.gap ? 'dst_gap' : ms(at) - ms(slots.latest.at) > 3_600_000 ? 'expired' : null;
            const o = await reserve(tx, m, r, key, slots.latest.at, 'scheduled', at, missed ? { reason: missed, firstKey: slots.latest.key, lastKey: slots.latest.key, count: 1 } : undefined);
            if (missed) await finishOnce(tx, m, r, o, at);
          }
          r.view.nextAt = r.view.status === 'active' ? next(r.view.schedule, at) : null; candidate = r.unresolved; await saveRoutine(tx, r);
        });
        if (candidate && candidate !== existing.unresolved) await attempt(candidate, at);
      }
      await commit(async (_tx, m) => { m.rotation = increment(m.rotation); });
    }); },
  };
  function control(operation: Control, raw: Parameters<ProactiveClient['pause']>[0]) { return serial(async () => {
    const input = parse(RoutineControlSchema, raw); const fingerprint = hash({ operation, input }); const key = `control/${input.requestId}`;
    const old = await read(h, key, receiptRow); if (old) { if (old.hash !== fingerprint) fail('conflict'); return parse(RoutineSchema, old.result, 'corrupt_store'); }
    if (!await row(input.routineId)) fail('not_found');
    return commit(async (tx, m) => {
      const r = await get(tx, `routine/${input.routineId}`, routineRow); if (r.view.revision !== input.expectedRevision || r.view.status === 'ended') fail('conflict');
      const at = now(); if (operation !== 'resume') await cancelPending(tx, m, r, 'paused', at); else if (r.view.status !== 'paused') fail('conflict');
      r.view.revision = increment(r.view.revision); r.view.status = operation === 'pause' ? 'paused' : operation === 'end' ? 'ended' : 'active';
      r.floor = iso(Math.max(ms(at), ms(r.floor))); r.view.nextAt = operation === 'resume' ? next(r.view.schedule, r.floor) : null;
      if (operation === 'resume' && r.view.schedule.kind === 'once' && r.view.schedule.at <= r.floor) {
        const key = `${r.view.routineId}/${r.view.revision}/${r.view.schedule.at}`;
        const o = await reserve(tx, m, r, key, r.view.schedule.at, 'scheduled', at, { reason: 'paused', firstKey: r.view.schedule.at, lastKey: r.view.schedule.at, count: 1 });
        await finishOnce(tx, m, r, o, at);
      }
      await clearProposal(tx, m, input.routineId); await saveRoutine(tx, r);
      // Ended routines with admitted work remain in the bounded wake set until settlement.
      if (r.view.status === 'ended' && !r.unresolved) m.active = m.active.filter(id => id !== input.routineId);
      await put(tx, key, { hash: fingerprint, result: view(r) }); await event(tx, m, r.view, `${operation}/${r.view.revision}`, at); return view(r);
    });
  }); }
  return service;
}
