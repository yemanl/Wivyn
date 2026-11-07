import type { Mood } from '@/dango/sprite';
import { toolView } from '@/vines/registry';
import type { TranscriptGroup } from './model';

/**
 * How Wivyn feels about one turn, for the dango beside its words. It follows the saved turn status first, then
 * the newest thing Wivyn is doing: a tool waiting on the owner waits, a live answer drafts, a running tool acts.
 */
export function moodOf(group: TranscriptGroup, queued = false): Mood {
  const { status, items } = group;
  if (status === 'failed' || items.some(item => item.type === 'error')) return 'failed';
  if (status === 'cancelled' || items.some(item => item.type === 'partial')) return 'stopped';
  if (status === 'answered') return 'settled';
  if (items.some(item => item.type === 'tool' && toolView(item.name)?.waiting?.(item, status))) return 'waiting';
  const work = items.filter(item => !(item.type === 'message' && item.role === 'owner'));
  const last = work.at(-1);
  if (!last) return status === 'pending' && !queued ? 'thinking' : 'queued';
  if (last.type === 'message') return last.live ? 'drafting' : status === 'pending' ? 'thinking' : 'settled';
  if (work.some(item => item.type === 'tool' && (item.status === 'running' || item.status === 'pending'))) return 'acting';
  return 'thinking';
}

/** A turn that is still moving: its dango animates; settled turns hold still so the history stays calm. */
export const isLiveMood = (mood: Mood) => mood === 'thinking' || mood === 'acting' || mood === 'drafting' || mood === 'waiting' || mood === 'queued';

/** The quiet word beside a live dango. Settled, stopped and failed turns already say so in their own lines. */
export const moodWords: Partial<Record<Mood, string>> = {
  queued: '排队中', thinking: '斟酌中', acting: '动手中', drafting: '落笔中', waiting: '等你回答',
};
