import { useEffect, useState } from 'react';
import { ActivityView } from './features/activity/ActivityView';
import { beginActivity, disconnectActivity, reduceActivity } from './features/activity/reducer';
import type { ActivityClientState } from './features/activity/reducer';

export function CapabilityActivity({ conversationId, taskId }: { conversationId: string; taskId?: string }) {
  const [state, setState] = useState<ActivityClientState>();
  useEffect(() => {
    let cancelled = false;
    let stream: string | undefined;
    let current: ActivityClientState | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const client = window.wivyn.capabilities;
    const tick = async () => {
      try {
        if (!stream) {
          const attached = await (taskId ? window.wivyn.execution.attachTask({ conversationId, taskId }) : client.attach(conversationId));
          if (cancelled) { await client.detach(attached.streamId); return; }
          stream = attached.streamId;
          current = beginActivity(taskId ?? conversationId, stream); setState(current);
        }
        const events = await client.poll(stream);
        if (cancelled) return;
        if (!current) throw new Error('Activity unavailable');
        current = events.reduce(reduceActivity, current);
        setState(current);
        if (current.connection === 'resync_required') { await client.detach(stream); stream = undefined; }
      } catch {
        if (cancelled) return;
        setState(current => current ? disconnectActivity(current) : current);
        if (stream) void client.detach(stream).catch(() => {});
        stream = undefined;
      }
      if (!cancelled) timer = setTimeout(() => void tick(), stream ? 150 : 500);
    };
    void tick();
    return () => { cancelled = true; clearTimeout(timer); if (stream) void client.detach(stream).catch(() => {}); };
  }, [conversationId, taskId]);
  // Committed answers stay in the transcript; activity only shows live/provisional state.
  return state ? <ActivityView state={state} showCommitted={false} /> : null;
}
