import type { EvidenceTurn } from './mind.js';
export type EvidenceQuote = { requestId: string; role: 'owner' | 'wivyn'; text: string };

// Prefer an isolated verbatim attestation over the proposal's designated first quote.
export function primaryTestimony<T extends { quote: string }>(fact: string, evidence: readonly T[]) {
  return evidence.find(item => item.quote.trim() === fact.trim()) ?? evidence[0];
}

export function isSubstantiveQuote(text: string): boolean {
  const trimmed = text.normalize('NFKC').trim();
  if (!trimmed) return false;
  const alnum = [...trimmed.replace(/[^\p{L}\p{N}]/gu, '')];
  if (alnum.length === 0) return false;
  const hasCjk = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/u.test(trimmed);
  return hasCjk ? alnum.length >= 2 : alnum.length >= 3;
}

export function exactQuote(quote: EvidenceQuote, turns: readonly EvidenceTurn[]) {
  const turn = turns.find(turn => turn.requestId === quote.requestId);
  if (!turn) throw new Error('unknown_evidence_turn');
  const trimmed = quote.text.trim();
  if (!trimmed) throw new Error('quote_not_exact');
  const source = turn[quote.role];
  const start = source.indexOf(quote.text);
  if (start < 0) throw new Error('quote_not_exact');
  const hasAlnum = /[\p{L}\p{N}]/u.test(trimmed);
  if (!hasAlnum || (!isSubstantiveQuote(trimmed) && trimmed !== source.trim())) {
    throw new Error('quote_not_exact');
  }
  return { turn, start, end: start + quote.text.length };
}
