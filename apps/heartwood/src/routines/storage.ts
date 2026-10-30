import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { defineDoc, defineDocFamily } from '@earendil-works/pi-durable';
import type { Harness, Tx } from '@earendil-works/pi-durable';
import { RoutineScheduleSchema, RoutineSchema, RoutineProposalSchema, OccurrenceSchema, TaskCreateSchema, ExecutionBudgetSchema, PublicTimeSchema, ProactiveErrorSchema } from '@wivyn/accord';
import type { ProactiveError } from '@wivyn/accord';
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const integer = z.number().int().nonnegative().safe();
const ids = z.array(z.uuid()).max(64).refine(v => new Set(v).size === v.length);
export const ceilingSchema = z.strictObject({ tools: z.array(z.string().min(1).max(128)).max(32), identities: z.array(z.string().min(1).max(256)).max(64) }).refine(v => new Set(v.tools).size === v.tools.length && new Set(v.identities).size === v.identities.length);
export const manifestSchema = z.strictObject({ version: z.literal(1), key: z.string().regex(/^[a-f0-9]{64}$/), active: ids, pending: ids, rotation: integer, routines: integer, proposals: integer, events: integer });
export const Manifest = defineDoc<z.infer<typeof manifestSchema>>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.routines', scope: 'session', version: 2,
  migrate(value, version) {
    if (version !== 1) fail('corrupt_store');
    const { privateHistory: obsolete, ...state } = checked(manifestSchema.safeExtend({ privateHistory: z.literal(true).optional() }), value);
    return state;
  },
  initial: () => ({ version: 1, key: randomBytes(32).toString('hex'), active: [], pending: [], rotation: 0, routines: 0, proposals: 0, events: 0 }) });
export const Documents = defineDocFamily<{ json: string | null }, null>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.routines.record', scope: 'session', version: 1, family: true, initial: () => ({ json: null }) });
export const proposalRow = z.strictObject({ preview: RoutineProposalSchema, ceiling: ceilingSchema, inputHash: digest, disposition: z.enum(['pending', 'superseded', 'confirmed']), result: RoutineSchema.nullable() }).refine(p => {
  const { digest: d, expiresAt, ...input } = p.preview;
  return d === hash({ ...p.preview, digest: '0'.repeat(64), ceiling: p.ceiling }) && p.inputHash === hash(input) && (p.disposition === 'confirmed') === (p.result !== null);
}, 'Invalid immutable proposal');
export const routineRow = z.strictObject({ view: RoutineSchema, preview: RoutineProposalSchema, ceiling: ceilingSchema, floor: PublicTimeSchema, unresolved: z.uuid().nullable(), occurrences: integer }).refine(r => {
  const definitionKeys = ['conversationId', 'title', 'content', 'schedule', 'capabilities', 'budget'] as const;
  return r.view.routineId === r.preview.routineId && r.view.revision > r.preview.expectedRevision && definitionKeys.every(k => isDeepStrictEqual(r.view[k], r.preview[k])) && r.preview.digest === hash({ ...r.preview, digest: '0'.repeat(64), ceiling: r.ceiling });
}, 'Invalid routine revision');
export const occurrenceRow = z.strictObject({ view: OccurrenceSchema, key: z.string(), input: TaskCreateSchema, payloadHash: digest, schedule: RoutineScheduleSchema, ceiling: ceilingSchema, budget: ExecutionBudgetSchema,
  evaluations: integer.max(121), lastAttempt: PublicTimeSchema.nullable(), firstKey: z.string(), lastKey: z.string(), count: integer.positive() }).refine(o => o.key.startsWith(`${o.view.routineId}/${o.view.revision}/`) && o.view.occurrenceId === identity('occurrence', o.key) && o.input.taskId === identity('task', o.key) && o.input.requestId === identity('request', o.key) &&
  o.payloadHash === hash({ key: o.key, input: o.input, ceiling: o.ceiling, budget: o.budget, schedule: o.schedule, scheduledAt: o.view.scheduledAt, kind: o.view.kind }) &&
  (['admitted', 'settled'].includes(o.view.status) ? o.view.taskId === o.input.taskId : o.view.taskId === null) && (o.count === 1 || o.view.status === 'missed'), 'Invalid immutable occurrence');
export const receiptRow = z.strictObject({ hash: z.string(), result: z.union([RoutineSchema, OccurrenceSchema]) });
export const eventSchema = z.strictObject({ eventId: z.uuid(), sequence: integer.positive(), conversationId: z.uuid(), at: PublicTimeSchema,
  target: z.union([z.strictObject({ kind: z.literal('routine'), routineId: z.uuid() }), z.strictObject({ kind: z.literal('routine_proposal'), proposalId: z.uuid() })]), taskId: z.uuid().nullable(), routineId: z.uuid() });
