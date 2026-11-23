import { createHash } from 'node:crypto';
import { ModuleError } from '@wivyn/protocol';
const fingerprint = (scope: unknown) =>
  createHash('sha256').update(JSON.stringify(scope)).digest('hex').slice(0, 16);
export function mindCursor(scope: unknown, position: unknown) {
  return JSON.stringify({ key: fingerprint(scope), position });
}
export function mindPosition(cursor: string | undefined, scope: unknown): unknown {
  if (cursor === undefined) return null;
  try {
    const value = JSON.parse(cursor) as { key?: unknown; position?: unknown };
    if (value.key !== fingerprint(scope) || !Object.hasOwn(value, 'position')) throw new Error();
    return value.position;
  } catch {
    throw new ModuleError('invalid_cursor');
  }
}
