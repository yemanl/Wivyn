import { useEffect } from 'react';
import { plan, readEvent } from '@wivyn/accord';
import { bridge, vines } from '@/lib/bridge';
import { useBridgeRead } from '@/lib/use-bridge-read';

/** A conversation's plan state, read again whenever it changes; `replace` takes the state a `set` replied with. */
export function usePlan(conversationId: string) {
  const [read, reload, replace] = useBridgeRead(() => vines.plan.read({ conversationId }), { deps: [conversationId] });
  useEffect(() => bridge().on(event => {
    if (readEvent(plan, 'changed', event)?.conversationId === conversationId) reload();
  }), [conversationId, reload]);
  return { state: read.status === 'ready' ? read.value : null, replace };
}
