import { Button } from '../../components/ui/button';
import { ConfirmationAction } from '../../components/ai-elements/confirmation';
import React, { useCallback, useEffect, useState, useRef } from 'react';
import { OwnerConfirmation, confirmationAnswers } from '../../components/OwnerConfirmation';
import type { createConfirmationRecovery } from './confirmation-recovery';
export function TaskConfirmationRecovery({ controller, connected }: { controller: ReturnType<typeof createConfirmationRecovery>; connected: boolean }) {
  const [state, setState] = useState(controller.state());
  useEffect(() => controller.subscribe(() => setState(controller.state())), [controller]);
  const waiting = state.phase === 'checking' || state.phase === 'retrying';
  const input = state.input;
  const refresh = useRef<HTMLButtonElement>(null);
  const controls = useRef<HTMLDivElement | null>(null);
  // Ref detachment runs before React removes the controls. The controller's
  // promise can settle before that commit or wait on subsequent discovery reads.
  // Transfer only focus still owned by these controls at their actual removal.
  const controlsRef = useCallback((node: HTMLDivElement | null) => {
    const previous = controls.current;
    controls.current = node;
    if (!node && previous?.contains(previous.ownerDocument.activeElement)) {
      refresh.current?.focus({ preventScroll: true });
    }
  }, []);
  const guard = (e: React.KeyboardEvent) => { if (e.nativeEvent.isComposing || e.keyCode === 229) { e.preventDefault(); e.stopPropagation(); } };
  return <section className="task-confirmation-recovery work-surface work-recovery" aria-label="Retained task confirmations" style={{ overflowWrap: 'anywhere' }} onKeyDown={guard}>
    <h2>Retained task confirmations</h2>
    <p>Only confirmed tasks are saved here. This private local file is unencrypted; supported quit/reopen recovery does not promise power-loss survival. Inspection never sends work.</p>
    <Button variant="outline" size="sm" ref={refresh} type="button" disabled={!connected} aria-disabled={waiting} onClick={() => { if (!waiting) void controller.refresh(); }}>Refresh retained confirmations</Button>
    {!state.ready && <p role="status">Saved confirmation discovery is unavailable or still loading. New task reviews are blocked until custody is checked.</p>}
    {state.ready && !state.summaries.length && <p>No retained task confirmations.</p>}
    <ul aria-label="Saved task confirmation bindings">{state.summaries.map(e => <li key={e.taskId}>
      <p>Source conversation: {e.conversationId}. Task: {e.taskId}. Request: {e.requestId}.</p>
      <Button variant="outline" size="sm" type="button" disabled={!connected || waiting} onClick={() => void controller.inspect(e)}>Inspect saved confirmation {e.taskId}</Button>
    </li>)}</ul>
    {state.message && <p role={state.phase === 'unavailable' || state.phase === 'uncertain' ? 'alert' : 'status'}>{state.message}</p>}
    {input && <OwnerConfirmation approvalId={input.requestId} source="Saved task confirmation" pending={false} tone={state.phase === 'uncertain' || state.phase === 'unavailable' ? 'risk' : undefined}><section className="task-confirmation-body" aria-label="Exact saved task confirmation" tabIndex={0} style={{ maxHeight: '45vh', overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      <h3>Exact saved task confirmation</h3>
      <p>Source conversation: {input.conversationId}. Task: {input.taskId}. Request: {input.requestId}.</p>
      <p>{input.content}</p>
      <ul className="confirmation-effects"><li data-effect="+"><p>Allowance: {input.budget.modelRequests} model requests; {input.budget.toolCalls} tool executions; {input.budget.durationMs} milliseconds.</p>
      <p>Continuation retryOf: {input.retryOf ?? 'None'}.</p>
      <ol aria-label="Original reviewed capabilities">{input.capabilities.map((c, i) => <li key={i}>{c.label} — {c.id}</li>)}</ol>
      {!input.capabilities.length && <p>Reviewed capabilities: None.</p>}
      <p>These are the original reviewed selections, separate from current availability. New grants cannot widen this review.</p>
      </li></ul>
    </section>
    <div className={confirmationAnswers} ref={controlsRef}>
      <ConfirmationAction variant="outline" type="button" disabled={!connected} aria-disabled={waiting || state.phase === 'uncertain'} onClick={() => { if (!waiting && state.phase !== 'uncertain') void controller.reconcile(); }}>Reconcile saved confirmation</ConfirmationAction>
      <ConfirmationAction variant="outline" type="button" disabled={!connected} aria-disabled={state.phase !== 'absent'} onClick={() => { if (state.phase === 'absent') void controller.retry(); }}>Retry original confirmation</ConfirmationAction>
      <ConfirmationAction variant="outline" type="button" disabled={!connected} aria-disabled={state.phase !== 'matched'} onClick={() => { if (state.phase === 'matched') void controller.acknowledge(); }}>Acknowledge admitted confirmation</ConfirmationAction>
      <ConfirmationAction variant="outline" type="button" disabled={!connected} aria-disabled={state.phase !== 'absent'} onClick={() => { if (state.phase === 'absent') void controller.release(); }}>Cancel retained confirmation</ConfirmationAction>
    </div></OwnerConfirmation>}
  </section>;
}
