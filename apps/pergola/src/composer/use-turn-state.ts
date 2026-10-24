import { useTranscriptState } from '@/transcript/use-transcript';
import { isLocked } from './send-controller';
import { useComposer } from './use-composer';

export function useTurnState(conversationId: string) {
  const { phase, turn, quiet, stopping } = useComposer(conversationId);
  const transcript = useTranscriptState(conversationId);
  const pending = transcript.read.status === 'ready'
    ? [...transcript.read.value.snapshot.turns].reverse().find(turn => turn.status === 'pending') ?? null
    : null;
  const live = ['queued', 'running', 'tools', 'retrying'].includes(transcript.activity?.projection?.status ?? 'idle');
  const observed = transcript.read.status === 'ready' && turn
    ? transcript.read.value.snapshot.turns.find(saved => saved.requestId === turn.requestId)
    : undefined;
  const turnActive = turn !== undefined && (observed === undefined || observed.status === 'pending');
  const active = !quiet && (pending !== null || live || turnActive);
  return { active, pending, projectLocked: transcript.read.status !== 'ready' || isLocked(phase) || active || stopping !== undefined };
}
