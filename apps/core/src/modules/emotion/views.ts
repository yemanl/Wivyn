import { ModuleError, type emotion, type ConcernView } from '@wivyn/protocol';
import type { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import type { ModuleContext } from '../../runtime/module.js';
import { localDay } from '../../runtime/local-day.js';
import { mindCursor, mindPosition } from '../../runtime/mind-cursor.js';
export const EMOTION_VIEW_SCHEMA = `CREATE INDEX appraisals_time ON appraisals(at,conversation_id,request_id);
CREATE INDEX concerns_unfinished ON concerns(id) WHERE status IN ('open','surfaced','dormant');`;
export type EmotionActions = { release(id: string): Promise<{ changesetId: string }> };
declare module '../../runtime/module.js' {
  interface ContributionPoints {
    'emotion.actions': EmotionActions;
  }
}
export function emotionViews(db: () => DatabaseSync, ctx: ModuleContext) {
  return {
    thread: async ({ days }: { days: number }) => {
      const result = [];
      let day = localDay(ctx.now());
      for (let i = 0; i < days; i++) {
        const sample = db()
          .prepare('SELECT valence FROM mood_samples WHERE at>=? AND at<? ORDER BY at DESC LIMIT 1')
          .get(day.start, day.nextStart);
        const value = Number(sample?.valence ?? 0);
        const felt = db()
          .prepare(
            'SELECT felt FROM appraisals WHERE at>=? AND at<? ORDER BY at DESC,conversation_id DESC,request_id DESC LIMIT 100',
          )
          .all(day.start, day.nextStart)
          .reverse()
          .map(row => String(row.felt));
        result.push({
          date: day.date,
          tone: value <= -0.15 ? ('low' as const) : value >= 0.15 ? ('bright' as const) : ('even' as const),
          felt,
        });
        day = localDay(day.start - 1);
      }
      return { days: result.reverse() };
    },
    concerns: async ({ cursor }: z.input<typeof emotion.methods.concerns.input>) => {
      const position = mindPosition(cursor, ['concerns']);
      if (position !== null && typeof position !== 'string') throw new ModuleError('invalid_cursor');
      const rows = db()
        .prepare(
          "SELECT id,summary,when_to_surface,horizon_at,status FROM concerns WHERE status IN ('open','surfaced','dormant') AND id>? ORDER BY id LIMIT 101",
        )
        .all((position as string | null) ?? '');
      return {
        concerns: rows
          .slice(0, 100)
          .map(row => ({
            id: String(row.id),
            summary: String(row.summary),
            whenToSurface: String(row.when_to_surface),
            horizonAt: row.horizon_at === null ? null : new Date(Number(row.horizon_at)).toISOString(),
            status: row.status as ConcernView['status'],
          })),
        next: rows.length > 100 ? mindCursor(['concerns'], String(rows[99]!.id)) : null,
      };
    },
    release: ({ id }: { id: string }) => {
      const actions = ctx.contributions('emotion.actions').at(-1);
      if (!actions) throw new ModuleError('runtime_unavailable');
      return actions.release(id);
    },
  };
}
