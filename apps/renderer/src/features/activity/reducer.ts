import { parseActivityEvent, type ActivityProjection } from '../../../../../packages/contracts/src/activity.js';

export type ActivityClientState = {
  conversationId: string;
  streamId: string;
  snapshotGeneration: string | null;
  seq: number;
  connection: 'connecting' | 'live' | 'disconnected' | 'resync_required';
  projection: ActivityProjection | null;
};
/** Pin the stream from the current attach reply before accepting ANY events, including snapshots. */
export function beginActivity(conversationId: string, streamId: string): ActivityClientState {
  return { conversationId, streamId, snapshotGeneration: null, seq: 0, connection: 'connecting', projection: null };
}
function stale(state: ActivityClientState, connection: 'disconnected' | 'resync_required'): ActivityClientState {
  return { ...state, connection, projection: state.projection ? { ...state.projection, provisional: null } : null };
}
export function disconnectActivity(state: ActivityClientState): ActivityClientState { return stale(state, 'disconnected'); }

export function reduceActivity(state: ActivityClientState, input: unknown): ActivityClientState {
  let event;
  try { event = parseActivityEvent(input); } catch { return stale(state, 'resync_required'); }
  if (event.conversationId !== state.conversationId || event.streamId !== state.streamId) return state;
  if (state.connection === 'resync_required' || state.connection === 'disconnected') return state;
  if (event.seq <= state.seq) return state;
  if (event.kind === 'resync_required') return stale(state, 'resync_required');
  if (event.seq !== state.seq + 1 || (state.snapshotGeneration !== null && event.snapshotGeneration !== state.snapshotGeneration)
      || (state.seq === 0 ? event.kind !== 'snapshot' : event.kind !== 'update')) return stale(state, 'resync_required');
  return { ...state, seq: event.seq, snapshotGeneration: event.snapshotGeneration, connection: 'live', projection: event.projection };
}
