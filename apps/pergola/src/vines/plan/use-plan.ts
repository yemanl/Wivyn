import { useEffect } from 'react';
import { plan } from '@wivyn/accord';
import { listen } from '@/lib/bridge';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { planClient } from './client';

/** A conversation's plan state, read again whenever it changes; `replace` takes the state a `set` replied with. */
export function usePlan(conversationId: string) {
  const [read, reload, replace] = useBridgeRead(() => planClient.read({ conversationId }), { deps: [conversationId] });
  useEffect(() => listen(plan, 'changed', changed => {
    if (changed.conversationId === conversationId) reload();
  }), [conversationId, reload]);
  return { state: read.status === 'ready' ? read.value : null, replace };
}
