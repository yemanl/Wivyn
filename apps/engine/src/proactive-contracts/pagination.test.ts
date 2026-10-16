import assert from 'node:assert/strict';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { test } from 'node:test';
import { z } from 'zod';

// Synthetic catalog seam: B/C own production schema validation and native page reads.
const Cursor = z.strictObject({ version: z.literal(1), store: z.literal('synthetic'), filter: z.string(),
  high: z.number().int().nonnegative().safe(), position: z.number().int().nonnegative().safe(), expires: z.number().int().safe() });
const key = 'synthetic-test-key-never-production';
const sign = (s: string) => createHmac('sha256', key).update(s).digest('base64url');
function encode(c: z.infer<typeof Cursor>) { const body = Buffer.from(JSON.stringify(c)).toString('base64url'); return `${body}.${sign(body)}`; }
function decode(token: string, filter: string, count: number, now: number) {
  const [body, signature, extra] = token.split('.');
  if (!body || !signature || extra || signature.length !== sign(body).length || !timingSafeEqual(Buffer.from(signature), Buffer.from(sign(body)))) throw new Error('cursor_invalid');
  const c = Cursor.parse(JSON.parse(Buffer.from(body, 'base64url').toString()));
  if (c.filter !== filter || c.position > c.high || c.high > count) throw new Error('cursor_invalid');
  if (now >= c.expires) throw new Error('cursor_expired');
  return c;
}
test('authenticated high-water paging: bounded empty filtered pages, append, mutable state and invalid cursors', () => {
  const catalog = Array.from({ length: 100 }, (_, id) => ({ id, archived: id < 32 }));
  const initial = { version: 1 as const, store: 'synthetic' as const, filter: 'archived=false', high: catalog.length, position: 0, expires: 900_000 };
  const token = encode(initial);
  catalog.push({ id: 100, archived: false });
  let cursor = decode(token, initial.filter, catalog.length, 1);
  const page = () => {
    const visited = catalog.slice(cursor.position, Math.min(cursor.high, cursor.position + 32));
    cursor.position += visited.length;
    return { items: visited.filter(r => !r.archived), next: cursor.position === cursor.high ? null : encode(cursor) };
  };
  const empty = page(); assert.equal(empty.items.length, 0); assert.ok(empty.next);
  catalog[32]!.archived = true; // fields are current, membership high-water is fixed
  cursor = decode(empty.next!, initial.filter, catalog.length, 2);
  const ids: number[] = [];
  do { ids.push(...page().items.map(r => r.id)); } while (cursor.position < cursor.high);
  assert.equal(ids.length, 67); assert.equal(new Set(ids).size, 67); assert.ok(!ids.includes(100));
  assert.throws(() => decode(`${token}x`, initial.filter, 101, 1), /cursor_invalid/);
  assert.throws(() => decode(token, 'archived=true', 101, 1), /cursor_invalid/);
  assert.throws(() => decode(token, initial.filter, 101, 900_000), /cursor_expired/);
  assert.throws(() => decode(encode({ ...initial, position: 101 }), initial.filter, 101, 1), /cursor_invalid/);
  assert.throws(() => decode(encode({ ...initial, high: 102 }), initial.filter, 101, 1), /cursor_invalid/);
});
