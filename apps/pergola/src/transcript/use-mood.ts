import type { Mood } from '@/dango/sprite';
import { transcriptView } from './model';
import { isLiveMood, moodOf } from './mood';
import { useTranscriptState } from './use-transcript';

/** The mood of a conversation's newest turn, from the transcript state its one watcher already keeps. */
export function useConversationMood(conversationId: string): { mood: Mood; live: boolean } {
  const { read, items, activity } = useTranscriptState(conversationId);
  if (read.status !== 'ready') return { mood: 'settled', live: false };
  const last = transcriptView(read.value, items).groups.at(-1);
  if (!last) return { mood: 'settled', live: false };
  const mood = moodOf(last, activity?.projection?.status === 'queued');
  return { mood, live: isLiveMood(mood) };
}
