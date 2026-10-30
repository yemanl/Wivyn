import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { defineDoc } from '@earendil-works/pi-durable';
import type { AgentChange, Conversation, ConversationId, EntryId, Harness, ToolRegistration, Tx } from '@earendil-works/pi-durable';
import { TASK_LIMITS, TaskBindingSchema, TaskCreateSchema, TaskViewSchema } from '@wivyn/accord';
import type { BackgroundTaskClient, TaskBinding, TaskCreate, TaskErrorCode, TaskView } from '@wivyn/accord';

const context = BACKGROUND_CONTEXT;
const names = z.array(z.string().min(1).max(128)).max(TASK_LIMITS.tools).refine(v => new Set(v).size === v.length);
const permissions = z.array(z.string().min(1).max(256)).max(64).refine(v => new Set(v).size === v.length);
export const RowSchema = TaskViewSchema.safeExtend({ nativeId: z.number().int().positive().safe(), tools: names, permissions });
export type Row = z.infer<typeof RowSchema>;
const RegistrySchema = z.strictObject({ tasks: z.array(RowSchema).max(TASK_LIMITS.records) }).superRefine((s, ctx) => {
  for (const key of ['taskId', 'nativeId'] as const) if (new Set(s.tasks.map(r => r[key])).size !== s.tasks.length) ctx.addIssue({ code: 'custom', message: 'duplicate' });
  if (new Set(s.tasks.map(r => `${r.conversationId}/${r.requestId}`)).size !== s.tasks.length) ctx.addIssue({ code: 'custom', message: 'duplicate request' });
  for (const r of s.tasks) if ((r.status === 'completed') !== (r.answer !== null)) ctx.addIssue({ code: 'custom', message: 'invalid finality' });
});
/** Engine-only. Presence is sticky private history, even with zero runnable tasks. */
export const BackgroundTasksDoc = defineDoc<{ tasks: Row[] }>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.tasks', version: 1, scope: 'session', initial: () => ({ tasks: [] }) });
export const BindingDoc = defineDoc<{ binding: TaskCreate | null }>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.task.binding', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ binding: null }) });
/** Read before HTTP listening or ANY native progress. Corruption fails closed; absence alone is public. */
export async function hasBackgroundTaskHistory(harness: Harness): Promise<boolean> {
  const value = await harness.snapshot(BackgroundTasksDoc, context);
  if (value !== undefined) checked(value);
  const { hasTaskLifecycleHistory } = await import('./storage.js');
  return await hasTaskLifecycleHistory(harness) || value !== undefined;
}
export class BackgroundTaskError extends Error {
  constructor(readonly code: TaskErrorCode) { super(code); }
}
function fail(code: TaskErrorCode): never { throw new BackgroundTaskError(code); }
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  return result.success ? result.data : fail('invalid_input');
}
export function checked(value: unknown) {
  const parsed = RegistrySchema.safeParse(value);
  if (!parsed.success || !isDeepStrictEqual(parsed.data, value)) fail('corrupt_registry');
  return parsed.data;
}
export const live = (r: Row) => r.status === 'queued' || r.status === 'running';
export function unsafeIntent(t: Awaited<ReturnType<Tx['task']>>): boolean {
  if (!t || t.kind !== 'pi.tool' || t.state.status === 'terminal' || !('checkpoint' in t.state)) return false;
  const c = t.state.checkpoint;
  return typeof c === 'object' && c !== null && !Array.isArray(c) && c.phase === 'execute' && c.replay !== 'safe';
}
export const publicView = (r: Row): TaskView => TaskViewSchema.parse({ schemaVersion: r.schemaVersion, taskId: r.taskId, conversationId: r.conversationId, requestId: r.requestId, content: r.content, status: r.status, cancelRequested: r.cancelRequested, reason: r.reason, answer: r.answer });
export type BackgroundTaskPorts = {
  harness: Harness;
  /** Transaction-only: verify registered user UUID, private owner access, and disjointness from hidden native IDs. */
  registered(tx: Tx, conversationId: string): Promise<boolean>;
  /** Trusted Engine policy. Exact tools plus selected extensions; never copy blanket defaults.
   * Recheck CURRENT grants on every invocation; tool implementations retain their own effect/approval gates.
   * null = provider unavailable; throw policy_denied for revoked origin/permissions. No network or nested commits. */
  configuration(tx: Tx, origin: string, ceiling: { tools: readonly string[]; permissions: readonly string[] } | null): Promise<{ agent: AgentChange; permissions: string[] } | null>;
};

