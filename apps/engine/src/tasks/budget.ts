import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import type { ConversationId, EntryId, Harness, TaskId, Tx } from '@earendil-works/pi-durable';
import type { DispatchBudgetPort, BudgetReservation, TaskPolicyPort, PermissionCeiling } from '../proactive-contracts/ports.js';
import type { ProactiveError } from '@wivyn/contracts';
import { TaskManifestDoc, TaskIdentities, manifest, record, lookup, verify, publish, refuse, validate } from './storage.js';
import type { Record } from './storage.js';
import { live, refreshTask } from './service.js';

export async function currentPolicy(tx: Tx, r: Record, policy: TaskPolicyPort) {
  if (!await policy.registered(tx, r.row.conversationId)) return null;
  const limit = { tools: r.row.tools, identities: r.row.permissions };
  const current = await policy.configuration(tx, r.row.conversationId, limit);
  if (!current) return null;
  const c = current.ceiling;
  if (!Array.isArray(c.tools) || !Array.isArray(c.identities) || c.tools.some(t => !limit.tools.includes(t)) || c.identities.some(p => !limit.identities.includes(p))) refuse('policy_denied');
  validateAgentConfiguration(current);
  return current;
}
export function validateAgentConfiguration(current: { agent: import('@earendil-works/pi-durable').AgentChange; ceiling: PermissionCeiling }) {
  const a = current.agent;
  if (!a.model || !Array.isArray(a.tools) || !Array.isArray(a.extensions) || a.cwd != null || a.tools.some(t => !current.ceiling.tools.includes(t.name))) refuse('policy_denied');
}
export function freeze(r: Record) {
  if (r.lifecycle.execution) r.lifecycle.execution.stopped = true;
  if (live(r.row)) { r.row.status = 'needs_attention'; r.row.reason = 'policy_denied'; }
}
const ReservationSchema = z.strictObject({ taskId: z.uuid(), nativeConversationId: z.number().int().positive().safe(), nativeTaskId: z.number().int().positive().safe(), dispatchId: z.uuid(), payloadHash: z.string().regex(/^[a-f0-9]{64}$/), kind: z.enum(['model_request', 'tool_call']), now: z.iso.datetime({ precision: 3 }) });
/** Resolve the tool from native intent, including safe execute recovery and nested calls. */
async function nativeToolName(tx: Tx, task: NonNullable<Awaited<ReturnType<Tx['task']>>>): Promise<string | null> {
  const input = task.input;
  if (task.kind !== 'pi.tool' || !input || typeof input !== 'object' || Array.isArray(input)) return null;
  if (input.kind === 'model' && typeof input.assistant === 'number') {
    const assistant = await tx.entry(input.assistant as EntryId);
    if (!assistant || assistant.kind !== 'pi.assistant' || assistant.conversationId !== task.conversationId) return null;
    const calls = (assistant.model ?? []).flatMap(m => m.role === 'assistant' ? m.content.filter(c => c.type === 'toolCall' && c.id === input.callId) : []);
    return calls.length === 1 && calls[0]!.type === 'toolCall' ? calls[0]!.name : null;
  }
  if (input.kind === 'nested' && typeof input.parent === 'number') {
    const parent = await tx.task(input.parent as TaskId);
    if (!parent || parent.kind !== 'pi.tool' || parent.conversationId !== task.conversationId) return null;
    const call = z.object({ id: z.string().min(1), name: z.string().min(1).max(128) }).safeParse(input.call);
    return call.success ? call.data.name : null;
  }
  return null;
}
/** No network here. Denials commit before rejection; caller must not throw inside its own Tx on allowed=null. */
export function createDispatchBudget(harness: Harness, policy: TaskPolicyPort, now: () => number, abort: (id: string) => Promise<void>, initialized: () => boolean): DispatchBudgetPort {
  async function permission(tx: Tx, r: Record, tool: string | null): Promise<PermissionCeiling | null> {
    if (!live(r.row) || r.row.cancelRequested || !r.lifecycle.execution || r.lifecycle.execution.stopped) return null;
    let c;
    try { c = await currentPolicy(tx, r, policy); } catch (e) { if (!(e instanceof Error) || !['policy_denied', 'connection_required', 'provider_unavailable'].includes(e.message)) throw e; c = null; }
    if (!c || tool !== null && !c.ceiling.tools.includes(tool)) { freeze(r); return null; }
    return c.ceiling;
  }
  function time(r: Record, observed: number): ProactiveError | null {
    const e = r.lifecycle.execution;
    if (!e) return 'policy_denied';
    r.lastObserved = Math.max(r.lastObserved ?? observed, observed);
    if (r.lastObserved >= Date.parse(e.deadline)) { freeze(r); return 'deadline_exceeded'; }
    return null;
  }
  return {
    async reserve(value: BudgetReservation) {
      if (!initialized()) refuse('runtime_unavailable');
      const input = validate(ReservationSchema, value, 'invalid_input');
      const outcome = await harness.commit(async tx => {
        const m = await manifest(tx);
        if (await lookup(tx, `task/${input.taskId}`) !== input.taskId) refuse('not_found');
        const r = await record(tx, input.taskId); await verify(tx, r);
        const native = await tx.task(input.nativeTaskId as BudgetReservation['nativeTaskId']);
        if (r.row.nativeId !== input.nativeConversationId || !native || native.conversationId !== r.row.nativeId) refuse('not_found');
        const receiptOwner = await lookup(tx, `dispatch/${input.dispatchId}`);
        if (receiptOwner !== null && receiptOwner !== input.taskId) refuse('conflict');
        const prior = r.receipts.find(c => c.dispatchId === input.dispatchId);
        const same = { dispatchId: input.dispatchId, payloadHash: input.payloadHash, nativeTaskId: input.nativeTaskId, kind: input.kind };
        if ((prior !== undefined) !== (receiptOwner !== null)) refuse('corrupt_store');
        if (prior && !isDeepStrictEqual({ ...same, ordinal: prior.ordinal }, prior)) refuse('conflict');
        if (prior) {
          if (!r.lifecycle.execution) refuse('corrupt_store');
          return { receipt: { dispatchId: prior.dispatchId, ordinal: prior.ordinal, deadline: r.lifecycle.execution.deadline } };
        }
        await refreshTask(tx, r.row);
        let error: ProactiveError | null = time(r, Math.max(now(), Date.parse(input.now)));
        const tool = input.kind === 'tool_call' ? await nativeToolName(tx, native) : null;
        if (!error && (input.kind === 'tool_call' ? tool === null : native.kind !== 'pi.generation')) { freeze(r); error = 'policy_denied'; }
        if (!error && !await permission(tx, r, tool)) error = 'policy_denied';
        const e = r.lifecycle.execution;
        if (error || !e) { await publish(tx, m, r, now()); return { error: error ?? 'policy_denied' as ProactiveError }; }
        const field = input.kind === 'model_request' ? 'modelRequests' : 'toolCalls';
        if (e[field] >= e.limit[field]) { freeze(r); await publish(tx, m, r, now()); return { error: 'budget_exhausted' as const }; }
        const ordinal = ++e[field];
        r.receipts.push({ ...same, ordinal });
        (await tx.doc(TaskIdentities, `dispatch/${input.dispatchId}`, null)).taskId = input.taskId;
        return { receipt: { dispatchId: input.dispatchId, ordinal, deadline: e.deadline } };
      }, context);
      if ('error' in outcome) {
        // Native abort joins the caller; reject first so its execute invocation can settle.
        void abort(input.taskId).catch(() => { /* dispatch stays frozen; closure still requires stopped proof */ });
        refuse(outcome.error!);
      }
      return outcome.receipt;
    },
    async allowed(tx, nativeId, tool) {
      if (!initialized()) refuse('runtime_unavailable');
      if (await harness.snapshot(TaskManifestDoc, context) === undefined) return null;
      const id = await lookup(tx, `native/${nativeId}`); if (!id) return null;
      const r = await record(tx, id); await verify(tx, r);
      await refreshTask(tx, r.row);
      const error = time(r, now());
      const c = error ? null : await permission(tx, r, tool);
      await publish(tx, await manifest(tx), r, now()); return c;
    },
    async stop(taskId) {
      validate(z.uuid(), taskId, 'invalid_input');
      await harness.commit(async tx => { const r = await record(tx, taskId); await verify(tx, r); await refreshTask(tx, r.row); freeze(r); await publish(tx, await manifest(tx), r, now()); }, context);
      await abort(taskId);
    },
  };
}
