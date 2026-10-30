import { parse, PeleError } from 'pele';

/** The limits Heartwood's `diagram_check` tool also enforces, so the renderer and the agent agree on what a diagram is. */
export const PARSE_LIMITS = { limit: 50_000, maxEdges: 5_000 };

/** What a ```mermaid block should show right now: a rendered frame, a quiet code draft, or a plain-text diagnosis. */
export type DiagramView =
  | { kind: 'diagram'; source: string }
  | { kind: 'draft'; source: string }
  | { kind: 'error'; source: string; diagnostic: string };

/** A Pele error as plain text: the code, the line and column when known, the reason, and the offending source line. */
export function diagnosticOf(error: PeleError): string {
  const place = error.line > 0 || error.column > 0 ? `，第 ${error.line} 行第 ${error.column} 列` : '';
  const lines = [`${error.code}${place}`];
  if (error.message) lines.push(error.message);
  if (error.snippet) lines.push(error.snippet);
  return lines.join('\n');
}

/**
 * While the answer streams, a diagram that does not parse yet keeps the last frame that did — or shows a quiet
 * code draft before the first one — so the block never blinks or jumps; once the stream ends, a diagram that
 * still fails becomes a plain-text diagnosis. Parsing is synchronous and sub-millisecond, so this runs per frame.
 */
export function nextView({ source, isIncomplete, lastGood }: { source: string; isIncomplete: boolean; lastGood: string | null }): DiagramView {
  try {
    parse(source, PARSE_LIMITS);
    return { kind: 'diagram', source };
  } catch (error) {
    if (!(error instanceof PeleError)) throw error;
    if (isIncomplete) return lastGood !== null ? { kind: 'diagram', source: lastGood } : { kind: 'draft', source };
    return { kind: 'error', source, diagnostic: diagnosticOf(error) };
  }
}
