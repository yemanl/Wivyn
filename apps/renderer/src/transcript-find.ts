import type { Snapshot } from '@wivyn/contracts';

export type TextMatch = { id: string; start: number; end: number };
export type TranscriptMatches = { ordered: TextMatch[]; messages: Map<string, TextMatch[]> };
export const FIND_QUERY_LIMIT = 200;

// Fold English letters only: this preserves every UTF-16 source offset, including
// emoji and Unicode characters whose full lowercasing changes length.
const foldEnglish = (text: string) => text.replace(/[A-Z]/g, letter => letter.toLowerCase());
export const messageKey = (requestId: string, role: 'user' | 'assistant') => `${requestId}:${role}`;

export function findTranscript(snapshot: Snapshot | undefined, conversationId: string, query: string): TranscriptMatches {
  const result: TranscriptMatches = { ordered: [], messages: new Map() };
  if (!query || query.length > FIND_QUERY_LIMIT || snapshot?.conversationId !== conversationId) return result;
  const needle = foldEnglish(query);
  for (const request of snapshot.requests) {
    const texts: ['user' | 'assistant', string][] = [['user', request.message]];
    if (request.outcome.status === 'answered') texts.push(['assistant', request.outcome.answer]);
    for (const [role, text] of texts) {
      const key = messageKey(request.requestId, role);
      const source = foldEnglish(text);
      const matches: TextMatch[] = [];
      let start = source.indexOf(needle);
      while (start !== -1) {
        const match = { id: `${conversationId}:${key}:${start}`, start, end: start + query.length };
        matches.push(match); result.ordered.push(match);
        start = source.indexOf(needle, match.end);
      }
      if (matches.length) result.messages.set(key, matches);
    }
  }
  return result;
}
