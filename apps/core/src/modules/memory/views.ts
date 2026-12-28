import {
  type memory,
  ModuleError,
  type TypedRecordSummary,
} from '@wivyn/protocol';
import type { SQLInputValue } from 'node:sqlite';
import type { z } from 'zod';
import { mindCursor, mindPosition } from '../../runtime/mind-cursor.js';
import type { MemoryStore } from './store.js';
import type { TypedFactRow, TypedRecordRow } from './typed.js';
import { recallTyped, toTypedFactView, toTypedRecordView } from './typed-recall.js';

type WriteFactInput = z.input<typeof memory.methods.writeFact.input>;
type WriteFactOutput = z.output<typeof memory.methods.writeFact.output>;
type ForgetFactInput = z.input<typeof memory.methods.forgetFact.input>;
type ForgetFactOutput = z.output<typeof memory.methods.forgetFact.output>;

export type MemoryActions = {
  writeFact(input: WriteFactInput): Promise<WriteFactOutput>;
  forgetFact(input: ForgetFactInput): Promise<ForgetFactOutput>;
};

declare module '../../runtime/module.js' {
  interface ContributionPoints {
    'memory.actions': MemoryActions;
  }
}

export function memoryViews(store: () => MemoryStore, actions: () => MemoryActions) {
  return {
    records: async (input: z.input<typeof memory.methods.records.input>) => {
      const scope = [
        'typed_records',
        input.type ?? null,
        input.within ?? null,
        Boolean(input.includeArchived),
      ];
      const position = mindPosition(input.cursor, scope);
      if (
        position !== null &&
        (!Array.isArray(position) ||
          position.length !== 2 ||
          !Number.isInteger(position[0]) ||
          typeof position[1] !== 'string')
      ) {
        throw new ModuleError('invalid_cursor');
      }
      const where: string[] = [];
      const values: SQLInputValue[] = [];
      if (!input.includeArchived) {
        where.push("r.lifecycle_status <> 'archived'");
      }
      if (input.type) {
        where.push('r.type = ?');
        values.push(input.type);
      }
      if (input.within) {
        const trimmed = input.within.trim().replace(/\/+$/, '');
        if (trimmed) {
          const escaped = trimmed.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
          where.push("(r.path = ? OR r.path LIKE ? ESCAPE '\\')");
          values.push(trimmed, `${escaped}/%`);
        }
      }
      if (position) {
        where.push('(-r.updated_at, r.path) > (?, ?)');
        values.push(...(position as [number, string]));
      }
      const rows = store()
        .db.prepare(
          `SELECT r.*, (SELECT count(*) FROM memory_facts f WHERE f.record_path = r.path AND f.status = 'active') AS active_count
           FROM memory_records r
           ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
           ORDER BY r.updated_at DESC, r.path ASC
           LIMIT 101`,
        )
        .all(...values) as (TypedRecordRow & { active_count: number })[];
      const last = rows[99];
      const records: TypedRecordSummary[] = rows.slice(0, 100).map(row => ({
        path: row.path,
        type: row.type,
        slug: row.slug,
        name: row.name,
        entityKind: row.entity_kind,
        lifecycleStatus: row.lifecycle_status,
        goal: row.goal,
        summary: row.summary,
        activeFactCount: Number(row.active_count ?? 0),
        updatedAt: new Date(row.updated_at).toISOString(),
      }));
      return {
        records,
        next: rows.length > 100 ? mindCursor(scope, [-last!.updated_at, last!.path]) : null,
      };
    },
    record: async (input: z.input<typeof memory.methods.record.input>) => {
      const db = store().db;
      const recRow = db.prepare('SELECT * FROM memory_records WHERE path = ?').get(input.path) as
        | TypedRecordRow
        | undefined;
      if (!recRow) throw new ModuleError('unknown_memory_record');
      const activeCount = Number(
        db
          .prepare("SELECT count(*) AS n FROM memory_facts WHERE record_path = ? AND status = 'active'")
          .get(input.path)?.n ?? 0,
      );
      const scope = ['typed_record_facts', input.path, Boolean(input.includeHistorical)];
      const position = mindPosition(input.cursor, scope);
      if (
        position !== null &&
        (!Array.isArray(position) ||
          position.length !== 3 ||
          !Number.isInteger(position[0]) ||
          !Number.isInteger(position[1]) ||
          typeof position[2] !== 'string')
      ) {
        throw new ModuleError('invalid_cursor');
      }

      const rank = "CASE WHEN status='active' THEN 0 ELSE 1 END";
      const where: string[] = ['record_path = ?'];
      const values: SQLInputValue[] = [input.path];
      if (!input.includeHistorical) {
        where.push("status = 'active'");
      }
      if (position) {
        where.push(`(${rank}, -valid_from, id) > (?, ?, ?)`);
        values.push(...(position as [number, number, string]));
      }
      const rows = db
        .prepare(
          `SELECT *, ${rank} AS rank FROM memory_facts WHERE ${where.join(' AND ')} ORDER BY rank, valid_from DESC, id ASC LIMIT 101`,
        )
        .all(...values) as (TypedFactRow & { rank: number })[];
      const last = rows[99];
      return {
        record: toTypedRecordView(recRow, activeCount),
        facts: rows.slice(0, 100).map(row => {
          const { confidence: _c, ...view } = toTypedFactView(row);
          return view;
        }),
        next: rows.length > 100 ? mindCursor(scope, [last!.rank, -last!.valid_from, last!.id]) : null,
      };
    },
    recall: async (input: z.input<typeof memory.methods.recall.input>) => {
      try {
        const result = recallTyped(store(), input);
        return {
          record: result.record,
          hits: result.hits.map(({ confidence: _c, score: _s, ...hit }) => hit),
        };
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'invalid_recall_query';
        if (msg === 'query_or_path_required' || msg === 'invalid_date_bound') {
          throw new ModuleError(msg);
        }
        throw error;
      }
    },
    writeFact: (input: WriteFactInput) => actions().writeFact(input),
    forgetFact: (input: ForgetFactInput) => actions().forgetFact(input),
  };
}
