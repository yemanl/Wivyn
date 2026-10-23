import { Button } from '../../components/ui/button';
import { Badge } from '../../components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip';
import { RefreshCw, ShieldCheck } from 'lucide-react';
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
  const quiet = state.ready && !state.summaries.length && !input && !state.message;
  return <section data-quiet={quiet || undefined} className="task-confirmation-recovery work-surface work-recovery flex flex-col gap-3 rounded-xl border bg-card px-5 py-4 data-quiet:py-2.5" aria-label="Retained task confirmations" style={{ overflowWrap: 'anywhere' }} onKeyDown={guard}>
    <div className="flex items-start gap-3">
      <ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-subtle-foreground in-data-quiet:mt-1.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-h-7 items-center gap-2"><h2 className="text-sm">Retained task confirmations</h2>{quiet && <span className="text-xs text-subtle-foreground">None</span>}{state.ready && state.summaries.length > 0 && <Badge variant="secondary">{state.summaries.length}</Badge>}</div>
        {!quiet && <p className="text-xs text-subtle-foreground">Only confirmed tasks are saved here. This private local file is unencrypted; supported quit/reopen recovery does not promise power-loss survival. Inspection never sends work.</p>}
      </div>
      <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" className="shrink-0 text-subtle-foreground" aria-label="Refresh retained confirmations" ref={refresh} type="button" disabled={!connected} aria-disabled={waiting} onClick={() => { if (!waiting) void controller.refresh(); }}><RefreshCw aria-hidden="true" /></Button></TooltipTrigger><TooltipContent>Refresh</TooltipContent></Tooltip>
    </div>
    {!state.ready && <p role="status" className="text-xs">Saved confirmation discovery is unavailable or still loading. New task reviews are blocked until custody is checked.</p>}
    {state.ready && !state.summaries.length && <p className="sr-only">No retained task confirmations.</p>}
    <ul aria-label="Saved task confirmation bindings" className="flex flex-col divide-y overflow-hidden rounded-lg border empty:hidden">{state.summaries.map(e => <li key={e.taskId} className="flex items-center gap-3 px-3 py-2.5">
      <p className="min-w-0 flex-1 font-mono text-[11px] text-subtle-foreground">Source conversation: {e.conversationId}. Task: {e.taskId}. Request: {e.requestId}.</p>
      <Button variant="outline" size="xs" className="shrink-0" aria-label={`Inspect saved confirmation ${e.taskId}`} type="button" disabled={!connected || waiting} onClick={() => void controller.inspect(e)}>Inspect</Button>
    </li>)}</ul>
    {state.message && <p className="text-xs" role={state.phase === 'unavailable' || state.phase === 'uncertain' ? 'alert' : 'status'}>{state.message}</p>}
    {input && <OwnerConfirmation approvalId={input.requestId} source="Saved task confirmation" pending={false} tone={state.phase === 'uncertain' || state.phase === 'unavailable' ? 'risk' : undefined}><section className="task-confirmation-body" aria-label="Exact saved task confirmation" tabIndex={0} style={{ maxHeight: '45vh', overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      <h3>Exact saved task confirmation</h3>
      <p className="font-mono text-[11px] text-subtle-foreground">Source conversation: {input.conversationId}. Task: {input.taskId}. Request: {input.requestId}.</p>
      <p className="text-sm whitespace-pre-wrap text-foreground">{input.content}</p>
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
