import { Button } from '../../components/ui/button';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ActionClient, ActionTarget, ActionView } from './destination-controller';
import { createActionDestination } from './destination-controller';
import { actionSession } from './destination-validation';
import { ActionReview } from './ActionReview';

export function ActionDestination({ target, connected, onBack, focusOnOpen = true, client = window.wivyn.capabilities }: {
  target: ActionTarget; connected: boolean; focusOnOpen?: boolean; onBack(): void; client?: ActionClient;
}) {
  const [view, setView] = useState<ActionView>({ target: null, result: null, phase: 'loading', guarded: true, uncertain: false, message: '' });
  const [controller] = useState(() => createActionDestination(client, actionSession(client), setView));
  const heading = useRef<HTMLHeadingElement>(null);
  const composing = useRef(false);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const resumeRef = useCallback((node: HTMLButtonElement | null) => {
    if (!node) return;
    return () => { if (document.activeElement === node) refreshButton.current?.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => () => controller.dispose(), [controller]);
  useEffect(() => { controller.connection(connected); }, [controller, connected]);
  useEffect(() => { void controller.open(target); }, [controller, target.conversationId, target.proposalId]);
  // Focus the mounted, always enabled destination, once per explicit navigation.
  // Replies/connection changes never steal deliberately moved focus.
  useLayoutEffect(() => { if (focusOnOpen) heading.current?.focus({ preventScroll: true }); }, [target.conversationId, target.proposalId, focusOnOpen]);
  useEffect(() => {
    if (connected && view.phase === 'ready' && view.result && ['approved', 'executing'].includes(view.result.status)) {
      const timer = setTimeout(() => void controller.refresh(), 500);
      return () => clearTimeout(timer);
    }
  }, [connected, controller, view]);
  const current = view.target?.proposalId === target.proposalId && view.target.conversationId === target.conversationId;
  const result = current ? view.result : null;
  return <section className="action-destination capability-manager feature-page" aria-label="Exact file action destination"
    onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
    onKeyDown={event => {
      if (event.key !== 'Escape' && event.key !== 'Enter' && event.key !== ' ') return;
      if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) { event.preventDefault(); event.stopPropagation(); return; }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onBack(); }
    }}>
    <h2 ref={heading} tabIndex={-1}>Exact file action</h2>
    <Button variant="outline" size="sm" type="button" onClick={onBack}>Back to source</Button>
    {!result && <><p>Source conversation: <code>{target.conversationId}</code></p>
    <p>Proposal: <code>{target.proposalId}</code></p></>}
    <Button variant="outline" size="sm" ref={refreshButton} type="button" aria-disabled={!connected || view.phase === 'loading'} onClick={() => { if (connected && view.phase !== 'loading') void controller.refresh(); }}>Refresh exact file action</Button>
    {(!current || view.phase === 'loading') && <p role="status">Loading exact file action…</p>}
    {!connected && <p role="status">Engine disconnected. Retained preview and status are last-confirmed; decisions and resume are unavailable.</p>}
    {view.message && <p role={view.phase === 'unavailable' || view.uncertain ? 'alert' : 'status'}>{view.message}</p>}
    {result && view.phase !== 'ready' && <p role="status">Last-confirmed preview and status; current authority is unverified.</p>}
    {result && <ActionReview preserveFocus onResumeRemoved={resumeRef} result={result} busy={!connected || view.guarded} onDecision={input => { void controller.mutate(input.decision, input); }} onResume={() => { void controller.mutate('resume', result.proposal); }} />}
    <p>Opening this preview supplies no consent. Approval records consent; only applied confirms publication.</p>
  </section>;
}
