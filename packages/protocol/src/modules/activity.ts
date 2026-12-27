import { z } from 'zod';
import { defineContract } from '../wire/contract.js';

export const ACTIVITY_LIMITS = { text: 8192, requests: 16, tools: 32, bufferedEvents: 8, wireBytes: 1_000_000 } as const;
const uuid = z.uuid();
const counter = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const text = z.object({ text: z.string().max(ACTIVITY_LIMITS.text), truncated: z.boolean() }).strict();
export const ActivityToolNameSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);
export const ActivityToolSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{32}$/),
  name: ActivityToolNameSchema,
  status: z.enum(['pending', 'running', 'completed', 'failed', 'unavailable']),
}).strict();
export const ActivityRequestSchema = z.discriminatedUnion('status', [
  z.object({ requestId: uuid, status: z.literal('pending') }).strict(),
  z.object({ requestId: uuid, status: z.literal('committed'), answer: text }).strict(),
  z.object({ requestId: uuid, status: z.literal('failed'), code: z.literal('execution_failed') }).strict(),
  z.object({ requestId: uuid, status: z.literal('cancelled') }).strict(),
]);
export const ActivityProjectionSchema = z.object({
  status: z.enum(['idle', 'queued', 'running', 'tools', 'retrying', 'failed', 'cancelled']),
  provisional: text.nullable(),
  activeRequestId: uuid.optional(),
  tools: z.array(ActivityToolSchema).max(ACTIVITY_LIMITS.tools),
  requests: z.array(ActivityRequestSchema).max(ACTIVITY_LIMITS.requests),
  windowed: z.boolean(),
}).strict().superRefine((value, ctx) => {
  for (const [field, ids] of [ ['tools', value.tools.map(item => item.id)], ['requests', value.requests.map(item => item.requestId)] ] as const) {
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', path: [field], message: 'Duplicate identity' });
  }
});
const envelope = { schemaVersion: z.literal(1), conversationId: uuid, streamId: uuid, seq: counter, snapshotGeneration: uuid };
export const ActivityEventSchema = z.discriminatedUnion('kind', [
  z.object({ ...envelope, kind: z.literal('snapshot'), seq: z.literal(1), projection: ActivityProjectionSchema }).strict(),
  z.object({ ...envelope, kind: z.literal('update'), projection: ActivityProjectionSchema }).strict(),
  z.object({ ...envelope, kind: z.literal('resync_required'), reason: z.enum(['overflow', 'upstream_replaced', 'unavailable']) }).strict(),
]);
export type ActivityProjection = z.infer<typeof ActivityProjectionSchema>;
export type ActivityEvent = z.infer<typeof ActivityEventSchema>;
export type ActivityTool = z.infer<typeof ActivityToolSchema>;

/** Validate at every private transport boundary before publishing a value. */
export function parseActivityEvent(input: unknown): ActivityEvent {
  // Bound serialization before Zod traverses untrusted IPC data. Transport must also bound raw bytes before decoding.
  const encoded = JSON.stringify(input);
  if (!encoded || new TextEncoder().encode(encoded).length > ACTIVITY_LIMITS.wireBytes) throw new Error('Invalid activity event');
  return ActivityEventSchema.parse(input);
}

const stream = z.strictObject({ streamId: z.uuid() });

/** The live activity of one conversation, attached by the window that shows it. */
export const activity = defineContract({
  name: 'activity',
  methods: {
    attach: { input: z.strictObject({ conversationId: z.uuid() }), output: stream },
    poll: { input: stream, output: z.array(ActivityEventSchema).max(ACTIVITY_LIMITS.bufferedEvents) },
    detach: { input: stream, output: z.null() },
  },
});
