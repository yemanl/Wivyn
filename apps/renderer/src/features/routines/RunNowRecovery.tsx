import { Button } from '../../components/ui/button';
import { Badge } from '../../components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip';
import { Time } from '../../components/feature-page';
import { RefreshCw, Zap } from 'lucide-react';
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
  const focus = useRef<ActionSource | null>(null), removedFocus = useRef<ActionSource | null>(null);
  // Recovery reads keep their initiator mounted. A direct blur to nonfocusable
  // content relinquishes focus just as moving to another control does.
  function captureFocus(origin: HTMLElement | null) {
    if (!origin) return;
    // Movement observation must stay live until the request is consumed: a blur that
    // Chromium dispatches while React removes the initiator is not an owner decision, and
    // the owner may still deliberately move afterwards.
    const source = captureActionSource(origin);
    /**
     * Ownership is decided at commit time from the DOM plus the recorded movement, never
     * from blur-event ordering. A detached origin had its own control intentionally taken
     * away, so discovery may take focus unless the owner moved to another control in the
     * meantime (`source.finish()` records that). A still-connected but unfocused origin is
     * a deliberate direct blur and keeps the owner's position.
     */
    const finish = () => {
      if (!source.finish()) return false;
      return !origin.isConnected || origin.ownerDocument.activeElement === origin;
    };
    focus.current?.dispose();
    focus.current = { ...source, finish, dispose: finish };
  }
  const detail = useRef<HTMLDivElement | null>(null);
  const detailRef = useCallback((node: HTMLDivElement | null) => {
    // The detail can be taken away without a local action (for example authoritative
    // settlement from another controller). Capture ownership at that instant so later
    // deliberate owner movement is still observed and respected.
    if (!node && detail.current?.contains(document.activeElement)) {
      const active = document.activeElement;
      const source = captureActionSource(active instanceof HTMLElement ? active : null);
      removedFocus.current = { ...source, finish: () => source.finish() };
    }
    detail.current = node;
  }, []);
  const blocked = busy || state.busy || !connected;
  const input = state.entry?.input;
  useEffect(() => { if (connected) void controller.refresh(); }, [controller, connected, version]);
  useLayoutEffect(() => { controller.connection(connected); }, [controller, connected]);
  useLayoutEffect(() => () => { focus.current?.dispose(); controller.dispose(); }, [controller]);
  useLayoutEffect(() => {
    if (blocked) return;
    const pending = focus.current;
    // An authoritative removal is announced once. Focus returns to discovery only while
    // the initiating action still owns focus (its guard passes), or when its own focused
    // control was removed without later owner movement. A deliberate move or a direct
    // blur while cleanup was pending keeps the owner's position and scroll.
    if (state.removed) {
      controller.consumeRemoval();
      const contained = removedFocus.current; removedFocus.current = null; focus.current = null;
      if (pending) {
        if (!pending.finish()) return;
        contained?.dispose();
        refresh.current?.focus({ preventScroll: true }); revealRoutineControl(root.current?.closest<HTMLElement>('.capability-manager') ?? null, refresh.current);
        return;
      }
      if (contained) {
        // Same rule without a local pending action: restore only while the owner has not
        // moved to another control since its focused control disappeared.
        const owned = contained.finish();
        contained.dispose();
        if (!owned) return;
        refresh.current?.focus({ preventScroll: true }); revealRoutineControl(root.current?.closest<HTMLElement>('.capability-manager') ?? null, refresh.current);
      }
      return;
    }
    removedFocus.current?.dispose(); removedFocus.current = null;
    if (!pending) return; focus.current = null;
    if (!pending.finish()) return;
    // Inspect/compare/retry may add or replace the detail controls. Restore the
    // initiator (or an enabled accepted/absent action) only while the owner has not
    // deliberately moved focus elsewhere. A displaced node leaves focus visible.
    const target = pending.restore(() => root.current?.querySelector<HTMLElement>('[data-run-request-detail] button:not(:disabled):not([aria-disabled="true"])') ?? refresh.current);
    if (target) revealRoutineControl(root.current?.closest<HTMLElement>('.capability-manager') ?? null, document.activeElement as HTMLElement | null);
  });
  const quiet = state.ready && !state.entries.length && !input && !state.message;
  return <section ref={root} data-quiet={quiet || undefined} className="work-surface work-recovery flex flex-col gap-3 rounded-xl border bg-card px-5 py-4 data-quiet:py-2.5" aria-label="Retained Run now requests" style={{ overflowWrap: 'anywhere' }}>
    <div className="flex items-start gap-3">
      <Zap aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-subtle-foreground in-data-quiet:mt-1.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-h-7 items-center gap-2"><h2 className="text-sm">Retained Run now requests</h2>{quiet && <span className="text-xs text-subtle-foreground">None</span>}{state.ready && state.entries.length > 0 && <Badge variant="secondary">{state.entries.length}</Badge>}</div>
        {!quiet && <p className="text-xs text-subtle-foreground">Retained requests remain available independently of routine pages and history membership. Inspecting one never resends it.</p>}
        {!quiet && <p className="text-xs text-subtle-foreground">Local capture preserves the original request across quit. Discovery and inspection do not resend it.</p>}
      </div>
      <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" className="shrink-0 text-subtle-foreground" aria-label="Refresh retained Run now requests" ref={refresh} type="button" disabled={!connected} aria-disabled={blocked} onKeyDown={guard} onClick={() => { if (!blocked) void controller.refresh(); }}><RefreshCw aria-hidden="true" /></Button></TooltipTrigger><TooltipContent>Refresh</TooltipContent></Tooltip>
    </div>
    {!state.ready && <p role="status" className="text-xs">Local request discovery unavailable or pending. Do not assume there are no retained requests.</p>}
    <ul aria-label="Retained Run now request list" className="flex flex-col divide-y overflow-hidden rounded-lg border empty:hidden">{state.entries.map(entry => <li key={entry.input.requestId} className="flex items-center gap-3 px-3 py-2.5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-xs text-foreground">Run now · captured <Time value={entry.capturedAt} /></p>
        <p className="font-mono text-[11px] text-subtle-foreground">Routine {entry.input.routineId} · Control {entry.input.requestId}</p>
      </div>
      <Button variant="outline" size="xs" className="shrink-0" aria-label={`Inspect retained Run now: ${entry.input.routineId}`} type="button" disabled={!connected} aria-disabled={blocked} onKeyDown={guard} onClick={() => {
      if (blocked) return;
      captureFocus(document.activeElement instanceof HTMLElement ? document.activeElement : null);
      void controller.inspect(entry.input);
    }}>Inspect</Button>
    </li>)}</ul>
    {input && state.accepted?.input.requestId === input.requestId && <p role="status" className="text-xs">Verified accepted. Occurrence: {state.accepted.acknowledgement.occurrenceId}. Source conversation: {state.accepted.input.conversationId}. Local custody cleanup is separate from acceptance.{state.proof?.disposition !== 'accepted' ? ' Compare this exact retained request again before acknowledgement.' : ''}</p>}
    <p data-run-request-status className="text-xs" role={state.phase === 'unavailable' || state.phase === 'uncertain' ? 'alert' : 'status'} aria-live="polite">{state.message}</p>
    {input && <div data-run-request-detail ref={detailRef} className="flex flex-col gap-2 rounded-lg border bg-background p-4">
      <h3 className="text-[13px]">Exact retained request</h3>
      <p className="font-mono text-[11px] text-subtle-foreground">Source conversation: {input.conversationId}. Routine: {input.routineId}. Expected revision: {input.expectedRevision}. Control request: {input.requestId}.</p>
      <p className="text-xs">Captured locally: <Time value={state.entry!.capturedAt} />. This is not Engine acceptance or reservation time.</p>
      <div className="mt-1 flex flex-wrap gap-2">
      <Button size="sm" type="button" disabled={!connected} aria-disabled={blocked || state.phase === 'uncertain'} onKeyDown={guard} onClick={() => { if (!blocked) { captureFocus(document.activeElement instanceof HTMLElement ? document.activeElement : null); void controller.compare(); } }}>Compare retained request</Button>
      </div>
      {state.phase === 'checking' && <p role="status" className="text-xs">Checking exact Engine custody without resending…</p>}
      {state.proof?.disposition === 'accepted' && <div className="flex flex-wrap gap-2">
        {activeReceipt && activeReceipt !== input.requestId && <p role="status" className="text-xs">A different run receipt is open. Choose View to make this exact retained request the current receipt; late comparisons cannot replace it automatically.</p>}
        <Button variant="outline" size="sm" type="button" disabled={blocked} onKeyDown={guard} onClick={() => { if (!blocked && state.proof?.disposition === 'accepted') onReceipt(state.proof); }}>View accepted requested run</Button>
        <Button variant="outline" size="sm" type="button" disabled={!connected} aria-disabled={blocked || state.proof?.disposition !== 'accepted'} onKeyDown={guard} onClick={() => { if (!blocked) { captureFocus(document.activeElement instanceof HTMLElement ? document.activeElement : null); void controller.acknowledge(); } }}>Acknowledge accepted request</Button>
      </div>}
      {state.proof?.disposition === 'absent' && <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" type="button" disabled={!connected} aria-disabled={blocked || state.proof?.disposition !== 'absent'} onKeyDown={guard} onClick={() => { if (!blocked) { captureFocus(document.activeElement instanceof HTMLElement ? document.activeElement : null); void controller.retry(); } }}>Retry original request</Button>
        <Button variant="outline" size="sm" type="button" disabled={!connected} aria-disabled={blocked || state.proof?.disposition !== 'absent'} onKeyDown={guard} onClick={() => { if (!blocked) { captureFocus(document.activeElement instanceof HTMLElement ? document.activeElement : null); void controller.release(); } }}>Release retained request</Button>
      </div>}
    </div>}
  </section>;
}
function guard(event: React.KeyboardEvent<HTMLButtonElement>) { if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) event.preventDefault(); }
