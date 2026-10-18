import { ordinaryNativeConversation } from './native-provenance.js';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Harness, ConversationId } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { ReviewedTaskAdmissionSchema, TaskLifecycleSchema } from '@wivyn/contracts';
import type { TaskAdmissionComparison } from '@wivyn/contracts';
import { TaskRecords, TaskManifestDoc, TaskIdentities, TaskCatalog, TaskOrigins, RecordSchema, ManifestSchema, occupied, refuse, validate } from './storage.js';
import { BindingDoc, publicView } from './service.js';

/** Direct keyed reads only. Caller holds the SAME queue as admission; never call history.task. */
export async function compareAdmission(harness: Harness, raw: unknown, registered: (id: string) => Promise<boolean>): Promise<TaskAdmissionComparison> {
  const input = validate(ReviewedTaskAdmissionSchema, raw, 'invalid_input');
  if (!await registered(input.conversationId)) refuse('not_found');
  const identity = async (key: string) => {
    const d = await harness.snapshot(TaskIdentities, key, context);
    if (d === undefined) return null;
    return validate(z.strictObject({ taskId: z.uuid().nullable() }), d).taskId;
  };
  const task = await identity(`task/${input.taskId}`);
  const request = await identity(`request/${input.conversationId}/${input.requestId}`);
  if (task !== null && task !== input.taskId || request !== null && request !== input.taskId) refuse('conflict');
  const stored = await harness.snapshot(TaskRecords, input.taskId, context);
  const m = await harness.snapshot(TaskManifestDoc, context);
  if (m !== undefined) validate(ManifestSchema, m);
  if (!task && !request) {
    if (stored !== undefined || m?.active.includes(input.taskId)) refuse('corrupt_store');
    return { input, disposition: 'absent' };
  }
  if (!task || !request || !m || !stored?.value) refuse('corrupt_store');
  const r = validate(RecordSchema, stored.value);
  validate(TaskLifecycleSchema, { task: publicView(r.row), ...r.lifecycle });
  if (r.row.taskId !== input.taskId || !await ordinaryNativeConversation(harness, r.row.nativeId as ConversationId, context)) refuse('corrupt_store');
  const b = await harness.snapshot(BindingDoc, r.row.nativeId as ConversationId, context);
  const original = { taskId: r.row.taskId, conversationId: r.row.conversationId, requestId: r.row.requestId, content: r.row.content };
  if (!isDeepStrictEqual(b?.binding, original) || await identity(`native/${r.row.nativeId}`) !== input.taskId) refuse('corrupt_store');
  const catalog = await harness.snapshot(TaskCatalog, String(Math.floor(r.position / 32)), context);
  const origin = await harness.snapshot(TaskOrigins, r.row.conversationId, context);
  const page = await harness.snapshot(TaskCatalog, `${r.row.conversationId}/${Math.floor(r.originPosition / 32)}`, context);
  if (r.position >= m.count || catalog?.ids.length !== Math.min(32, m.count - Math.floor(r.position / 32) * 32) || catalog.ids[r.position % 32] !== input.taskId || !origin || !Number.isSafeInteger(origin.count) || r.originPosition >= origin.count || page?.ids.length !== Math.min(32, origin.count - Math.floor(r.originPosition / 32) * 32) || page.ids[r.originPosition % 32] !== input.taskId) refuse('corrupt_store');
  validate(z.array(z.uuid()).max(32).refine(ids => new Set(ids).size === ids.length), catalog.ids);
  validate(z.array(z.uuid()).max(32).refine(ids => new Set(ids).size === ids.length), page.ids);
  if (occupied(r) !== m.active.includes(input.taskId) || new Set(r.receipts.map(v => v.dispatchId)).size !== r.receipts.length) refuse('corrupt_store');
  for (const kind of ['model_request', 'tool_call'] as const) if (r.receipts.filter(v => v.kind === kind).some((v, i) => v.ordinal !== i + 1)) refuse('corrupt_store');
  const e = r.lifecycle.execution;
  if (!e || r.lastObserved === null || Date.parse(e.deadline) !== Date.parse(e.startsAt) + e.limit.durationMs || r.receipts.filter(v => v.kind === 'model_request').length !== e.modelRequests || r.receipts.filter(v => v.kind === 'tool_call').length !== e.toolCalls) refuse('corrupt_store');
  const { capabilities, budget, retryOf, ...definition } = input;
  if (!isDeepStrictEqual(definition, original) || !isDeepStrictEqual(budget, e.limit) || retryOf !== r.lifecycle.retryOf || r.routineId !== null || r.occurrenceId !== null || r.occurrence !== null || r.admissionHash !== null || !r.reviewDigest || r.reviewDigest !== createHash('sha256').update(JSON.stringify(capabilities)).digest('hex')) refuse('conflict');
  return { input, disposition: 'matched' };
}
