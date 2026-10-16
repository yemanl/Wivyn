import { createHmac, timingSafeEqual, createHash } from 'node:crypto';
import { z } from 'zod';
import { TaskSummarySchema } from '@wivyn/contracts';
import type { TaskSummary } from '@wivyn/contracts';
import { publicView } from './service.js';
import { refuse, validate } from './storage.js';
import type { Manifest, Record } from './storage.js';
const Cursor = z.strictObject({ v: z.literal(1), store: z.uuid(), filter: z.string().length(64), high: z.number().int().nonnegative().safe(), position: z.number().int().nonnegative().safe(), expires: z.number().int().nonnegative().safe() });
export type CursorState = z.infer<typeof Cursor>;
export function summary(r: Record): TaskSummary {
  let preview = r.row.content.slice(0, 240);
  if (preview.length === 240 && /[\uD800-\uDBFF]$/.test(preview) && /[\uDC00-\uDFFF]/.test(r.row.content[240] ?? '')) preview = preview.slice(0, -1);
  const t = publicView(r.row);
  return TaskSummarySchema.parse({ taskId: t.taskId, conversationId: t.conversationId, requestId: t.requestId, status: t.status, cancelRequested: t.cancelRequested, reason: t.reason, preview, ...r.lifecycle });
}
export const filterDigest = (origin: string, archived: boolean) => createHash('sha256').update(JSON.stringify([origin, archived])).digest('hex');
const sign = (m: Manifest, body: string) => createHmac('sha256', Buffer.from(m.key, 'hex')).update(body).digest('base64url');
export function encode(m: Manifest, c: CursorState) { const body = Buffer.from(JSON.stringify(c)).toString('base64url'); return `${body}.${sign(m, body)}`; }
export function decode(m: Manifest, token: string, filter: string, now: number) {
  try {
    const [body, signature, extra] = token.split('.');
    if (!body || !signature || extra !== undefined || signature.length !== 43 || !timingSafeEqual(Buffer.from(signature), Buffer.from(sign(m, body)))) refuse('cursor_invalid');
    const c = validate(Cursor, JSON.parse(Buffer.from(body, 'base64url').toString()), 'cursor_invalid');
    if (c.store !== m.store || c.filter !== filter || c.high > m.count || c.position > c.high || c.position === 0) refuse('cursor_invalid');
    if (now >= c.expires) refuse('cursor_expired');
    return c;
  } catch (e) { if (e instanceof Error && e.message === 'cursor_expired') throw e; refuse('cursor_invalid'); }
}
