import type { DatabaseSync } from 'node:sqlite';
import { localDay } from '../../runtime/local-day.js';
import type { MindValue, Op } from '../../runtime/mind.js';

export const OPEN_CURIOSITY_LIMIT = 32;
export const normalizeQuestion = (question: string) => question.toLowerCase().replace(/[\p{P}\s]+/gu, '');

export function curiosityAdmission(db: DatabaseSync, question: string): string | null {
  const open = db.prepare("SELECT question FROM curiosities WHERE status IN ('open','exploring')").all();
  if (open.some(row => normalizeQuestion(String(row.question)) === normalizeQuestion(question))) return 'duplicate_curiosity';
  // Admission must also respect the cap between nights; pruning belongs to the sleep journal.
  return open.length >= OPEN_CURIOSITY_LIMIT ? 'curiosity_capacity' : null;
}

export function dropCuriosities(db: DatabaseSync, now: number, selected: string | null): Op[] {
  const rows = db.prepare("SELECT * FROM curiosities WHERE status IN ('open','exploring') ORDER BY intensity,created_at,id").all();
  const ordinal = (at: number) => Date.parse(localDay(at).date + 'T00:00:00Z') / 86400000;
  const today = ordinal(now);
  const dropped = new Set<string>();
  const eligible = rows.filter(row => row.status === 'open' && row.id !== selected);
  for (const row of eligible) if (row.exploration === null && today - ordinal(Number(row.created_at)) > 30) dropped.add(String(row.id));
  for (const row of eligible) {
    if (rows.length - dropped.size <= OPEN_CURIOSITY_LIMIT) break;
    dropped.add(String(row.id));
  }
  return rows.filter(row => dropped.has(String(row.id))).map(row => ({
    module:'pulse', op:'curiosities', id:JSON.stringify([row.id]), before:row as MindValue,
    after:{ ...row, status:'dropped', updated_at:now } as MindValue,
  }));
}