export class RoutineError extends Error { constructor(readonly code: ProactiveError) { super(code); } }
export function fail(code: ProactiveError): never { throw new RoutineError(code); }
export function safeError(error: unknown): RoutineError {
  if (error instanceof RoutineError) return error;
  const code = ProactiveErrorSchema.safeParse(error && typeof error === 'object' && 'code' in error ? error.code : null);
  return new RoutineError(code.success ? code.data : 'runtime_unavailable');
}
export function parse<T>(schema: z.ZodType<T>, raw: unknown, code: ProactiveError = 'invalid_input'): T {
  const p = schema.safeParse(raw); if (!p.success) fail(code); return p.data;
}
export function checked<T>(schema: z.ZodType<T>, raw: unknown): T {
  const p = parse(schema, raw, 'corrupt_store'); if (!isDeepStrictEqual(p, raw)) fail('corrupt_store'); return p;
}
export function increment(n: number, by = 1) { if (!Number.isSafeInteger(n + by)) fail('capacity'); return n + by; }
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value);
}
export const hash = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
export function identity(domain: string, key: string) {
  const b = createHash('sha256').update(`wivyn.routines/${domain}/${key}`).digest().subarray(0, 16);
  b[6] = (b[6]! & 15) | 0x50; b[8] = (b[8]! & 63) | 0x80;
  const h = b.toString('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
export async function read<T>(h: Harness, key: string, schema: z.ZodType<T>): Promise<T | null> {
  try {
    const doc = await h.snapshot(Documents, key, context); if (doc === undefined) return null;
    return binding(key, decode(schema, checked(z.strictObject({ json: z.string().nullable() }), doc).json));
  } catch (error) { throw safeError(error); }
}
function binding<T>(key: string, value: T): T {
  if (key.startsWith('proposal/')) {
    if (parse(proposalRow, value, 'corrupt_store').preview.proposalId !== key.slice(9)) fail('corrupt_store');
  } else if (key.startsWith('routine/')) {
    if (parse(routineRow, value, 'corrupt_store').view.routineId !== key.slice(8)) fail('corrupt_store');
  } else if (key.startsWith('occurrence/')) {
    if (parse(occurrenceRow, value, 'corrupt_store').view.occurrenceId !== key.slice(11)) fail('corrupt_store');
  }
  return value;
}
function decode<T>(schema: z.ZodType<T>, json: string | null): T {
  if (typeof json !== 'string') fail('corrupt_store');
  let raw: unknown; try { raw = JSON.parse(json); } catch { fail('corrupt_store'); }
  return checked(schema, raw);
}
export async function get<T>(tx: Tx, key: string, schema: z.ZodType<T>): Promise<T> { return binding(key, decode(schema, checked(z.strictObject({ json: z.string().nullable() }), await tx.doc(Documents, key, null)).json)); }
export async function put(tx: Tx, key: string, value: unknown) { (await tx.doc(Documents, key, null)).json = JSON.stringify(value); }
const pageSchema = z.array(z.uuid()).min(1).max(32);
export async function append(tx: Tx, name: string, count: number, id: string) {
  const key = `catalog/${name}/${Math.floor(count / 32)}`;
  const page = count % 32 ? await get(tx, key, pageSchema) : [];
  if (page.length !== count % 32) fail('corrupt_store'); page.push(id); await put(tx, key, page);
}
const cursorSchema = z.strictObject({ version: z.literal(1), store: z.literal('routines'), filter: z.string(), high: integer, position: integer, expires: integer });
const filteredCursorSchema = z.strictObject({ version: z.literal(2), store: z.literal('routines-filtered'), filter: z.literal('routines'), activeOnly: z.boolean(), high: integer, position: integer, expires: integer });
export async function page<T>(h: Harness, name: string, count: number, key: string, now: number, input: { limit: number; cursor?: string | undefined }, load: (id: string) => Promise<T | null>, filtered?: { activeOnly: boolean }) {
  if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 32) fail('invalid_input');
  const sign = (s: string) => createHmac('sha256', key).update(s).digest('base64url');
  let c: z.infer<typeof cursorSchema> | z.infer<typeof filteredCursorSchema> = filtered
    ? { version: 2, store: 'routines-filtered', filter: 'routines', activeOnly: filtered.activeOnly, high: count, position: 0, expires: now + 900_000 }
    : { version: 1, store: 'routines', filter: name, high: count, position: 0, expires: now + 900_000 };
  if (input.cursor !== undefined) {
    if (input.cursor.length > 512) fail('cursor_invalid');
    const [body, sig, extra] = input.cursor.split('.');
    if (!body || !sig || extra || sig.length !== sign(body).length || Buffer.byteLength(sig) !== Buffer.byteLength(sign(body)) || !timingSafeEqual(Buffer.from(sig), Buffer.from(sign(body)))) fail('cursor_invalid');
    try { c = parse<z.infer<typeof cursorSchema> | z.infer<typeof filteredCursorSchema>>(filtered ? filteredCursorSchema : cursorSchema, JSON.parse(Buffer.from(body, 'base64url').toString()), 'cursor_invalid'); } catch { fail('cursor_invalid'); }
    if (c.filter !== name || ('activeOnly' in c && c.activeOnly !== filtered?.activeOnly) || c.high > count || c.position > c.high) fail('cursor_invalid');
    if (now >= c.expires) fail('cursor_expired');
  }
  const items: T[] = []; const end = Math.min(c.high, c.position + input.limit);
  let cached: string[] = []; let loaded = -1;
  for (; c.position < end; c.position++) {
    const p = Math.floor(c.position / 32);
    if (p !== loaded) { cached = await read(h, `catalog/${name}/${p}`, pageSchema) ?? fail('corrupt_store'); loaded = p; }
    const id = cached[c.position % 32] ?? fail('corrupt_store'); const row = await load(id); if (row !== null) items.push(row);
  }
  const body = Buffer.from(JSON.stringify(c)).toString('base64url');
  return { items, next: c.position === c.high ? null : `${body}.${sign(body)}` };
}
export async function readManifest(h: Harness) {
  try { const m = await h.snapshot(Manifest, context); return m === undefined ? null : checked(manifestSchema, m); }
  catch (error) { throw safeError(error); }
}
export async function hasRoutineHistory(h: Harness) { return (await readManifest(h)) !== null; }
