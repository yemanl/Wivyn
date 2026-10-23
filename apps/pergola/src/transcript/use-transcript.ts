import { useEffect } from 'react';
import { create } from 'zustand';
import { bridge } from '@/lib/bridge';
import type { TranscriptItem } from '@wivyn/accord';
import { mergeItems, type ConversationRead } from './model';
import type { ActivityState } from './activity-state';
import { watchActivity } from './watch-activity';

type TranscriptRead =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; value: ConversationRead; refreshFailed: boolean };

type TranscriptState = { read: TranscriptRead; activity: ActivityState | null; items: TranscriptItem[]; loadingEarlier: boolean };

type Store = { transcripts: Record<string, TranscriptState> };

/** Per-conversation transcript state shared by the transcript and the composer, so the turn signal has exactly one watcher. */
const useStore = create<Store>(() => ({ transcripts: {} }));

const LOADING: TranscriptState = { read: { status: 'loading' }, activity: null, items: [], loadingEarlier: false };

function update(conversationId: string, patch: (previous: TranscriptState) => TranscriptState) {
  useStore.setState(store => ({ transcripts: { ...store.transcripts, [conversationId]: patch(store.transcripts[conversationId] ?? LOADING) } }));
}

/** Read-only view for consumers that must not own a second watcher (the composer's stop button). */
export const useTranscriptState = (conversationId: string): TranscriptState => useStore(store => store.transcripts[conversationId] ?? LOADING);

/** Owns the snapshot poll and the activity watch for one conversation; mount exactly once per active conversation. */
export function useTranscript(conversationId: string): TranscriptState {
  const state = useTranscriptState(conversationId);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const value = await bridge().getConversation(conversationId);
        if (value.snapshot.conversationId !== conversationId) throw new Error('conversation_mismatch');
        if (live) update(conversationId, previous => ({ ...previous, read: { status: 'ready', value, refreshFailed: false }, items: mergeItems(previous.items, value.snapshot.items, true) }));
      } catch {
        if (live) update(conversationId, previous => ({ ...previous, read: previous.read.status === 'ready' ? { ...previous.read, refreshFailed: true } : { status: 'failed' } }));
      } finally {
        if (live) timer = setTimeout(() => void poll(), 2000);
      }
    };
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [conversationId]);
  useEffect(() => watchActivity(bridge().capabilities, conversationId, activity => update(conversationId, previous => ({ ...previous, activity }))), [conversationId]);
  return state;
}

/** Reads the page just before the oldest item read so far; the poll keeps reading only the newest page. */
export async function loadEarlier(conversationId: string) {
  const state = useStore.getState().transcripts[conversationId];
  const before = state?.items[0]?.seq;
  if (!state || state.loadingEarlier || !before) return;
  update(conversationId, previous => ({ ...previous, loadingEarlier: true }));
  try {
    const { snapshot } = await bridge().getConversation(conversationId, { before });
    update(conversationId, previous => ({ ...previous, items: mergeItems(previous.items, snapshot.items, false) }));
  } catch { /* the button stays; the owner can try again */ } finally {
    update(conversationId, previous => ({ ...previous, loadingEarlier: false }));
  }
}