/** One service per Harness. Call reconcile on the PAUSED Harness before any progress operation anywhere. */
export function createBackgroundTaskService(ports: BackgroundTaskPorts): BackgroundTaskClient & { reconcile(): Promise<void>; observation(binding: TaskBinding): Promise<{ conversation: Conversation; requestId: string }>; resolveNative(tx: Tx, nativeId: ConversationId): Promise<{ taskId: string; conversationId: string; tools: string[]; permissions: string[] } | null> } {
  const { harness } = ports;
  let queue = Promise.resolve();
  let initialized = false;
  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation).catch(error => { throw error instanceof BackgroundTaskError ? error : new BackgroundTaskError('runtime_unavailable'); });
    queue = result.then(() => {}, () => {});
    return result;
  }
  async function transaction<T>(operation: (tx: Tx, rows: Row[]) => Promise<T>) {
    return harness.commit(async tx => {
      const doc = await tx.doc(BackgroundTasksDoc);
      checked(doc);
      const result = await operation(tx, doc.tasks);
      checked(doc);
      return result;
    }, context);
  }
  async function find(tx: Tx, rows: Row[], binding: TaskBinding) {
    if (!await ports.registered(tx, binding.conversationId)) fail('not_found');
    const row = rows.find(r => r.taskId === binding.taskId && r.conversationId === binding.conversationId) ?? fail('not_found');
    const native = await tx.conversation(row.nativeId as ConversationId);
    if (!native || native.owner || native.parent) fail('corrupt_registry');
    const bindingDoc = await tx.doc(BindingDoc, native.id);
    if (!isDeepStrictEqual(bindingDoc.binding, TaskCreateSchema.parse({ taskId: row.taskId, conversationId: row.conversationId, requestId: row.requestId, content: row.content }))) fail('corrupt_registry');
    return row;
  }
  async function configuration(tx: Tx, row: Pick<Row, 'conversationId'> & Partial<Pick<Row, 'tools' | 'permissions'>>) {
    const result = await ports.configuration(tx, row.conversationId, row.tools && row.permissions ? { tools: row.tools, permissions: row.permissions } : null);
    if (result === null) return null;
    const change = result.agent;
    const authority = parse(permissions, result.permissions);
    if (row.permissions && authority.some(p => !row.permissions!.includes(p))) fail('policy_denied');
    // Omission follows Harness defaults, which could silently widen capability authority.
    if (!Array.isArray(change.tools) || !Array.isArray(change.extensions) || !change.model || change.cwd != null) fail('policy_denied');
    if (!names.safeParse(change.tools.map(t => t.name)).success) fail('policy_denied');
    return { ...change, tools: change.tools as readonly ToolRegistration[], permissions: authority };
  }
  async function handle(r: Row): Promise<Conversation> {
    return await harness.conversation(r.nativeId as ConversationId, context) ?? fail('corrupt_registry');
  }
  async function prepare(r: Row) {
    const change = await transaction(async (tx, rows) => {
      const row = await find(tx, rows, r);
      const change = await configuration(tx, row);
      if (!change) { if (live(row)) row.reason = 'provider_unavailable'; return null; }
      if (live(row)) row.reason = 'none';
      return { ...change, tools: change.tools!.filter(t => row.tools.includes(t.name)) };
    });
    if (!change) return false;
    // Reset filters explicitly; no modelTool additions, cwd or inherited instructions from another chat.
    await (await handle(r)).configure({ ...change, modelTools: change.tools, cwd: null, instructions: change.instructions ?? null }, context);
    return true;
  }
  async function admit(r: Row) {
    if (!live(r) || r.cancelRequested || !await prepare(r)) return;
    const existing = await harness.commit(tx => tx.submissionByRequest(r.nativeId as ConversationId, r.requestId), context);
    if (!existing) await (await handle(r)).submit({ type: 'input', content: r.content, requestId: r.requestId }, context);
    else harness.resume();
  }
  async function read(binding: TaskBinding) {
    return transaction(async (tx, rows) => { const r = await find(tx, rows, binding); await refreshTask(tx, r); return publicView(r); });
  }
  return {
    async observation(value) {
      const binding = parse(TaskBindingSchema, value);
      return serial(async () => {
        const row = await transaction(async (tx, rows) => RowSchema.parse(await find(tx, rows, binding)));
        return { conversation: await handle(row), requestId: row.requestId };
      });
    },
    async resolveNative(tx, nativeId) {
      const doc = await tx.doc(BackgroundTasksDoc);
      checked(doc);
      const rows = doc.tasks;
      const r = rows.find(r => r.nativeId === nativeId);
      if (!r) return null;
      await find(tx, rows, r);
      await refreshTask(tx, r);
      if (!live(r) || r.cancelRequested) fail('policy_denied');
      try { if (!await configuration(tx, r)) fail('policy_denied'); }
      catch (error) {
        if (!(error instanceof BackgroundTaskError) || error.code !== 'policy_denied') throw error;
        r.status = 'needs_attention'; r.reason = 'policy_denied'; throw error;
      }
      return { taskId: r.taskId, conversationId: r.conversationId, tools: [...r.tools], permissions: [...r.permissions] };
    },
    async reconcile() {
      return serial(async () => {
        if (initialized) fail('runtime_unavailable');
        if (await harness.snapshot(BackgroundTasksDoc, context) === undefined) { initialized = true; return; }
        // Verify ALL mappings and configuration before submit/abort can globally enable scheduling.
        const rows = await transaction(async (tx, rows) => {
          for (const r of rows) { await find(tx, rows, r); await refreshTask(tx, r); }
          return rows.map(r => RowSchema.parse(r));
        });
        const aborts: Row[] = [];
        let ready = false;
        for (const r of rows) {
          if (!live(r) && r.status !== 'needs_attention') continue;
          const native = await transaction(async (tx, rows) => nativeTasks(tx, await find(tx, rows, r)));
          const uncertain = native.some(unsafeIntent);
          let denied = false;
          try { ready = await prepare(r) || ready; } catch (e) { if (!(e instanceof BackgroundTaskError) || e.code !== 'policy_denied') throw e; denied = true; }
          if (uncertain || denied || r.cancelRequested || r.status === 'needs_attention') {
            await transaction(async (tx, rows) => {
              const row = await find(tx, rows, r);
              if (uncertain || denied) { row.status = 'needs_attention'; row.reason = uncertain ? 'uncertain_effect' : 'policy_denied'; }
            });
            // abortTask marks durably WITHOUT starting scheduling in pinned 1.2.0.
            for (const t of native) if (t.state.status !== 'terminal') await harness.abortTask(t.id, context);
            aborts.push(r);
          }
        }
        // Missing provider must not globally resume unrelated pending generations. Abort marks survive until ready.
        if (ready) for (const r of aborts) await (await handle(r)).abort(context, { background: true });
        const current = await transaction(async (_tx, rows) => rows.map(r => RowSchema.parse(r)));
        for (const r of current) await admit(r);
        initialized = true;
      });
    },
    async create(value: TaskCreate) {
      const input = parse(TaskCreateSchema, value);
      return serial(async () => {
        if (!initialized) fail('runtime_unavailable');
        const row = await transaction(async (tx, rows) => {
          for (const r of rows) { await find(tx, rows, r); await refreshTask(tx, r); }
          if (!await ports.registered(tx, input.conversationId)) fail('not_found');
          const prior = rows.find(r => r.taskId === input.taskId || (r.conversationId === input.conversationId && r.requestId === input.requestId));
          if (prior) {
            if (!Object.entries(input).every(([k, v]) => prior[k as keyof TaskCreate] === v)) fail('conflict');
            await find(tx, rows, input); return RowSchema.parse(prior);
          }
          if (rows.length >= TASK_LIMITS.records || rows.filter(r => live(r) || r.status === 'needs_attention').length >= TASK_LIMITS.active) fail('capacity');
          const change = await configuration(tx, input);
          const native = await tx.createConversation({ ownership: { kind: 'ownerless' } });
          (await tx.doc(BindingDoc, native.id)).binding = input;
          const row: Row = { ...input, schemaVersion: 1, nativeId: native.id, tools: change?.tools?.map(t => t.name) ?? [], permissions: change?.permissions ?? [], status: 'queued', cancelRequested: false, reason: change ? 'none' : 'provider_unavailable', answer: null };
          rows.push(row); return RowSchema.parse(row);
        });
        await admit(row);
        return read(input);
      });
    },
    async list(conversationId: string) {
      parse(z.uuid(), conversationId);
      return serial(() => transaction(async (tx, rows) => {
        if (!await ports.registered(tx, conversationId)) fail('not_found');
        const result: TaskView[] = [];
        for (const r of rows.filter(r => r.conversationId === conversationId)) { await find(tx, rows, r); await refreshTask(tx, r); result.push(publicView(r)); }
        return result;
      }));
    },
    async get(value: TaskBinding) { const binding = parse(TaskBindingSchema, value); return serial(() => read(binding)); },
    async cancel(value: TaskBinding) {
      const binding = parse(TaskBindingSchema, value);
      const row = await serial(() => transaction(async (tx, rows) => {
        if (!initialized) fail('runtime_unavailable');
        const r = await find(tx, rows, binding); await refreshTask(tx, r);
        if (live(r)) {
          r.cancelRequested = true;
          if (!await tx.submissionByRequest(r.nativeId as ConversationId, r.requestId)) { r.status = 'cancelled'; r.reason = 'none'; }
        }
        const abort = live(r);
        if (abort) {
          const native = await nativeTasks(tx, r);
          if (native.some(unsafeIntent)) { r.status = 'needs_attention'; r.reason = 'uncertain_effect'; }
        }
        return { row: RowSchema.parse(r), abort, ready: abort && await configuration(tx, r) !== null };
      }));
      // Readers can observe cancelRequested while the native abort is pending.
      if (row.abort) {
        if (row.ready) {
          try { await (await handle(row.row)).abort(context, { background: true }); } catch { fail('runtime_unavailable'); }
        } else {
          const native = await transaction(async (tx, rows) => nativeTasks(tx, await find(tx, rows, binding)));
          for (const t of native) if (t.state.status !== 'terminal') await harness.abortTask(t.id, context);
        }
      }
      return serial(() => read(binding));
    },
  };
}

