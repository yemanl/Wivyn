import type { ActivityEvent, ActivityProjection } from '@wivyn/contracts';

export type ActivityState = {
  conversationId: string;
  streamId: string;
  seq: number;
  generation: string | null;
  phase: 'connecting' | 'live' | 'stale';
  projection: ActivityProjection | null;
};

export function beginActivity(conversationId: string, streamId: string): ActivityState {
  return { conversationId, streamId, seq: 0, generation: null, phase: 'connecting', projection: null };
}

export function staleActivity(state: ActivityState): ActivityState {
  return { ...state, phase: 'stale', projection: state.projection ? { ...state.projection, provisional: null } : null };
}

export function applyActivity(state: ActivityState, event: ActivityEvent): ActivityState {
  if (state.phase === 'stale' || event.conversationId !== state.conversationId || event.streamId !== state.streamId || event.seq <= state.seq) return state;
  if (event.kind === 'resync_required' || event.seq !== state.seq + 1 || (state.generation !== null && event.snapshotGeneration !== state.generation) || (state.seq === 0 ? event.kind !== 'snapshot' : event.kind !== 'update')) return staleActivity(state);
  return { ...state, seq: event.seq, generation: event.snapshotGeneration, phase: 'live', projection: event.projection };
}
