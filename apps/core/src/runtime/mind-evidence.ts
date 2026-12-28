import type { EvidenceTurn, TurnRef } from './mind.js';
export type EvidenceQuote = { requestId: string; role: 'owner' | 'wivyn'; text: string };

// Mark every independently sufficient quotation as direct; retain inherited for contextual quotes.
export function directTestimonies<T extends { quote: string }>(
  fact: string,
  evidence: readonly T[],
  isEquivalent?: (quote: string, targetFact: string) => boolean,
): T[] {
  if (!evidence.length) return [];
  const target = fact.trim();
  const exact = evidence.filter(item => item.quote.trim() === target);
  if (exact.length) return exact;
  if (isEquivalent) {
    const equiv = evidence.filter(item => isEquivalent(item.quote, target));
    if (equiv.length) return equiv;
  }
  const primaryQuote = evidence[0]!.quote.trim();
  return evidence.filter(item => item.quote.trim() === primaryQuote);
}

// Prefer an isolated verbatim attestation over the proposal's designated first quote.
export function primaryTestimony<T extends { quote: string }>(fact: string, evidence: readonly T[]) {
  return directTestimonies(fact, evidence)[0];
}

function normalizeMetadataMatchText(text: string): string {
  return text
    .normalize('NFKC')
    .toLocaleLowerCase('en')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.。!！?？;；,，]+$/gu, '')
    .trim();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/u;

// Check whether an individual verified quotation independently supports a metadata value.
export function quoteSupportsMetadata(quote: string, value: string): boolean {
  const normQuote = normalizeMetadataMatchText(quote);
  const normVal = normalizeMetadataMatchText(value);
  if (!normQuote || !normVal) return false;
  if (normQuote === normVal) return true;
  const chars = [...normVal];
  const first = chars[0]!;
  const last = chars.at(-1)!;
  const leftBound = /[\p{L}\p{N}]/u.test(first) && !CJK_CHAR_RE.test(first) ? '(?<![\\p{L}\\p{M}\\p{N}])' : '';
  const rightBound = /[\p{L}\p{N}]/u.test(last) && !CJK_CHAR_RE.test(last) ? '(?![\\p{L}\\p{M}\\p{N}])' : '';
  return new RegExp(`${leftBound}${escapeRegExp(normVal)}${rightBound}`, 'u').test(normQuote);
}

export function metadataSupportingTurns<T extends { quote: string; turn: TurnRef }>(
  value: string,
  evidence: readonly T[],
): TurnRef[] {
  const turns = evidence.filter(item => quoteSupportsMetadata(item.quote, value)).map(item => item.turn);
  return [...new Map(turns.map(t => [JSON.stringify([t.conversationId, t.requestId]), t])).values()];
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
