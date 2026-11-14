import type { EvidenceTurn } from './mind.js';
export type EvidenceQuote={requestId:string;role:'owner'|'wivyn';text:string};
export function exactQuote(quote:EvidenceQuote,turns:readonly EvidenceTurn[]){
  const turn=turns.find(turn=>turn.requestId===quote.requestId);
  if(!turn)throw new Error('unknown_evidence_turn');
  const start=turn[quote.role].indexOf(quote.text);
  if(!quote.text||start<0)throw new Error('quote_not_exact');
  return {turn,start,end:start+quote.text.length};
}
