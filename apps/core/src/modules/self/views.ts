import { ModuleError, type self, type DispositionView } from '@wivyn/protocol';
import type { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import type { ModuleContext } from '../../runtime/module.js';
import { mindCursor, mindPosition } from '../../runtime/mind-cursor.js';
export const SELF_VIEW_SCHEMA = `CREATE INDEX dispositions_view ON dispositions(status,id);CREATE INDEX narrative_live ON narrative(live_from DESC,id DESC);CREATE INDEX relationship_live ON relationship(live_from DESC,id DESC);`;
export function selfViews(db: () => DatabaseSync, ctx: ModuleContext) {
  return {
    async portrait({ cursor }: z.input<typeof self.methods.portrait.input>) {
      const position = mindPosition(cursor, ['portrait']);
      if (position !== null && typeof position !== 'string') throw new ModuleError('invalid_cursor');
      const now = ctx.now();
      const narrative = String(
        db()
          .prepare(
            'SELECT text FROM narrative WHERE live_from<=? OR (updated_at IS NOT NULL AND updated_at<=?) ORDER BY id DESC LIMIT 1',
          )
          .get(now, now)?.text ?? '',
      );
      const summary = String(
        db()
          .prepare(
            'SELECT summary FROM relationship WHERE live_from<=? OR (updated_at IS NOT NULL AND updated_at<=?) ORDER BY id DESC LIMIT 1',
          )
          .get(now, now)?.summary ?? '',
      );
      const rows = db()
        .prepare(
          "SELECT id,kind,statement,status FROM dispositions WHERE status='held' AND id>? ORDER BY id LIMIT 101",
        )
        .all((position as string | null) ?? '');
      return {
        narrative,
        relationship: { summary },
        dispositions: rows
          .slice(0, 100)
          .map(row => ({
            id: String(row.id),
            kind: row.kind as DispositionView['kind'],
            statement: String(row.statement),
            status: 'held' as const,
          })),
        next: rows.length > 100 ? mindCursor(['portrait'], String(rows[99]!.id)) : null,
      };
    },
  };
}
