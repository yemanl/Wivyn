import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { RunNowCustodyClient, RunNowComparison } from '@wivyn/contracts';
import { createRunNowRecovery, runNowRecoverySession } from './run-now-recovery.js';
import { captureActionSource } from '../actions/action-source.js';
import type { ActionSource } from '../actions/action-source.js';
import { revealRoutineControl } from './occurrence-navigation.js';
export function RunNowRecovery({ client, connected, busy, activeReceipt, onAccepted, onReceipt, navigation }: { client: RunNowCustodyClient; connected: boolean; busy: boolean; activeReceipt?: string | null; onAccepted(proof: RunNowComparison): void; onReceipt(proof: RunNowComparison): void; navigation(): number }) {
  const callbacks = useRef({ onAccepted, navigation }); callbacks.current = { onAccepted, navigation };
  const [controller] = useState(() => createRunNowRecovery(client, runNowRecoverySession, proof => callbacks.current.onAccepted(proof), () => callbacks.current.navigation()));
  const state = useSyncExternalStore(controller.subscribe, controller.state, controller.state);
  const version = useSyncExternalStore(runNowRecoverySession.subscribe, runNowRecoverySession.version, runNowRecoverySession.version);
  const root = useRef<HTMLElement>(null), refresh = useRef<HTMLButtonElement>(null);
  const focus = useRef<ActionSource | null>(null), removedFocus = useRef(false);
  const detail = useRef<HTMLDivElement | null>(null);
  const detailRef = useCallback((node: HTMLDivElement | null) => {
    if (!node && detail.current?.contains(document.activeElement)) removedFocus.current = true;
    detail.current = node;
  }, []);
  const blocked = busy || state.busy || !connected;
  const input = state.entry?.input;
  useEffect(() => { if (connected) void controller.refresh(); }, [controller, connected, version]);
  useLayoutEffect(() => { controller.connection(connected); }, [controller, connected]);
  useLayoutEffect(() => () => { focus.current?.dispose(); controller.dispose(); }, [controller]);
  useLayoutEffect(() => {
    if (blocked) return;
    if (removedFocus.current) { removedFocus.current = false; refresh.current?.focus({ preventScroll: true }); revealRoutineControl(root.current?.closest<HTMLElement>('.capability-manager') ?? null, refresh.current); }
    const pending = focus.current; if (!pending) return; focus.current = null;
    if (!pending.finish()) return;
    // Inspect/compare/retry may add or replace the detail controls. Restore the
    // initiator (or an enabled accepted/absent action) only while the owner has not
    // deliberately moved focus elsewhere. A displaced node leaves focus visible.
    const target = pending.restore(() => root.current?.querySelector<HTMLElement>('[data-run-request-detail] button:not(:disabled):not([aria-disabled="true"])') ?? refresh.current);
    if (target) revealRoutineControl(root.current?.closest<HTMLElement>('.capability-manager') ?? null, document.activeElement as HTMLElement | null);
  });
  return <section ref={root} aria-label="Retained Run now requests" style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
    <h2>Retained Run now requests</h2>
    <p>Retained requests remain available independently of routine pages and history membership. Inspecting one never resends it.</p>
    <p>Local capture preserves the original request across quit. Discovery and inspection do not resend it.</p>
    <button ref={refresh} type="button" disabled={!connected} aria-disabled={blocked} onKeyDown={guard} onClick={() => { if (!blocked) void controller.refresh(); }}>Refresh retained Run now requests</button>
    {!state.ready && <p role="status">Local request discovery unavailable or pending. Do not assume there are no retained requests.</p>}
    {state.entries.map(entry => <p key={entry.input.requestId}><button type="button" disabled={!connected} aria-disabled={blocked} onKeyDown={guard} onClick={() => {
      if (blocked) return;
      focus.current?.dispose(); focus.current = captureActionSource(document.activeElement instanceof HTMLElement ? document.activeElement : null);
      void controller.inspect(entry.input);
    }}>Inspect retained Run now: {entry.input.routineId}</button> Control: {entry.input.requestId}. Captured locally: {entry.capturedAt}.</p>)}
    {input && state.accepted?.input.requestId === input.requestId && <p role="status">Verified accepted. Occurrence: {state.accepted.acknowledgement.occurrenceId}. Source conversation: {state.accepted.input.conversationId}. Local custody cleanup is separate from acceptance.{state.proof?.disposition !== 'accepted' ? ' Compare this exact retained request again before acknowledgement.' : ''}</p>}
    <p data-run-request-status role={state.phase === 'unavailable' || state.phase === 'uncertain' ? 'alert' : 'status'} aria-live="polite">{state.message}</p>
    {input && <div data-run-request-detail ref={detailRef}>
      <h3>Exact retained request</h3>
      <p>Source conversation: {input.conversationId}. Routine: {input.routineId}. Expected revision: {input.expectedRevision}. Control request: {input.requestId}.</p>
      <p>Captured locally: <time dateTime={state.entry!.capturedAt}>{state.entry!.capturedAt}</time>. This is not Engine acceptance or reservation time.</p>
      <button type="button" disabled={!connected} aria-disabled={blocked || state.phase === 'uncertain'} onKeyDown={guard} onClick={() => { if (!blocked) { focus.current?.dispose(); focus.current = captureActionSource(document.activeElement instanceof HTMLElement ? document.activeElement : null); void controller.compare(); } }}>Compare retained request</button>
      {state.phase === 'checking' && <p role="status">Checking exact Engine custody without resending…</p>}
      {state.proof?.disposition === 'accepted' && <>
        {activeReceipt && activeReceipt !== input.requestId && <p role="status">A newer explicit run receipt remains open. This retained request was accepted; it does not replace that receipt.</p>}
        <button type="button" disabled={blocked || !!activeReceipt && activeReceipt !== input.requestId} onKeyDown={guard} onClick={() => { if (!blocked && state.proof?.disposition === 'accepted' && (!activeReceipt || activeReceipt === input.requestId)) onReceipt(state.proof); }}>View accepted requested run</button>
        <button type="button" disabled={!connected} aria-disabled={blocked || state.proof?.disposition !== 'accepted'} onKeyDown={guard} onClick={() => { if (!blocked) { focus.current?.dispose(); focus.current = captureActionSource(document.activeElement instanceof HTMLElement ? document.activeElement : null); void controller.acknowledge(); } }}>Acknowledge accepted request</button>
      </>}
      {state.proof?.disposition === 'absent' && <>
        <button type="button" disabled={!connected} aria-disabled={blocked || state.proof?.disposition !== 'absent'} onKeyDown={guard} onClick={() => { if (!blocked) { focus.current?.dispose(); focus.current = captureActionSource(document.activeElement instanceof HTMLElement ? document.activeElement : null); void controller.retry(); } }}>Retry original request</button>
        <button type="button" disabled={!connected} aria-disabled={blocked || state.proof?.disposition !== 'absent'} onKeyDown={guard} onClick={() => { if (!blocked) { focus.current?.dispose(); focus.current = captureActionSource(document.activeElement instanceof HTMLElement ? document.activeElement : null); void controller.release(); } }}>Release retained request</button>
      </>}
    </div>}
  </section>;
}
function guard(event: React.KeyboardEvent<HTMLButtonElement>) { if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) event.preventDefault(); }
