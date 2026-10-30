import { randomBytes, createHmac, timingSafeEqual } from 'node:crypto';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { defineDoc, defineDocFamily, type Harness, type Tx } from '@earendil-works/pi-durable';
import { z } from 'zod';
import { InboxItemSchema, ResidentSettingsSchema, type ProactiveError } from '@wivyn/accord';

export class InboxError extends Error {
  constructor(readonly code: ProactiveError) { super(code); }
}
export function parse<T>(schema: z.ZodType<T>, value: unknown, code: ProactiveError = 'corrupt_store'): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new InboxError(code);
  return result.data;
}
const integer = z.number().int().nonnegative().safe();
export const ManifestSchema = z.strictObject({
  version: z.literal(1), key: z.string().regex(/^[a-f0-9]{64}$/), count: integer,
  consumed: z.strictObject({ tasks: integer, routines: integer }),
  settings: ResidentSettingsSchema, notified: integer,
}).refine(v => v.notified <= v.count);
export const InboxManifest = defineDoc<z.infer<typeof ManifestSchema>>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.inbox.manifest', scope: 'session', version: 2,
  migrate(value, version) {
    if (version !== 1) throw new InboxError('corrupt_store');
    const { privateHistory: obsolete, ...state } = parse(ManifestSchema.safeExtend({ privateHistory: z.literal(true).optional() }), value);
    return state;
  },
  initial: () => ({ version: 1, key: randomBytes(32).toString('hex'), count: 0, consumed: { tasks: 0, routines: 0 },
    settings: { enabled: false, notifications: false }, notified: 0 }) });
export const RowSchema = z.strictObject({ item: InboxItemSchema, source: z.enum(['tasks', 'routines']), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  notification: z.enum(['pending', 'claimed', 'sent', 'failed']) });
export const InboxRows = defineDocFamily<{ row: z.infer<typeof RowSchema> | null }, null>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.inbox.item', scope: 'session', version: 1, family: true, initial: () => ({ row: null }) });
const CatalogSchema = z.strictObject({ ids: z.array(z.uuid()).min(1).max(32) }).refine(v => new Set(v.ids).size === v.ids.length);
export const InboxCatalog = defineDocFamily<{ ids: string[] }, null>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.inbox.catalog', scope: 'session', version: 1, family: true, initial: () => ({ ids: [] }) });
export async function manifest(h: Harness) {
  const value = await h.snapshot(InboxManifest, context);
  return value === undefined ? null : parse(ManifestSchema, value);
}
export async function hasInboxHistory(h: Harness) { return (await manifest(h)) !== null; }
export async function row(h: Harness, id: string) {
  const value = await h.snapshot(InboxRows, id, context);
  if (value === undefined) return null;
  const result = parse(RowSchema, value.row);
  if (result.item.itemId !== id || result.item.eventId !== id) throw new InboxError('corrupt_store');
  return result;
}
export async function liveRow(tx: Tx, id: string) {
  const value = await tx.doc(InboxRows, id, null);
  const parsed = parse(RowSchema, value.row);
  if (parsed.item.itemId !== id || parsed.item.eventId !== id) throw new InboxError('corrupt_store');
  return value.row!;
}
export async function catalogId(h: Harness, position: number, count: number) {
  const page = Math.floor(position / 32);
  const value = parse(CatalogSchema, await h.snapshot(InboxCatalog, String(page), context));
  const expected = Math.min(32, count - page * 32);
  // A tail may grow after the manifest snapshot; existing positions are immutable.
  if (value.ids.length < expected || !value.ids[position % 32]) throw new InboxError('corrupt_store');
  return value.ids[position % 32]!;
}
const CursorSchema = z.strictObject({ v: z.literal(1), store: z.literal('inbox'), filter: z.boolean(), high: integer, position: integer, expires: integer })
  .refine(v => v.position <= v.high);
const FilteredCursorSchema = z.strictObject({ v: z.literal(2), store: z.literal('inbox-filtered'), filter: z.boolean(), unreadOnly: z.boolean(), high: integer, position: integer, expires: integer })
  .refine(v => v.position <= v.high);
export type FilteredCursor = z.infer<typeof FilteredCursorSchema>;
export type Cursor = z.infer<typeof CursorSchema>;
const sign = (body: string, key: string) => createHmac('sha256', Buffer.from(key, 'hex')).update(body).digest('base64url');
export function encodeCursor(value: Cursor | FilteredCursor, key: string) {
  const body = Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${body}.${sign(body, key)}`;
}
export function decodeCursor(token: string, key: string, hidden: boolean, count: number, now: number): Cursor {
  return decode(token, key, hidden, count, now, CursorSchema);
}
export function decodeFilteredCursor(token: string, key: string, hidden: boolean, unreadOnly: boolean, count: number, now: number): FilteredCursor {
  const value = decode(token, key, hidden, count, now, FilteredCursorSchema);
  if (value.unreadOnly !== unreadOnly) throw new InboxError('cursor_invalid');
  return value;
}
function decode<T extends Cursor | FilteredCursor>(token: string, key: string, hidden: boolean, count: number, now: number, schema: z.ZodType<T>): T {
  try {
    const [body, signature, extra] = token.split('.');
    if (!body || !signature || extra || token.length > 512) throw new InboxError('cursor_invalid');
    const expected = sign(body, key);
    if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new InboxError('cursor_invalid');
    const value = parse(schema, JSON.parse(Buffer.from(body, 'base64url').toString()), 'cursor_invalid');
    if (value.filter !== hidden || value.high > count) throw new InboxError('cursor_invalid');
    if (now >= value.expires) throw new InboxError('cursor_expired');
    return value;
  } catch (error) {
    if (error instanceof InboxError) throw error;
    throw new InboxError('cursor_invalid');
  }
}
