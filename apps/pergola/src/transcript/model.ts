import type { DesktopBridge, Submission, TranscriptItem, Turn } from '@wivyn/accord';

export type ConversationRead = Awaited<ReturnType<DesktopBridge['getConversation']>>;

/** One owner turn and what followed it. A turn not yet placed in the Rings has only its saved message. */
export type TranscriptGroup = { key: string; requestId: string | null; status: Turn['status'] | null; message: string | null; items: TranscriptItem[] };
export type TranscriptView = {
  groups: TranscriptGroup[];
  journal: Submission | null;
  journalConflict: boolean;
  /** Older items exist that have not been read yet. */
  hasEarlier: boolean;
};

/**
 * Items read so far, by seq. Committed items keep their seq, so older pages and the newest page merge into one
 * ordered list; the newest page replaces everything from its first seq on, dropping live items it superseded.
 */
export function mergeItems(known: readonly TranscriptItem[], page: readonly TranscriptItem[], newest: boolean): TranscriptItem[] {
  const first = page[0]?.seq;
  const kept = newest && first !== undefined ? known.filter(item => item.seq < first) : newest ? known.filter(item => !item.live) : known;
  const bySeq = new Map(kept.map(item => [item.seq, item]));
  for (const item of page) bySeq.set(item.seq, item);
  return [...bySeq.values()].sort((left, right) => left.seq - right.seq);
}

export function transcriptView({ snapshot, pending }: ConversationRead, items: readonly TranscriptItem[]): TranscriptView {
  const status = new Map(snapshot.turns.map(turn => [turn.requestId, turn]));
  const groups: TranscriptGroup[] = [];
  for (const item of items) {
    const last = groups.at(-1);
    if (!last || item.type === 'message' && item.role === 'owner' || item.requestId !== last.requestId) {
      const turn = item.requestId ? status.get(item.requestId) : undefined;
      groups.push({ key: `item-${item.seq}`, requestId: item.requestId, status: turn?.status ?? null, message: turn?.message ?? null, items: [item] });
    } else last.items.push(item);
  }
  // Admitted turns the Rings have not placed yet come after everything read.
  const placed = new Set(items.map(item => item.requestId));
  let lastPlaced = snapshot.turns.length - 1;
  while (lastPlaced >= 0 && !placed.has(snapshot.turns[lastPlaced]!.requestId)) lastPlaced--;
  for (const turn of snapshot.turns.slice(lastPlaced + 1)) {
    groups.push({ key: turn.requestId, requestId: turn.requestId, status: turn.status, message: turn.message, items: [] });
  }
  const hasEarlier = (items[0]?.seq ?? 0) > 0;
  if (!pending || pending.conversationId !== snapshot.conversationId) return { groups, journal: null, journalConflict: false, hasEarlier };
  const saved = snapshot.turns.find(turn => turn.requestId === pending.requestId);
  return { groups, journal: saved?.message === pending.message ? null : pending, journalConflict: Boolean(saved && saved.message !== pending.message), hasEarlier };
}

export type ReadingPosition = { kind: 'latest' } | { kind: 'reading'; top: number; anchor: string | null; offset: number };
