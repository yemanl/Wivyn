import type { DesktopBridge } from '@wivyn/contracts';
import { applyActivity, beginActivity, staleActivity, type ActivityState } from './activity-state';

type ActivityPort = Pick<DesktopBridge['capabilities'], 'attach' | 'poll' | 'detach'>;

/**
 * Follows one activity stream. A conversation's stream is the default; a task's stream is opened with
 * `open` and its events carry the task id where a conversation's carry the conversation id.
 */
export function watchActivity(port: ActivityPort, conversationId: string, publish: (state: ActivityState) => void, open = () => port.attach(conversationId)) {
  let live = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attached: string | null = null;
  let state: ActivityState | null = null;
  const detach = (streamId: string) => {
    void port.detach(streamId).catch(() => {});
  };
  const reconnect = () => {
    if (state) { state = staleActivity(state); publish(state); }
    if (attached) detach(attached);
    attached = null;
    if (live) timer = setTimeout(() => void attach(), 1000);
  };
  const poll = async (streamId: string) => {
    try {
      const events = await port.poll(streamId);
      if (!live || attached !== streamId || !state) return;
      for (const event of events) state = applyActivity(state, event);
      publish(state);
      if (state.phase === 'stale') reconnect();
      else timer = setTimeout(() => void poll(streamId), 250);
    } catch {
      if (live && attached === streamId) reconnect();
    }
  };
  const attach = async () => {
    try {
      const { streamId } = await open();
      if (!live) { detach(streamId); return; }
      attached = streamId;
      state = beginActivity(conversationId, streamId);
      publish(state);
      void poll(streamId);
    } catch {
      if (live) {
        state = staleActivity(state ?? beginActivity(conversationId, ''));
        publish(state);
        timer = setTimeout(() => void attach(), 1000);
      }
    }
  };
  void attach();
  return () => {
    live = false;
    clearTimeout(timer);
    if (attached) detach(attached);
  };
}
