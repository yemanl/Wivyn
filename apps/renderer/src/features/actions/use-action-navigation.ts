import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ActionTarget } from './destination-controller';
import { captureActionSource } from './action-source';
import type { ActionSource } from './action-source';

/** Root presentation/focus lifetime; source identity is independent of asynchronous reads. */
export function useActionNavigation(fallback: () => HTMLElement | null) {
  const [view, setView] = useState<{ target: ActionTarget; focusOnOpen: boolean } | null>(null);
  const source = useRef<ActionSource | null>(null);
  const generation = useRef(0);
  const returning = useRef<{ version: number; ticket: ActionSource | null } | null>(null);
  const currentFallback = useRef(fallback); currentFallback.current = fallback;
  useEffect(() => () => { generation.current++; source.current?.dispose(); }, []);
  useLayoutEffect(() => {
    const pending = returning.current;
    if (view || !pending) return;
    returning.current = null;
    if (pending.version === generation.current) pending.ticket?.restore(currentFallback.current);
  }, [view]);
  function openAction(target: ActionTarget, captured?: ActionSource) {
    generation.current++; returning.current = null;
    source.current?.dispose();
    const ticket = captured ?? captureActionSource(document.activeElement instanceof HTMLElement ? document.activeElement : null);
    source.current = ticket;
    setView({ target: { conversationId: target.conversationId, proposalId: target.proposalId }, focusOnOpen: ticket.finish() });
  }
  function closeAction() {
    const version = ++generation.current, ticket = source.current;
    returning.current = { version, ticket };
    setView(null);
  }
  return { target: view?.target ?? null, focusOnOpen: view?.focusOnOpen ?? true, openAction, closeAction };
}
