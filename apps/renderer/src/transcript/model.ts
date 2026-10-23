import type { DesktopBridge, Snapshot, Submission } from '@wivyn/contracts';

export type ConversationRead = Awaited<ReturnType<DesktopBridge['getConversation']>>;
export type SavedTurn = Snapshot['requests'][number];
export type TranscriptTurns = {
  saved: SavedTurn[];
  journal: Submission | null;
  journalConflict: boolean;
};

export function transcriptTurns({ snapshot, pending }: ConversationRead): TranscriptTurns {
  if (!pending || pending.conversationId !== snapshot.conversationId) return { saved: snapshot.requests, journal: null, journalConflict: false };
  const saved = snapshot.requests.find(request => request.requestId === pending.requestId);
  return {
    saved: snapshot.requests,
    journal: saved?.message === pending.message ? null : pending,
    journalConflict: Boolean(saved && saved.message !== pending.message),
  };
}

export type ReadingPosition = { kind: 'latest' } | { kind: 'reading'; top: number; anchor: string | null; offset: number };
