import { randomBytes, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { defineDoc, defineDocFamily } from '@earendil-works/pi-durable';
import type { Harness, Tx, ConversationId } from '@earendil-works/pi-durable';
import { DEFAULT_EXECUTION_BUDGET, TaskLifecycleSchema, TaskResultSchema, InboxItemSchema, OccurrenceSchema } from '@wivyn/accord';
import type { ExecutionBudget, ProactiveError } from '@wivyn/accord';
import type { DurableEvent } from '../proactive-ports.js';
import { BackgroundTasksDoc, BindingDoc, checked, RowSchema, publicView } from './service.js';
import type { Row } from './service.js';
import { taskResultSources } from './result-evidence.js';

export class TaskLifecycleError extends Error { constructor(readonly code: ProactiveError) { super(code); } }
export function refuse(code: ProactiveError): never { throw new TaskLifecycleError(code); }
export function validate<T>(schema: z.ZodType<T>, value: unknown, code: ProactiveError = 'corrupt_store'): T {
  const result = schema.safeParse(value); if (!result.success) refuse(code); return result.data;
}
const integer = z.number().int().nonnegative().safe();
export const ManifestSchema = z.strictObject({ version: z.literal(2), key: z.string().regex(/^[a-f0-9]{64}$/), store: z.uuid(), count: integer, events: integer, active: z.array(z.uuid()).max(4).refine(v => new Set(v).size === v.length) });
export type Manifest = z.infer<typeof ManifestSchema>;
export const TaskManifestDoc = defineDoc<Manifest>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.tasks.manifest', version: 2, scope: 'session', initial: () => ({ version: 2, key: randomBytes(32).toString('hex'), store: randomUUID(), count: 0, events: 0, active: [] }) });
const ReceiptSchema = z.strictObject({ dispatchId: z.uuid(), payloadHash: z.string().regex(/^[a-f0-9]{64}$/), nativeTaskId: z.number().int().positive().safe(), kind: z.enum(['model_request', 'tool_call']), ordinal: z.number().int().positive().max(128) });
const { task: _taskSchema, ...metadata } = TaskLifecycleSchema.shape;
export const RecordSchema = z.strictObject({ row: RowSchema, occurrence: OccurrenceSchema.nullable(), position: integer, originPosition: integer, lifecycle: z.strictObject(metadata), routineId: z.uuid().nullable(), occurrenceId: z.uuid().nullable(), admissionHash: z.string().nullable(), reviewDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable().default(null), lastObserved: z.number().int().nonnegative().safe().nullable(), receipts: z.array(ReceiptSchema).max(160), notified: z.array(z.enum(['completed', 'failed', 'cancelled', 'needs_attention'])).max(4), closeRequest: z.uuid().nullable() });
export type Record = z.infer<typeof RecordSchema>;
export const DurableTaskEventSchema = z.strictObject({ eventId: z.uuid(), sequence: z.number().int().positive().safe(), conversationId: z.uuid(), at: z.iso.datetime({ precision: 3 }), target: InboxItemSchema.shape.target, taskId: z.uuid().nullable(), routineId: z.uuid().nullable() });
export const TaskRecords = defineDocFamily<{ value: Record | null }, null>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.tasks.record', version: 2, scope: 'session', family: true, initial: () => ({ value: null }) });
export const TaskIdentities = defineDocFamily<{ taskId: string | null }, null>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.tasks.identity', version: 2, scope: 'session', family: true, initial: () => ({ taskId: null }) });
export const TaskCatalog = defineDocFamily<{ ids: string[] }, null>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.tasks.catalog', version: 2, scope: 'session', family: true, initial: () => ({ ids: [] }) });
export const TaskOrigins = defineDocFamily<{ count: number }, null>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.tasks.origin', version: 2, scope: 'session', family: true, initial: () => ({ count: 0 }) });
export const TaskEvents = defineDocFamily<{ items: DurableEvent[] }, null>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.tasks.events', version: 2, scope: 'session', family: true, initial: () => ({ items: [] }) });
export const TaskResults = defineDocFamily<{ value: ReturnType<typeof TaskResultSchema.parse> | null }, null>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.tasks.result', version: 2, scope: 'session', family: true, initial: () => ({ value: null }) });
export const occupied = (r: Record) => ['queued', 'running'].includes(r.row.status) || (r.row.status === 'needs_attention' && r.lifecycle.attentionClosedAt === null);
export const identityKeys = (r: Record) => [`task/${r.row.taskId}`, `request/${r.row.conversationId}/${r.row.requestId}`, `native/${r.row.nativeId}`, ...(r.occurrenceId ? [`occurrence/${r.occurrenceId}`] : [])];
export function initialRecord(row: Row, now: number, upgraded: boolean, budget: ExecutionBudget = DEFAULT_EXECUTION_BUDGET): Record {
  const active = ['queued', 'running', 'needs_attention'].includes(row.status);
  return { row, occurrence: null, position: 0, originPosition: 0, routineId: null, occurrenceId: null, admissionHash: null, reviewDigest: null, lastObserved: active ? now : null, receipts: [], notified: [], closeRequest: null, lifecycle: {
    resultId: null, archived: false, attentionClosedAt: null, retryOf: null, createdAt: upgraded ? null : new Date(now).toISOString(), settledAt: null,
    execution: active ? { scope: upgraded ? 'since_upgrade' : 'since_admission', startsAt: new Date(now).toISOString(), limit: { ...budget }, modelRequests: 0, toolCalls: 0, deadline: new Date(now + budget.durationMs).toISOString(), stopped: row.status === 'needs_attention' || row.cancelRequested } : null,
  } };
}
export async function manifest(tx: Tx) { const m = await tx.doc(TaskManifestDoc); validate(ManifestSchema, m); return m; }
export async function record(tx: Tx, id: string): Promise<Record> {
  const doc = await tx.doc(TaskRecords, id, null); if (!doc.value) refuse('corrupt_store');
  validate(RecordSchema, doc.value); validate(TaskLifecycleSchema, { task: publicView(doc.value.row), ...doc.value.lifecycle }); if (doc.value.row.taskId !== id) refuse('corrupt_store');
  const r = doc.value; const e = r.lifecycle.execution;
  if ((r.routineId === null) !== (r.occurrenceId === null) || (r.occurrenceId === null) !== (r.admissionHash === null) || new Set(r.receipts.map(c => c.dispatchId)).size !== r.receipts.length) refuse('corrupt_store');
  if (e) {
    if (r.lastObserved === null || Date.parse(e.deadline) !== Date.parse(e.startsAt) + e.limit.durationMs) refuse('corrupt_store');
    for (const [kind, count] of [['model_request', e.modelRequests], ['tool_call', e.toolCalls]] as const) {
      const receipts = r.receipts.filter(c => c.kind === kind);
      if (receipts.length !== count || receipts.some((c, i) => c.ordinal !== i + 1)) refuse('corrupt_store');
    }
  } else if (r.receipts.length) refuse('corrupt_store');
  return r;
}
export async function lookup(tx: Tx, key: string) { const d = await tx.doc(TaskIdentities, key, null); if (d.taskId !== null) validate(z.uuid(), d.taskId); return d.taskId; }
export async function verify(tx: Tx, r: Record) {
  const native = await tx.conversation(r.row.nativeId as ConversationId);
  if (!native || native.owner || native.parent) refuse('corrupt_store');
  const b = (await tx.doc(BindingDoc, native.id)).binding;
  if (!isDeepStrictEqual(b, { taskId: r.row.taskId, conversationId: r.row.conversationId, requestId: r.row.requestId, content: r.row.content })) refuse('corrupt_store');
  for (const key of identityKeys(r)) if (await lookup(tx, key) !== r.row.taskId) refuse('corrupt_store');
  const m = await manifest(tx);
  if (occupied(r) !== m.active.includes(r.row.taskId) || r.position >= m.count || await catalogId(tx, r.position, m.count) !== r.row.taskId) refuse('corrupt_store');
  const count = (await tx.doc(TaskOrigins, r.row.conversationId, null)).count;
  if (!Number.isSafeInteger(count) || r.originPosition >= count) refuse('corrupt_store');
  const ids = (await tx.doc(TaskCatalog, `${r.row.conversationId}/${Math.floor(r.originPosition / 32)}`, null)).ids;
  if (ids.length !== Math.min(32, count - Math.floor(r.originPosition / 32) * 32) || ids[r.originPosition % 32] !== r.row.taskId) refuse('corrupt_store');
}
export async function catalogId(tx: Tx, position: number, count: number) {
  const ids = (await tx.doc(TaskCatalog, String(Math.floor(position / 32)), null)).ids;
  validate(z.array(z.uuid()).max(32).refine(v => new Set(v).size === v.length), ids);
  if (ids.length !== Math.min(32, count - Math.floor(position / 32) * 32)) refuse('corrupt_store');
  return ids[position % 32] ?? refuse('corrupt_store');
}
export async function publish(tx: Tx, m: Manifest, r: Record, now: number) {
  const row = r.row;
  if (row.status === 'completed' && r.lifecycle.resultId === null) {
    r.lifecycle.resultId = row.taskId;
    (await tx.doc(TaskResults, row.taskId, null)).value = TaskResultSchema.parse({ resultId: row.taskId, taskId: row.taskId, conversationId: row.conversationId, requestId: row.requestId, routineId: r.routineId, occurrenceId: r.occurrenceId, answer: row.answer, committedAt: null, ...await taskResultSources(tx, row) });
  }
  if (!occupied(r)) { m.active = m.active.filter(id => id !== row.taskId); if (r.lifecycle.execution) r.lifecycle.execution.stopped = true; }
  if (row.status === 'queued' || row.status === 'running') return;
  if (!r.notified.includes(row.status)) {
    if (!Number.isSafeInteger(m.events + 1)) refuse('capacity');
    const page = await tx.doc(TaskEvents, String(Math.floor(m.events / 32)), null);
    if (page.items.length !== m.events % 32) refuse('corrupt_store');
    page.items.push({ eventId: randomUUID(), sequence: ++m.events, conversationId: row.conversationId, at: new Date(now).toISOString(), target: row.status === 'completed' ? { kind: 'result', resultId: row.taskId } : { kind: 'attention', taskId: row.taskId }, taskId: row.taskId, routineId: r.routineId });
    r.notified.push(row.status);
  }
  validate(TaskLifecycleSchema, { task: publicView(row), ...r.lifecycle });
}
export async function append(tx: Tx, m: Manifest, r: Record, now: number) {
  if (!Number.isSafeInteger(m.count + 1) || (occupied(r) && m.active.length >= 4)) refuse('capacity');
  for (const key of identityKeys(r)) { const i = await tx.doc(TaskIdentities, key, null); if (i.taskId !== null) refuse('conflict'); i.taskId = r.row.taskId; }
  const origin = await tx.doc(TaskOrigins, r.row.conversationId, null);
  validate(integer, origin.count); if (!Number.isSafeInteger(origin.count + 1)) refuse('capacity');
  r.position = m.count; r.originPosition = origin.count;
  const d = await tx.doc(TaskRecords, r.row.taskId, null); if (d.value) refuse('conflict'); d.value = r;
  const page = await tx.doc(TaskCatalog, String(Math.floor(m.count / 32)), null);
  if (page.ids.length !== m.count % 32) refuse('corrupt_store'); page.ids.push(r.row.taskId); m.count++;
  const originPage = await tx.doc(TaskCatalog, `${r.row.conversationId}/${Math.floor(origin.count / 32)}`, null);
  if (originPage.ids.length !== origin.count % 32) refuse('corrupt_store');
  originPage.ids.push(r.row.taskId); origin.count++;
  if (occupied(r)) m.active.push(r.row.taskId);
  await publish(tx, m, d.value, now);
}
/** Snapshot absence first: tx.doc would create a sticky document on a read. */
export async function migrateTaskStorage(harness: Harness, now = Date.now()) {
  const present = await harness.snapshot(TaskManifestDoc, context);
  if (present !== undefined) { validate(ManifestSchema, present); return; }
  const old = await harness.snapshot(BackgroundTasksDoc, context); if (old === undefined) return;
  checked(old);
  await harness.commit(async tx => {
    const m = await manifest(tx); if (m.count) refuse('corrupt_store');
    for (const row of checked(await tx.doc(BackgroundTasksDoc)).tasks) {
      const r = initialRecord(row, now, true);
      await append(tx, m, r, now); await verify(tx, r);
    }
  }, context);
}

export async function hasTaskLifecycleHistory(harness: Harness) {
  const value = await harness.snapshot(TaskManifestDoc, context);
  if (value === undefined) return false; validate(ManifestSchema, value); return true;
}
