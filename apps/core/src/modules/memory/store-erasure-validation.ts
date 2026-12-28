import type { DatabaseSync } from 'node:sqlite';
import type { MindValue, Op } from '../../runtime/mind.js';
import { canonical } from '../../runtime/mind-store.js';
import { forgetting } from './forgetting.js';

export function isValidTurnsTombstone(row: Record<string, MindValue>): boolean {
  if (String(row.scope ?? '') !== 'turns') return false;
  if (typeof row.spans !== 'string' || !row.spans) return false;
  try {
    const parsed: unknown = JSON.parse(row.spans);
    return (
      Array.isArray(parsed) &&
      parsed.length > 0 &&
      parsed.every(
        item =>
          Array.isArray(item) &&
          item.length === 2 &&
          typeof item[0] === 'string' &&
          item[0].length > 0 &&
          typeof item[1] === 'string' &&
          item[1].length > 0,
      )
    );
  } catch {
    return false;
  }
}

export function validateErasureChangeset(
  db: DatabaseSync,
  ops: readonly Op[],
  rejected: { op: Op; reason: string }[],
): void {
  const tombstones = ops.filter(op => op.op === 'tombstones');
  const marker = tombstones[0];
  const row = marker?.after as Record<string, MindValue> | null;
  if (!marker || tombstones.length !== 1 || marker.before !== null ||
      !row || typeof row !== 'object' || Array.isArray(row) || !isValidTurnsTombstone(row) ||
      typeof row.id !== 'string' || typeof row.created_at !== 'number') {
    for (const op of ops) rejected.push({ op, reason: 'erasure_operation_forbidden' });
    return;
  }

  // Reconstruct every affected image from the pre-apply database. Compare the complete
  // multiset so grouping/order may vary but no fact or testimony can change destinations.
  const pairs = JSON.parse(String(row.spans)) as [string, string][];
  const turns = pairs.map(([conversationId, requestId]) => ({ conversationId, requestId }));
  const expected = forgetting({ db }, row.id)({ turns }, row.created_at).ops;
  const image = ({ op, id, before, after }: Op) => canonical([op, id, before, after]);
  const pending = new Map<string, number>();
  for (const op of expected) {
    const key = image(op);
    pending.set(key, (pending.get(key) ?? 0) + 1);
  }
  for (const op of ops) {
    const key = image(op);
    const count = pending.get(key);
    if (!count) rejected.push({ op, reason: 'erasure_operation_forbidden' });
    else if (count === 1) pending.delete(key);
    else pending.set(key, count - 1);
  }
  if (pending.size) rejected.push({ op: marker, reason: 'incomplete_erasure' });
}