export async function nativeTasks(tx: Tx, r: Row) {
  const page = await tx.scanTasks({ conversationId: r.nativeId as ConversationId }, TASK_LIMITS.nativeTasks);
  if (page.next) fail('corrupt_registry');
  return page.items;
}
export async function refreshTask(tx: Tx, r: Row) {
  if (!live(r)) return;
  const submission = await tx.submissionByRequest(r.nativeId as ConversationId, r.requestId);
  if (!submission) return;
  if (submission.type !== 'input') fail('corrupt_registry');
  if (submission.status === 'placed' || submission.status === 'done') {
    const user = await tx.entry(submission.entry);
    const message = user?.model?.length === 1 ? user.model[0] : undefined;
    if (user?.conversationId !== r.nativeId || user.kind !== 'pi.user' || message?.role !== 'user' || message.content !== r.content) fail('corrupt_registry');
  }
  const records = await nativeTasks(tx, r);
  if (records.some(t => t.kind === 'pi.tool' && t.state.status === 'terminal' && t.state.outcome.status !== 'completed')) {
    r.status = 'needs_attention'; r.reason = 'uncertain_effect'; return;
  }
  for (const task of records) {
    if (task.kind !== 'pi.tool' || task.state.status !== 'terminal' || task.state.outcome.status !== 'completed') continue;
    const result = task.state.outcome.result;
    if (!result || typeof result !== 'object' || Array.isArray(result) || typeof result.entryId !== 'number') continue;
    const entry = await tx.entry(result.entryId as EntryId);
    if (!entry || entry.conversationId !== r.nativeId || entry.kind !== 'pi.tool-result') fail('corrupt_registry');
    if (entry.model?.some(message => message.role === 'toolResult' && message.isError)) {
      r.status = 'needs_attention'; r.reason = 'uncertain_effect'; return;
    }
  }
  if (submission.status === 'done') {
    const entry = await tx.entry(submission.answer);
    const response = entry?.model?.length === 1 ? entry.model[0] : undefined;
    if (entry?.conversationId === r.nativeId && entry.kind === 'pi.assistant' && response?.role === 'assistant' && response.stopReason === 'stop') {
      const answer = response.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
      if (answer.length <= TASK_LIMITS.answer) { r.answer = answer; r.status = 'completed'; r.reason = 'none'; return; }
    }
    r.status = 'needs_attention'; r.reason = 'result_unavailable';
  } else if (submission.status === 'unanswered') {
    const aborted = records.some(t => t.kind === 'pi.generation' && t.state.status === 'terminal' && t.state.outcome.status === 'aborted');
    r.status = r.cancelRequested && aborted ? 'cancelled' : 'failed';
    r.reason = r.status === 'failed' ? 'native_failed' : 'none';
  } else { r.status = 'running'; }
}
