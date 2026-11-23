import type { DatabaseSync } from 'node:sqlite';
import { localDay } from '../../runtime/local-day.js';
import type { MindValue, Op } from '../../runtime/mind.js';

export const OPEN_CURIOSITY_LIMIT = 32;
export const normalizeQuestion = (question: string) => question.toLowerCase().replace(/[\p{P}\s]+/gu, '');

export function curiosityAdmission(
  db: DatabaseSync,
  question: string,
  intensity: number,
  now: number,
): { rejection: string | null; ops: Op[] } {
  const open = db
    .prepare(
      "SELECT * FROM curiosities WHERE status IN ('open','exploring') ORDER BY intensity,created_at,id",
    )
    .all();
  if (open.some(row => normalizeQuestion(String(row.question)) === normalizeQuestion(question)))
    return { rejection: 'duplicate_curiosity', ops: [] };
  if (open.length < OPEN_CURIOSITY_LIMIT) return { rejection: null, ops: [] };
  const weakest = open.find(row => row.status === 'open');
  // Protecting an active run must not raise the queue's admission threshold.
  if (open.length > OPEN_CURIOSITY_LIMIT || !weakest || intensity < Number(open[0]!.intensity))
    return { rejection: 'curiosity_capacity', ops: [] };
  return {
    rejection: null,
    ops: [
      {
        module: 'pulse',
        op: 'curiosities',
        id: JSON.stringify([weakest.id]),
        before: weakest as MindValue,
        after: { ...weakest, status: 'dropped', updated_at: now } as MindValue,
      },
    ],
  };
}

export function dropCuriosities(db: DatabaseSync, now: number, selected: string | null): Op[] {
  const rows = db
    .prepare(
      "SELECT * FROM curiosities WHERE status IN ('open','exploring') ORDER BY intensity,created_at,id",
    )
    .all();
  const ordinal = (at: number) => Date.parse(localDay(at).date + 'T00:00:00Z') / 86400000;
  const today = ordinal(now);
  const dropped = new Set<string>();
  const eligible = rows.filter(row => row.status === 'open' && row.id !== selected);
  for (const row of eligible)
    if (row.exploration === null && today - ordinal(Number(row.created_at)) > 30) dropped.add(String(row.id));
  for (const row of eligible) {
    if (rows.length - dropped.size <= OPEN_CURIOSITY_LIMIT) break;
    dropped.add(String(row.id));
  }
  return rows
    .filter(row => dropped.has(String(row.id)))
    .map(row => ({
      module: 'pulse',
      op: 'curiosities',
      id: JSON.stringify([row.id]),
      before: row as MindValue,
      after: { ...row, status: 'dropped', updated_at: now } as MindValue,
    }));
}
