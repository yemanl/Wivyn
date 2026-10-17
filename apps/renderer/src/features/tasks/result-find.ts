import type { TaskResult } from '@wivyn/contracts';

export const RESULT_QUERY_LIMIT = 200;
export type ResultMatch = { start: number; end: number };
const foldEnglish = (text: string) => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

/** Answer only; offsets always address the unchanged UTF-16 saved text. */
export function findResult(result: Pick<TaskResult, 'answer'>, query: string): ResultMatch[] {
  if (!query || query.length > RESULT_QUERY_LIMIT) return [];
  const source = foldEnglish(result.answer), needle = foldEnglish(query);
  const matches: ResultMatch[] = [];
  let start = source.indexOf(needle);
  while (start !== -1) {
    const end = start + query.length;
    matches.push({ start, end });
    start = source.indexOf(needle, end);
  }
  return matches;
}
