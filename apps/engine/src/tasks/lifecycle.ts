import { compareAdmission } from './compare-admission.js';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import type { ConversationId, Tx } from '@earendil-works/pi-durable';
import { TaskAdmissionSchema, TaskArchiveSchema, TaskAttentionSchema, TaskBindingSchema, TaskCreateSchema, TaskLifecycleSchema, TaskPageInputSchema, TaskResultSchema, ExecutionBudgetSchema, OccurrenceSchema, DEFAULT_EXECUTION_BUDGET } from '@wivyn/contracts';
import type { TaskBinding, TaskCreate, TaskPageInput, PublicPage, TaskSummary } from '@wivyn/contracts';
import type { TaskModulePorts, PermissionCeiling, RoutineTaskPort, TaskHistoryPort, DeliverySourcePort, OccurrenceAdmission } from '../proactive-contracts/ports.js';
import { BindingDoc, RowSchema, live, nativeTasks, refreshTask, publicView, unsafeIntent } from './service.js';
import { RecordSchema, DurableTaskEventSchema, TaskIdentities, TaskCatalog, TaskOrigins, TaskResults, TaskEvents, TaskLifecycleError, hasTaskLifecycleHistory, initialRecord, migrateTaskStorage, record, manifest, catalogId, lookup, verify, append, publish, occupied, refuse, validate } from './storage.js';
import type { Record } from './storage.js';
import { createDispatchBudget, currentPolicy, freeze, validateAgentConfiguration } from './budget.js';
import { summary, encode, decode, filterDigest } from './pagination.js';

