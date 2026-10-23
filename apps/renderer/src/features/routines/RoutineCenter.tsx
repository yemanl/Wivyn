import { Button } from '../../components/ui/button';
import { CalendarClock, CircleStop, History, Pause, Pencil, Play, RefreshCw, Zap } from 'lucide-react';
import { Badge } from '../../components/ui/badge';
import { RowGroup, Time, Toolbar } from '../../components/feature-page';
import { WorkRow } from '../../components/WorkRow';
import { ConfirmationAction } from '../../components/ai-elements/confirmation';
import React from 'react';
import { OwnerConfirmation, confirmationAnswers } from '../../components/OwnerConfirmation';
import type { Occurrence, Routine, RoutineProposalView } from '@wivyn/contracts';
import { RoutineDecisionSchema } from '@wivyn/contracts';
const text = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } as const;
const reasonText: Record<Occurrence['reason'], string> = {
  none: '', capacity: 'Waiting for a task slot', provider_unavailable: 'Configure a model provider',
  connection_required: 'Connect the required tools to continue', policy_denied: 'Permissions changed; review the plan',
  paused: 'Paused before the run started', expired: 'Outside the 60-minute grace period',
  dst_gap: 'This local time does not exist', superseded: 'The plan changed before the run started',
};
export function scheduleText(s: Routine['schedule']) {
  if (s.kind === 'once') return `Once at ${s.at} (${s.zone})`;
  const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  return `${s.kind === 'daily' ? 'Every day' : s.weekdays.map(d => days[d - 1]).join(', ')} at ${s.time} (${s.zone})`;
}
/** Parent owns IDs, drafts, expiry clock, pagination and unresolved replies. No IPC/storage/timers here. */
export function RoutineCenter({ routines, proposals, occurrences, busy, now, error, onConfirm, onControl, onEdit, onReload, onMore, activeOnly = false, onActiveOnly, pageStatus = 'ready', hasPage = true, connected = true, occurrencesUnavailable = false, onOpenOccurrence, onPrepareExpired }: {
  onPrepareExpired?(value: RoutineProposalView): void;
  onOpenOccurrence?(routine: Routine, occurrence: Occurrence): void;
  activeOnly?: boolean; onActiveOnly?(value: boolean): void; pageStatus?: 'idle' | 'loading' | 'ready' | 'unavailable'; hasPage?: boolean; connected?: boolean; occurrencesUnavailable?: boolean;
  routines: readonly Routine[]; proposals: readonly RoutineProposalView[]; occurrences: readonly Occurrence[];
  busy: boolean; now: string; error?: string; onConfirm(input: ReturnType<typeof RoutineDecisionSchema.parse>): void;
  onControl(operation: 'pause' | 'resume' | 'end' | 'runNow', routine: Routine): void;
  onEdit(routine: Routine): void; onReload(): void; onMore?: () => void;
}) {
  const blocked = busy || !connected;
  const paging = blocked || pageStatus === 'loading';
  return <section className="work-surface flex flex-col gap-4" aria-label="Routines" aria-busy={busy}>
    <div className="flex items-start justify-between gap-4">
      <div className="flex flex-col gap-1">
        <h2>Routines</h2>
        <p className="text-xs text-subtle-foreground">Review a plan proposed in chat before it can run. Changes need a new confirmation.</p>
        <p className="text-xs text-subtle-foreground">Wivyn must be running. Sleep and full Quit stop execution. On return, only the latest run within 60 minutes can start. One unfinished run per plan; four tasks at most.</p>
        <p className="text-xs text-subtle-foreground">Missing provider, disconnected tools and changed permissions can block a run. Wivyn will not connect tools or grant permissions for you.</p>
      </div>
      <Button variant="outline" size="sm" type="button" disabled={!connected} aria-disabled={paging} onClick={() => { if (!paging) onReload(); }}><RefreshCw aria-hidden="true" />Refresh routines</Button>
    </div>
    {error && <p role="alert">{error}</p>}
    <ul aria-label="Plans awaiting confirmation" className="flex flex-col gap-3 empty:hidden">{proposals.map(({ proposal: p, state }) => {
      const canConfirm = !blocked && state === 'pending' && Date.parse(now) < Date.parse(p.expiresAt);
      const expired = state === 'expired' || (state === 'pending' && Date.parse(now) >= Date.parse(p.expiresAt));
      return <WorkRow key={p.proposalId} className="work-row-confirmation p-0"><OwnerConfirmation approvalId={p.proposalId} source="Routine plan" pending={state === 'pending'} tone={expired ? 'expired' : state === 'superseded' ? 'risk' : undefined}>
        <div className="flex flex-col gap-1"><h3>{p.title}</h3><p className="text-[13px] text-muted-foreground">{scheduleText(p.schedule)}</p></div>
        <p style={text} className="text-sm text-foreground">{p.content}</p>
        <ul className="confirmation-effects"><li data-effect={p.expectedRevision === 0 ? '+' : '~'}><p style={text}>Tools: {p.capabilities.map(c => `${c.label} (${c.id})`).join(', ') || 'None'}</p></li>
          <li data-effect="·"><p>Limit: {p.budget.modelRequests} model requests, {p.budget.toolCalls} tool calls, {p.budget.durationMs / 1000} seconds. Your model provider receives the instructions.</p></li>
          <li data-effect="·"><p>Missing local times are skipped; repeated times run at the earlier instant. The time zone stays fixed.</p></li>
        </ul>
        <div className="flex flex-col gap-0.5 font-mono text-[11px] leading-relaxed text-subtle-foreground [&_p]:text-[11px] [&_p]:text-subtle-foreground">
          <p>Proposal: {p.proposalId}</p><p>Originating chat: {p.conversationId}</p>
          <p className="font-sans">Routine: {p.routineId}; expected revision {p.expectedRevision}. Digest: {p.digest}. Confirming activates normal scheduling for this revision, including a previously paused plan. Eligible due work may start immediately. Run now is a separate explicit operation.</p>
        </div>
        <p role="status" className="text-xs">{state === 'pending' && !canConfirm && !blocked ? 'expired' : state}. Confirmation expires at {p.expiresAt}.</p>
        <div className={confirmationAnswers}><ConfirmationAction type="button" data-proposal-confirm={p.proposalId} disabled={!canConfirm} onClick={() => { if (canConfirm) onConfirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: p.expectedRevision }); }}>Confirm this exact plan</ConfirmationAction>
        {state === 'expired' && p.expectedRevision === 0 && onPrepareExpired && <>
          <p>The original confirmation expired. Preparing a fresh review copies this definition for editing and does not activate work. Review creates a new preview; separate confirmation is required.</p>
          <ConfirmationAction variant="outline" type="button" data-expired-prepare={p.proposalId} disabled={blocked} onKeyDown={event => { if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) event.preventDefault(); }} onClick={() => { if (!blocked) onPrepareExpired({ proposal: p, state }); }}>Prepare a fresh review</ConfirmationAction>
        </>}
        </div>
      </OwnerConfirmation></WorkRow>;
    })}</ul>
    <Toolbar>
      <label><input type="checkbox" checked={activeOnly} disabled={!connected} aria-disabled={busy} onChange={event => { if (!blocked) onActiveOnly?.(event.target.checked); }} />Show only active routines</label>
      <p role="status" aria-live="polite" className="ml-auto text-xs text-subtle-foreground">{pageStatus === 'loading' ? 'Loading routine page…' : pageStatus === 'ready' ? routines.length ? `${routines.length} routines on this page.` : onMore ? 'No matching routines were found on this page. Continue to the next page.' : 'No matching routines were found on this page.' : ''}</p>
    </Toolbar>
    <p className="-mt-2 text-xs text-subtle-foreground">Active means the saved plan is active; it does not guarantee dispatch or available tools and provider. Refresh from the beginning to see later additions or status changes behind this page.</p>
    {pageStatus === 'unavailable' && <p role="alert">Could not read routine page. {hasPage ? 'Showing the last confirmed page; it may be out of date. ' : ''}Use Refresh routines to retry from the beginning.</p>}
    {occurrencesUnavailable && <p role="alert">Could not read routine occurrences. Refresh authoritative Engine state.</p>}
    <RowGroup aria-label="Confirmed routines" aria-busy={pageStatus === 'loading'} className="empty:hidden">{routines.map(r => <WorkRow key={r.routineId} icon={CalendarClock} data-routine-id={r.routineId} className="py-4"
      title={<div className="flex items-center gap-2"><h3>{r.title}</h3><Badge variant={r.status === 'active' ? 'secondary' : 'outline'} className={r.status === 'active' ? 'text-accent' : 'text-subtle-foreground'}>{r.status}</Badge></div>}>
      <p className="text-[13px] text-muted-foreground">{scheduleText(r.schedule)}</p>
      <p style={text} className="text-[13px] text-foreground">{r.content}</p>
      <p role="status" className="text-xs text-subtle-foreground">{r.status}; revision {r.revision}. Next: {r.nextAt ? <Time value={r.nextAt} /> : 'No scheduled run'}.</p>
      {r.status !== 'ended' && <div className="mt-1 -ml-2 flex flex-wrap gap-1">
        <Button variant="ghost" size="sm" type="button" disabled={paging} onClick={() => { if (!paging) onControl(r.status === 'active' ? 'pause' : 'resume', r); }}>{r.status === 'active' ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}{r.status === 'active' ? 'Pause' : 'Resume'}</Button>
        <Button variant="ghost" size="sm" type="button" disabled={paging} onKeyDown={event => { if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) event.preventDefault(); }} onClick={() => { if (!paging) onControl('runNow', r); }}><Zap aria-hidden="true" />Run now</Button>
        <Button variant="ghost" size="sm" type="button" disabled={paging} onClick={() => { if (!paging) onEdit(r); }}><Pencil aria-hidden="true" />Modify plan</Button>
        <Button variant="ghost" size="sm" type="button" className="text-destructive hover:text-destructive" disabled={paging} onClick={() => { if (!paging) onControl('end', r); }}><CircleStop aria-hidden="true" />End plan</Button>
      </div>}
      <ul aria-label={`Runs for ${r.title}`} className="mt-2 flex flex-col overflow-hidden rounded-lg border empty:hidden">{occurrences.filter(o => o.routineId === r.routineId).map(o => <WorkRow key={o.occurrenceId} icon={History} data-occurrence-id={o.occurrenceId} style={text} className="border-b px-3 py-2.5 last:border-b-0 [&_.work-row-icon_svg]:size-3.5">
        <div className="flex min-w-0 items-start gap-3"><div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="text-xs text-foreground"><Time value={o.scheduledAt} />. {o.kind === 'scheduled' ? 'Scheduled' : 'Run now'}; saved revision {o.revision}.</p>
          <p className="text-xs text-subtle-foreground">Scheduling state: {o.status}{o.reason === 'none' ? '' : ` (${reasonText[o.reason]})`}. Scheduling settlement does not establish the task outcome.</p>
        </div>
        {o.taskId ? <Button variant="outline" size="xs" type="button" data-occurrence-open={o.occurrenceId} disabled={blocked || !onOpenOccurrence}
          aria-label={`Open run task: ${o.scheduledAt}, ${o.kind === 'scheduled' ? 'Scheduled' : 'Run now'}, revision ${o.revision}`}
          onKeyDown={event => { if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) event.preventDefault(); }}
          onClick={() => { if (!blocked) onOpenOccurrence?.(r, o); }}>Open run task</Button> : <p className="shrink-0 text-xs text-subtle-foreground">No task is available for this run.</p>}
      </div></WorkRow>)}</ul>
    </WorkRow>)}</RowGroup>
    {onMore && <Button variant="outline" size="sm" className="self-start" type="button" disabled={paging || pageStatus !== 'ready'} onClick={() => { if (!paging && pageStatus === 'ready') onMore(); }}>Load more routines</Button>}
  </section>;
}
