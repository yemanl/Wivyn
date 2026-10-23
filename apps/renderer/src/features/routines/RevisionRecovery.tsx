import { Button } from '../../components/ui/button';
import React, { useLayoutEffect, useRef } from 'react';
import type { createRoutineRepair, RepairState } from './repair-controller.js';
import { captureActionSource } from '../actions/action-source.js';
import type { ActionSource } from '../actions/action-source.js';
import { revealRoutineControl } from './occurrence-navigation.js';

/** Read-only saved definition, deliberately separate from the complete retained editor. */
export function RevisionRecovery({ controller, state, disabled, connected }: {
  controller: ReturnType<typeof createRoutineRepair>; state: RepairState; disabled: boolean; connected: boolean;
}) {
  const root = useRef<HTMLElement>(null);
  const focus = useRef<{ source: ActionSource; kind: 'inspect' | 'cancel' | 'adopt' } | null>(null);
  useLayoutEffect(() => () => { focus.current?.source.dispose(); focus.current = null; }, []);
  useLayoutEffect(() => {
    const pending = focus.current;
    if (!pending) return;
    if (!connected) { pending.source.dispose(); focus.current = null; return; }
    if (disabled || pending.kind === 'inspect' && state.inspection.status === 'loading') return;
    focus.current = null;
    if (!pending.source.finish()) return;
    // An edit/navigation may retire a read before it finishes. It owns no focus.
    if (pending.kind === 'inspect' && state.inspection.status === 'idle') return;
    const panel = root.current?.closest<HTMLElement>('[aria-label="Routines and inbox"]') ?? root.current?.closest<HTMLElement>('[data-proactive-panel]');
    const target = pending.kind === 'adopt'
      ? root.current?.parentElement?.querySelector<HTMLElement>('[aria-label="Modify routine"] textarea:not(:disabled)')
      : root.current?.querySelector<HTMLElement>(state.inspection.status === 'ready' && pending.kind === 'inspect' ? '[data-cancel-inspection]:not(:disabled)' : '[data-inspect-revision]:not(:disabled):not([aria-disabled="true"])');
    if (target) { target.focus({ preventScroll: true }); revealRoutineControl(panel ?? root.current?.parentElement ?? null, target); }
  });
  function capture(kind: 'inspect' | 'cancel' | 'adopt') {
    focus.current?.source.dispose();
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const source = captureActionSource(origin);
    if (kind === 'inspect' && origin) {
      // Inspect stays mounted during its read. A direct blur to nonfocusable
      // content relinquishes focus just as moving to another control does.
      let blurred = false;
      const onBlur = () => {
        if (!origin.isConnected) return;
        blurred = true; origin.removeEventListener('blur', onBlur); source.dispose();
      };
      const finish = () => { origin.removeEventListener('blur', onBlur); return source.finish() && !blurred; };
      origin.addEventListener('blur', onBlur);
      focus.current = { kind, source: { ...source, finish, dispose: finish } };
    } else focus.current = { kind, source };
  }
  const inspection = state.inspection, saved = inspection.current;
  const inspectable = !disabled && connected && controller.canInspectRevision();
  return <section ref={root} className="work-recovery feature-inspector" aria-label="Recover retained routine edits" style={{ minWidth: 0, overflowWrap: 'anywhere' }} onKeyDown={event => { if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) event.preventDefault(); }}>
    {state.conflict && <>
      <p role="status">The proposal was refused with a conflict. Your complete edited draft is retained at expected revision {state.draft?.expectedRevision}. Inspect the exact current saved plan before explicitly preparing these edits against a newer revision.</p>
      <Button variant="outline" size="sm" data-inspect-revision="" type="button" disabled={disabled || !connected} aria-disabled={!inspectable || inspection.status === 'loading'} onClick={() => {
        if (!inspectable || inspection.status === 'loading') return;
        capture('inspect'); void controller.inspectRevision();
      }}>Inspect current saved plan</Button>
    </>}
    {inspection.message && <p role={inspection.status === 'unavailable' ? 'alert' : 'status'}>{inspection.message}</p>}
    {saved && <section aria-label="Inspected current saved plan">
      <h3>Current saved definition — revision {saved.revision}, {saved.status}</h3>
      <p>Routine: {saved.routineId}. Source conversation: {saved.conversationId}.</p>
      <p>Title: {saved.title}</p>
      <p style={{ whiteSpace: 'pre-wrap' }}>Saved instructions: {saved.content}</p>
      <p>Schedule: {saved.schedule.kind}; IANA zone: {saved.schedule.zone}; {saved.schedule.kind === 'once' ? `UTC instant: ${saved.schedule.at}` : `local time: ${saved.schedule.time}${saved.schedule.kind === 'weekly' ? `; ISO weekdays: ${saved.schedule.weekdays.join(', ')}` : ''}`}. DST gaps are skipped; folds use the earlier instant; only the latest eligible slot within 60 minutes runs.</p>
      <ul aria-label="Saved selected capabilities">{saved.capabilities.map(c => <li key={c.id}>{c.label} — {c.id}</li>)}</ul>
      {!saved.capabilities.length && <p>Saved selected capabilities: None.</p>}
      <p>Saved allowance: {saved.budget.modelRequests} model requests; {saved.budget.toolCalls} tool executions; {saved.budget.durationMs} milliseconds.</p>
      <p>Confirmed at: {saved.confirmedAt}. Next UTC execution: {saved.nextAt ?? 'None'}.</p>
      <p>Preparing retains your entire edited definition below, including invalid allowance text. Fresh review and separate exact confirmation would replace the current saved definition with that complete draft; saved changes are not merged. Confirmation activates normal scheduling, including a paused plan, and eligible due work may start immediately. Run now is separate.</p>
      <Button variant="outline" size="sm" type="button" disabled={disabled || !connected} aria-disabled={!controller.canAdoptRevision()} onClick={() => {
        if (disabled || !connected || !controller.canAdoptRevision()) return;
        capture('adopt'); controller.adoptRevision();
      }}>Prepare retained edits against revision {saved.revision}</Button>
    </section>}
    {inspection.status !== 'idle' && <Button variant="outline" size="sm" data-cancel-inspection="" type="button" disabled={disabled || !connected} onClick={() => {
      if (disabled || !connected) return; capture('cancel'); controller.cancelInspection();
    }}>Cancel inspection</Button>}
  </section>;
}