const ceilingSchema = z.strictObject({ tools: z.array(z.string().min(1).max(128)).max(32).refine(v => new Set(v).size === v.length), identities: z.array(z.string().min(1).max(256)).max(64).refine(v => new Set(v).size === v.length) });
const admissionSchema = z.strictObject({ input: TaskCreateSchema, occurrence: OccurrenceSchema, ceiling: ceilingSchema, budget: ExecutionBudgetSchema, payloadHash: z.string().regex(/^[a-f0-9]{64}$/) });
// A binds taskId in verifyAndBind; status/reason are mutable ACK and retry state.
const occurrenceIdentity = (value: OccurrenceAdmission['occurrence'] | null) => value && { ...value, taskId: null, status: 'reserved', reason: 'none' };
/** Construction is inert. D must reconcile on a paused Harness after installing all global guards. */
export function createTaskLifecycleService(ports: TaskModulePorts, options: { now?: () => number; registeredRead?: (id: string) => Promise<boolean>; admissionCeiling?: (tx: Tx, input: TaskCreate) => Promise<PermissionCeiling>; attentionSafe?: (tx: Tx, binding: TaskBinding, nativeScope: readonly ConversationId[]) => Promise<boolean> } = {}) {
  const { harness } = ports;
  const wall = options.now ?? Date.now;
  const bootWall = wall(); const bootMono = performance.now();
  const now = () => Math.max(wall(), options.now ? wall() : bootWall + Math.floor(performance.now() - bootMono));
  let initialized = false; let schedulingReady = false; let queue = Promise.resolve();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  function serial<T>(op: () => Promise<T>): Promise<T> {
    const result = queue.then(op).catch(e => { if (e instanceof TaskLifecycleError) throw e; if (e instanceof Error && ['policy_denied', 'corrupt_registry', 'not_found'].includes(e.message)) refuse(e.message === 'corrupt_registry' ? 'corrupt_store' : e.message as 'policy_denied' | 'not_found'); refuse('runtime_unavailable'); });
    queue = result.then(() => {}, () => {}); return result;
  }
  const exists = () => hasTaskLifecycleHistory(harness);
  const transaction = <T>(op: (tx: Tx) => Promise<T>) => harness.commit(op, context);
  async function owned(tx: Tx, binding: TaskBinding) {
    if (!await ports.policy.registered(tx, binding.conversationId)) refuse('not_found');
    if (await lookup(tx, `task/${binding.taskId}`) !== binding.taskId) refuse('not_found');
    const r = await record(tx, binding.taskId); if (r.row.conversationId !== binding.conversationId) refuse('not_found');
    await verify(tx, r); return r;
  }
  async function refresh(tx: Tx, r: Record) {
    const previous = r.row.status;
    await refreshTask(tx, r.row);
    if (previous !== r.row.status && r.lifecycle.execution?.scope !== 'since_upgrade' && !live(r.row) && r.row.status !== 'needs_attention') r.lifecycle.settledAt = new Date(now()).toISOString();
    if (r.row.status === 'needs_attention' && r.lifecycle.execution) r.lifecycle.execution.stopped = true;
    await publish(tx, await manifest(tx), r, now());
    if (!occupied(r) || r.lifecycle.execution?.stopped) { const timer = timers.get(r.row.taskId); if (timer) clearTimeout(timer); timers.delete(r.row.taskId); }
  }
  async function active(tx: Tx) {
    const m = await manifest(tx); const rows: Record[] = [];
    for (const id of [...m.active]) { const r = await record(tx, id); await verify(tx, r); if (!occupied(r)) refuse('corrupt_store'); await refresh(tx, r); rows.push(r); }
    return rows;
  }
  async function handle(r: Record) { return await harness.conversation(r.row.nativeId as ConversationId, context) ?? refuse('corrupt_store'); }
  async function abort(id: string) {
    if (!await exists()) return;
    const r = await transaction(async tx => { const r = await record(tx, id); await verify(tx, r); return RecordSchema.parse(r); });
    // Marking is safe while global recovery is paused. Never call Conversation.abort before D's reconciliation.
    const tasks = await transaction(tx => scope(tx, r));
    for (const t of tasks) if (t.state.status !== 'terminal') await harness.abortTask(t.id, context);
    if (schedulingReady && tasks.some(t => t.state.status !== 'terminal')) await (await handle(r)).abort(context, { background: true });
  }
  const budget = createDispatchBudget(harness, ports.policy, now, abort, () => initialized);
  function guard(r: Record) {
    const id = r.row.taskId; const old = timers.get(id); if (old) clearTimeout(old); timers.delete(id);
    const e = r.lifecycle.execution; if (!occupied(r) || !e || e.stopped) return;
    const timer = setTimeout(() => { timers.delete(id); void budget.stop(id).catch(() => { /* next dispatch rechecks the persistent deadline */ }); }, Math.max(0, Date.parse(e.deadline) - now()));
    timer.unref(); timers.set(id, timer);
  }
  async function configure(r: Record) {
    const c = await transaction(tx => currentPolicy(tx, r, ports.policy)); if (!c) return false;
    await (await handle(r)).configure({ ...c.agent, modelTools: c.agent.tools!, cwd: null, instructions: c.agent.instructions ?? null }, context); return true;
  }
  async function start(id: string) {
    if (!schedulingReady) return;
    const r = await transaction(async tx => { const r = await record(tx, id); await verify(tx, r); await refresh(tx, r);
      if (r.lifecycle.execution && now() >= Date.parse(r.lifecycle.execution.deadline)) { freeze(r); await publish(tx, await manifest(tx), r, now()); }
      return RecordSchema.parse(r); });
    if (!live(r.row) || r.row.cancelRequested || r.lifecycle.execution?.stopped || !await configure(r)) return;
    guard(r);
    const existing = await transaction(tx => tx.submissionByRequest(r.row.nativeId as ConversationId, r.row.requestId));
    if (!existing) await (await handle(r)).submit({ type: 'input', content: r.row.content, requestId: r.row.requestId }, context);
    else harness.resume();
  }
  async function admit(input: TaskCreate, definition: ReturnType<typeof TaskAdmissionSchema.parse> & { reviewDigest?: string }, occurrence?: OccurrenceAdmission, reviewedCeiling?: (tx: Tx) => Promise<PermissionCeiling>) {
    if (!initialized) refuse('runtime_unavailable');
    return ports.coordinate(() => transaction(async tx => {
      const m = await manifest(tx);
      if (!await ports.policy.registered(tx, input.conversationId)) refuse('not_found');
      const ids = [await lookup(tx, `task/${input.taskId}`), await lookup(tx, `request/${input.conversationId}/${input.requestId}`), ...(occurrence ? [await lookup(tx, `occurrence/${occurrence.occurrence.occurrenceId}`)] : [])].filter((id): id is string => id !== null);
      if (ids.length) {
        if (ids.some(id => id !== input.taskId)) refuse('conflict');
        const r = await owned(tx, input);
        if (!isDeepStrictEqual(input, { taskId: r.row.taskId, conversationId: r.row.conversationId, requestId: r.row.requestId, content: r.row.content }) || !isDeepStrictEqual(r.lifecycle.execution?.limit ?? DEFAULT_EXECUTION_BUDGET, definition.budget) || r.lifecycle.retryOf !== definition.retryOf || (occurrence ? !isDeepStrictEqual(occurrenceIdentity(r.occurrence), occurrenceIdentity(occurrence.occurrence)) || r.admissionHash !== occurrence.payloadHash || r.occurrenceId !== occurrence.occurrence.occurrenceId || r.routineId !== occurrence.occurrence.routineId || !isDeepStrictEqual({ tools: r.row.tools, identities: r.row.permissions }, occurrence.ceiling) : r.occurrenceId !== null || definition.reviewDigest !== undefined && (r.reviewDigest ?? null) !== definition.reviewDigest)) refuse('conflict');
        await refresh(tx, r); return summary(r);
      }
      await active(tx); if (m.active.length >= 4) refuse('capacity');
      if (definition.retryOf) {
        const old = await owned(tx, { taskId: definition.retryOf, conversationId: input.conversationId });
        if (occupied(old)) refuse('not_stopped');
        if (!await stopped(tx, old)) refuse('not_stopped');
      }
      const ceiling = validate(ceilingSchema, occurrence?.ceiling ?? await reviewedCeiling?.(tx) ?? await options.admissionCeiling?.(tx, input) ?? { tools: [], identities: [] }, 'policy_denied');
      const c = await ports.policy.configuration(tx, input.conversationId, ceiling);
      if (occurrence && !c) refuse('provider_unavailable');
      if (c) {
        validateAgentConfiguration(c);
        validate(ceilingSchema, c.ceiling, 'policy_denied');
        if (c.ceiling.tools.some(t => !ceiling.tools.includes(t)) || c.ceiling.identities.some(p => !ceiling.identities.includes(p))) refuse('policy_denied');
        if (occurrence && (c.ceiling.tools.length !== ceiling.tools.length || c.ceiling.identities.length !== ceiling.identities.length || c.ceiling.tools.some(t => !ceiling.tools.includes(t)) || c.ceiling.identities.some(p => !ceiling.identities.includes(p)))) refuse('policy_denied');
      }
      if (occurrence) await ports.authority.verifyAndBind(tx, occurrence);
      const native = await tx.createConversation({ ownership: { kind: 'ownerless' } });
      (await tx.doc(BindingDoc, native.id)).binding = input;
      const r = initialRecord(RowSchema.parse({ ...input, schemaVersion: 1, nativeId: native.id, tools: c?.ceiling.tools ?? ceiling.tools, permissions: c?.ceiling.identities ?? ceiling.identities, status: 'queued', cancelRequested: false, reason: c ? 'none' : 'provider_unavailable', answer: null }), now(), false, definition.budget);
      r.lifecycle.retryOf = definition.retryOf;
      if (occurrence) { r.occurrence = occurrence.occurrence; r.routineId = occurrence.occurrence.routineId; r.occurrenceId = occurrence.occurrence.occurrenceId; r.admissionHash = occurrence.payloadHash; } else r.reviewDigest = definition.reviewDigest ?? null;
      await append(tx, m, r, now()); return summary(r);
    }));
  }
  /** Conversation and task descendants are bounded together; overflow is refusal, never stopped proof. */
  async function scope(tx: Tx, r: Record) {
    const conversations: ConversationId[] = [r.row.nativeId as ConversationId]; const tasks = [];
    for (let i = 0; i < conversations.length; i++) {
      const children = await tx.scanConversations({ ownerConversationId: conversations[i]! }, 512);
      if (children.next || conversations.length + children.items.length > 512) refuse('not_stopped');
      for (const c of children.items) if (!conversations.includes(c.id)) conversations.push(c.id);
      const page = await tx.scanTasks({ conversationId: conversations[i]! }, 512);
      if (page.next || tasks.length + page.items.length > 512) refuse('not_stopped'); tasks.push(...page.items);
      for (const task of page.items) {
        const owned = await tx.scanConversations({ ownerTaskId: task.id }, 512);
        if (owned.next) refuse('not_stopped');
        for (const child of owned.items) if (!conversations.includes(child.id)) conversations.push(child.id);
        if (conversations.length > 512) refuse('not_stopped');
      }
    }
    return tasks;
  }
  async function stopped(tx: Tx, r: Record) {
    const native = await scope(tx, r);
    if (r.row.tools.includes('propose_text_action') && (!options.attentionSafe || !await options.attentionSafe(tx, { taskId: r.row.taskId, conversationId: r.row.conversationId }, [...new Set([r.row.nativeId as ConversationId, ...native.map(t => t.conversationId)])]))) return false;
    return native.every(t => t.state.status === 'terminal');
  }
  const admission: RoutineTaskPort = {
    async reserve(value) {
      const a = validate(admissionSchema, value, 'invalid_input');
      if (a.occurrence.taskId !== null || !['reserved', 'blocked'].includes(a.occurrence.status)) refuse('invalid_input');
      return serial(() => admit(a.input, { ...a.input, budget: a.budget, retryOf: null }, a));
    },
    async reconcile(occurrenceId) { validate(z.uuid(), occurrenceId, 'invalid_input'); return serial(async () => {
      if (!await exists()) return null;
      return transaction(async tx => { const id = await lookup(tx, `occurrence/${occurrenceId}`); if (!id) return null; const r = await record(tx, id); await verify(tx, r); await refresh(tx, r); return summary(r); });
    }); },
    async capacity() { return serial(async () => !await exists() ? { free: 4 } : transaction(async tx => { await active(tx); return { free: 4 - (await manifest(tx)).active.length }; })); },
  };
  const history: TaskHistoryPort = {
    async page(value: TaskPageInput): Promise<PublicPage<TaskSummary>> {
      const input = validate(TaskPageInputSchema, value, 'invalid_input');
      return serial(async () => {
        if (!await exists()) { if (input.cursor) refuse('cursor_invalid'); return { items: [], next: null }; }
        return transaction(async tx => {
          if (!await ports.policy.registered(tx, input.conversationId)) refuse('not_found');
          const m = await manifest(tx); const filter = filterDigest(input.conversationId, input.archived);
          const c = input.cursor ? decode(m, input.cursor, filter, now()) : { v: 1 as const, store: m.store, filter, high: m.count, position: 0, expires: now() + 900_000 };
          const items: TaskSummary[] = []; let scanned = 0;
          while (c.position < c.high && scanned++ < 32 && items.length < input.limit) {
            const id = await catalogId(tx, c.position++, m.count); const r = await record(tx, id);
            if (r.row.conversationId !== input.conversationId) continue;
            await verify(tx, r); await refresh(tx, r); if (r.lifecycle.archived === input.archived) items.push(summary(r));
          }
          return { items, next: c.position < c.high ? encode(m, c) : null };
        });
      });
    },
    async task(value) { const binding = validate(TaskBindingSchema, value, 'invalid_input'); return serial(async () => {
      if (!await exists()) return null;
      return transaction(async tx => { if (!await lookup(tx, `task/${binding.taskId}`)) return null; const r = await owned(tx, binding); await refresh(tx, r); return TaskLifecycleSchema.parse({ task: publicView(r.row), ...r.lifecycle }); });
    }); },
    async result(resultId) { validate(z.uuid(), resultId, 'invalid_input'); return serial(async () => {
      if (!await exists()) return null;
      return transaction(async tx => {
        if (!await lookup(tx, `task/${resultId}`)) return null;
        const r = await record(tx, resultId); await owned(tx, r.row); await refresh(tx, r);
        if (!r.lifecycle.resultId) return null;
        const result = validate(TaskResultSchema, (await tx.doc(TaskResults, resultId, null)).value);
        if (result.taskId !== r.row.taskId || result.conversationId !== r.row.conversationId || result.requestId !== r.row.requestId || result.answer !== r.row.answer || result.routineId !== r.routineId || result.occurrenceId !== r.occurrenceId) refuse('corrupt_store');
        return result;
      });
    }); },
  };
  const delivery: DeliverySourcePort = {
    result: history.result,
    async task(taskId) { validate(z.uuid(), taskId, 'invalid_input'); return serial(async () => {
      if (!await exists()) return null;
      return transaction(async tx => { if (!await lookup(tx, `task/${taskId}`)) return null; const r = await record(tx, taskId); await owned(tx, r.row); await refresh(tx, r); return summary(r); });
    }); },
    async events(input) {
      validate(z.strictObject({ source: z.literal('tasks'), after: z.number().int().nonnegative().safe(), limit: z.number().int().min(1).max(32) }), input, 'invalid_input');
      return serial(async () => {
        if (!await exists()) return { items: [], through: input.after, more: false };
        return transaction(async tx => {
          await active(tx); const m = await manifest(tx); if (input.after > m.events) refuse('invalid_input');
          const items = []; let through = input.after;
          while (through < m.events && items.length < input.limit) {
            const p = (await tx.doc(TaskEvents, String(Math.floor(through / 32)), null)).items;
            if (p.length !== Math.min(32, m.events - Math.floor(through / 32) * 32)) refuse('corrupt_store');
            const item = p[through % 32]; if (!item || item.sequence !== through + 1) refuse('corrupt_store'); items.push(validate(DurableTaskEventSchema, item)); through++;
          }
          return { items, through, more: through < m.events };
        });
      });
    },
  };
  return {
    admission, history, delivery, budget,
    compare(value: unknown) { return serial(() => compareAdmission(harness, value, options.registeredRead ?? (async () => refuse('runtime_unavailable')))); },
    async initialize() { return serial(async () => {
      if (initialized) return;
      const priorStore = await exists();
      await ports.coordinate(() => migrateTaskStorage(harness, now()));
      if (await exists()) await transaction(async tx => {
        for (const r of await active(tx)) {
          if (r.lastObserved !== null && (priorStore ? bootWall : wall()) < r.lastObserved || r.lifecycle.execution && now() >= Date.parse(r.lifecycle.execution.deadline)) freeze(r);
          await publish(tx, await manifest(tx), r, now());
        }
      });
      initialized = true;
    }); },
    async reconcile() {
      return serial(async () => {
        if (schedulingReady) refuse('conflict');
        await ports.coordinate(() => migrateTaskStorage(harness, now())); initialized = true;
        if (!await exists()) { schedulingReady = true; return; }
        const rows = await transaction(async tx => {
          const rows = await active(tx);
          for (const r of rows) {
            const native = await scope(tx, r);
            if (native.some(unsafeIntent) || r.row.cancelRequested || r.lastObserved !== null && wall() < r.lastObserved || r.lifecycle.execution && now() >= Date.parse(r.lifecycle.execution.deadline)) freeze(r);
            if (r.lifecycle.execution && !r.lifecycle.execution.stopped) r.lastObserved = Math.max(now(), r.lastObserved ?? 0);
            await publish(tx, await manifest(tx), r, now());
          }
          return rows.map(r => RecordSchema.parse(r));
        });
        for (const r of rows) { try { await configure(r); } catch (e) { if (!(e instanceof Error) || !['policy_denied', 'connection_required', 'provider_unavailable'].includes(e.message)) throw e; await budget.stop(r.row.taskId); } }
        // First abort-mark every unsafe scope; progress is allowed only after all handles/policy are configured.
        for (const r of rows) if (r.lifecycle.execution?.stopped) await abort(r.row.taskId);
        // Global quarantine is complete even when every old task lacks current authority.
        schedulingReady = true;
        for (const r of rows) if (r.lifecycle.execution?.stopped) await abort(r.row.taskId);
        for (const r of rows) await start(r.row.taskId);
      });
    },
    async recover() {
      if (!schedulingReady) refuse('runtime_unavailable');
      return serial(async () => {
        if (!await exists()) return;
        const ids = await transaction(async tx => (await active(tx)).map(r => r.row.taskId));
        for (const id of ids) await start(id);
      });
    },
    async recheckDeadlines() {
      const expired = await serial(async () => {
        if (!await exists()) return [];
        return transaction(async tx => {
          const ids: string[] = [];
          for (const r of await active(tx)) {
            const e = r.lifecycle.execution; if (!e || e.stopped) continue;
            r.lastObserved = Math.max(now(), r.lastObserved ?? 0);
            if (r.lastObserved >= Date.parse(e.deadline)) { freeze(r); await publish(tx, await manifest(tx), r, now()); ids.push(r.row.taskId); }
          }
          return ids;
        });
      });
      for (const id of expired) await abort(id);
    },
    async create(value: TaskCreate) { const input = validate(TaskCreateSchema, value, 'invalid_input'); await serial(() => admit(input, { ...input, budget: { ...DEFAULT_EXECUTION_BUDGET }, retryOf: null })); await serial(() => start(input.taskId)); return (await history.task({ taskId: input.taskId, conversationId: input.conversationId }))!.task; },
    async admit(value: unknown, review?: { digest: string; ceiling(tx: Tx): Promise<PermissionCeiling> }) { const a = validate(TaskAdmissionSchema, value, 'invalid_input'); const { budget: b, retryOf, ...input } = a; return serial(() => admit(input, { ...input, budget: b, retryOf, ...(review ? { reviewDigest: review.digest } : {}) }, undefined, review?.ceiling)); },
    async start(taskId: string) { validate(z.uuid(), taskId, 'invalid_input'); if (!schedulingReady) refuse('runtime_unavailable'); return serial(() => start(taskId)); },
    async archive(value: unknown) { const a = validate(TaskArchiveSchema, value, 'invalid_input'); return serial(() => transaction(async tx => { const r = await owned(tx, { taskId: a.taskId, conversationId: a.conversationId }); await refresh(tx, r); r.lifecycle.archived = a.archived; return summary(r); })); },
    async closeAttention(value: unknown) {
      const a = validate(TaskAttentionSchema, value, 'invalid_input');
      await serial(() => transaction(async tx => { const r = await owned(tx, { taskId: a.taskId, conversationId: a.conversationId }); await refresh(tx, r); if (r.row.status !== 'needs_attention') refuse('conflict'); const key = `closure/${a.conversationId}/${a.requestId}`; const prior = await lookup(tx, key); if (prior !== null && prior !== a.taskId) refuse('conflict'); (await tx.doc(TaskIdentities, key, null)).taskId = a.taskId; r.closeRequest ??= a.requestId; freeze(r); }));
      const r = await transaction(async tx => RecordSchema.parse(await record(tx, a.taskId)));
      const native = await transaction(tx => scope(tx, r));
      for (const t of native) if (t.state.status !== 'terminal') await harness.abortTask(t.id, context);
      // No implicit global resume here. D reconciles safe global recovery, then retries the SAME closure.
      return serial(() => transaction(async tx => {
        const r = await owned(tx, { taskId: a.taskId, conversationId: a.conversationId });
        if (!await stopped(tx, r)) refuse('not_stopped');
        r.lifecycle.attentionClosedAt ??= new Date(now()).toISOString();
        await publish(tx, await manifest(tx), r, now()); return summary(r);
      }));
    },
    async cancel(value: TaskBinding) {
      const a = validate(TaskBindingSchema, value, 'invalid_input');
      await serial(() => transaction(async tx => { const r = await owned(tx, a); await refresh(tx, r); if (live(r.row)) {
        r.row.cancelRequested = true; if (r.lifecycle.execution) r.lifecycle.execution.stopped = true;
        if (!await tx.submissionByRequest(r.row.nativeId as ConversationId, r.row.requestId)) { r.row.status = 'cancelled'; r.row.reason = 'none'; }
        else if ((await nativeTasks(tx, r.row)).some(unsafeIntent)) { r.row.status = 'needs_attention'; r.row.reason = 'uncertain_effect'; }
        await publish(tx, await manifest(tx), r, now());
      } }));
      await abort(a.taskId); return (await history.task(a))!.task;
    },
    async list(conversationId: string) {
      validate(z.uuid(), conversationId, 'invalid_input'); return serial(async () => {
        if (!await exists()) return [];
        return transaction(async tx => { if (!await ports.policy.registered(tx, conversationId)) refuse('not_found');
          const count = (await tx.doc(TaskOrigins, conversationId, null)).count;
          validate(z.number().int().nonnegative().safe(), count); if (count > 64) refuse('capacity');
          const result = [];
          for (let i = 0; i < count; i++) { const ids = (await tx.doc(TaskCatalog, `${conversationId}/${Math.floor(i / 32)}`, null)).ids; const id = ids[i % 32] ?? refuse('corrupt_store'); const r = await owned(tx, { taskId: id, conversationId }); await refresh(tx, r); result.push(publicView(r.row)); }
          return result;
        });
      });
    },
    async get(value: TaskBinding) { return (await history.task(value))?.task ?? refuse('not_found'); },
    async observation(value: TaskBinding) { const a = validate(TaskBindingSchema, value, 'invalid_input'); return serial(async () => { const r = await transaction(async tx => RecordSchema.parse(await owned(tx, a))); return { conversation: await handle(r), requestId: r.row.requestId }; }); },
    async resolveNative(tx: Tx, nativeId: ConversationId) { if (!await exists()) return null; const id = await lookup(tx, `native/${nativeId}`); if (!id) return null; const r = await record(tx, id); await verify(tx, r); const c = await budget.allowed(tx, nativeId, null); if (!c) refuse('policy_denied'); return { taskId: id, conversationId: r.row.conversationId, tools: [...c.tools], permissions: [...c.identities] }; },
    dispose() { for (const t of timers.values()) clearTimeout(t); timers.clear(); schedulingReady = false; },
  };
}
