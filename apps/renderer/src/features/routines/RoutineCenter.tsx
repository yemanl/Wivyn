import { Button } from '../../components/ui/button';
import { CalendarClock, History } from 'lucide-react';
import { WorkRow } from '../../components/WorkRow';
import { ConfirmationAction } from '../../components/ai-elements/confirmation';
import React from 'react';
import { OwnerConfirmation } from '../../components/OwnerConfirmation';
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
  return <section className="work-surface" aria-label="Routines" aria-busy={busy}>
    <h2>Routines</h2>
    <p>Review a plan proposed in chat before it can run. Changes need a new confirmation.</p>
    <p>Wivyn must be running. Sleep and full Quit stop execution. On return, only the latest run within 60 minutes can start. One unfinished run per plan; four tasks at most.</p>
    <p>Missing provider, disconnected tools and changed permissions can block a run. Wivyn will not connect tools or grant permissions for you.</p>
    {error && <p role="alert">{error}</p>}
    <Button variant="outline" size="sm" type="button" disabled={!connected} aria-disabled={paging} onClick={() => { if (!paging) onReload(); }}>Refresh routines</Button>
    <ul aria-label="Plans awaiting confirmation">{proposals.map(({ proposal: p, state }) => {
      const canConfirm = !blocked && state === 'pending' && Date.parse(now) < Date.parse(p.expiresAt);
      const expired = state === 'expired' || (state === 'pending' && Date.parse(now) >= Date.parse(p.expiresAt));
      return <WorkRow key={p.proposalId} className="work-row-confirmation"><OwnerConfirmation approvalId={p.proposalId} source="Routine plan" pending={state === 'pending'} tone={expired ? 'expired' : state === 'superseded' ? 'risk' : undefined}>
        <h3>{p.title}</h3><p>Proposal: {p.proposalId}</p><p>{scheduleText(p.schedule)}</p>
        <p>Originating chat: {p.conversationId}</p><p style={text}>{p.content}</p>
        <ul className="confirmation-effects"><li data-effect={p.expectedRevision === 0 ? '+' : '~'}><p style={text}>Tools: {p.capabilities.map(c => `${c.label} (${c.id})`).join(', ') || 'None'}</p>
        <p>Routine: {p.routineId}; expected revision {p.expectedRevision}. Digest: {p.digest}. Confirming activates normal scheduling for this revision, including a previously paused plan. Eligible due work may start immediately. Run now is a separate explicit operation.</p>
        <p>Limit: {p.budget.modelRequests} model requests, {p.budget.toolCalls} tool calls, {p.budget.durationMs / 1000} seconds. Your model provider receives the instructions.</p>
        <p>Missing local times are skipped; repeated times run at the earlier instant. The time zone stays fixed.</p>
        </li></ul>
        <p role="status">{state === 'pending' && !canConfirm && !blocked ? 'expired' : state}. Confirmation expires at {p.expiresAt}.</p>
        <div className="confirmation-answers"><ConfirmationAction type="button" data-proposal-confirm={p.proposalId} disabled={!canConfirm} onClick={() => { if (canConfirm) onConfirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: p.expectedRevision }); }}>Confirm this exact plan</ConfirmationAction>
        {state === 'expired' && p.expectedRevision === 0 && onPrepareExpired && <>
          <p>The original confirmation expired. Preparing a fresh review copies this definition for editing and does not activate work. Review creates a new preview; separate confirmation is required.</p>
          <ConfirmationAction variant="outline" type="button" data-expired-prepare={p.proposalId} disabled={blocked} onKeyDown={event => { if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) event.preventDefault(); }} onClick={() => { if (!blocked) onPrepareExpired({ proposal: p, state }); }}>Prepare a fresh review</ConfirmationAction>
        </>}
        </div>
      </OwnerConfirmation></WorkRow>;
    })}</ul>
    <label><input type="checkbox" checked={activeOnly} disabled={!connected} aria-disabled={busy} onChange={event => { if (!blocked) onActiveOnly?.(event.target.checked); }} />Show only active routines</label>
    <p>Active means the saved plan is active; it does not guarantee dispatch or available tools and provider. Refresh from the beginning to see later additions or status changes behind this page.</p>
    <p role="status" aria-live="polite">{pageStatus === 'loading' ? 'Loading routine page…' : pageStatus === 'ready' ? routines.length ? `${routines.length} routines on this page.` : onMore ? 'No matching routines were found on this page. Continue to the next page.' : 'No matching routines were found on this page.' : ''}</p>
    {pageStatus === 'unavailable' && <p role="alert">Could not read routine page. {hasPage ? 'Showing the last confirmed page; it may be out of date. ' : ''}Use Refresh routines to retry from the beginning.</p>}
    {occurrencesUnavailable && <p role="alert">Could not read routine occurrences. Refresh authoritative Engine state.</p>}
    <ol aria-label="Confirmed routines" aria-busy={pageStatus === 'loading'}>{routines.map(r => <WorkRow key={r.routineId} icon={CalendarClock} data-routine-id={r.routineId} title={<h3>{r.title}</h3>}>
      <p>{scheduleText(r.schedule)}</p><p style={text}>{r.content}</p>
      <p role="status">{r.status}; revision {r.revision}. Next: {r.nextAt ?? 'No scheduled run'}.</p>
      {r.status !== 'ended' && <>
        <Button variant="outline" size="sm" type="button" disabled={paging} onClick={() => { if (!paging) onControl(r.status === 'active' ? 'pause' : 'resume', r); }}>{r.status === 'active' ? 'Pause' : 'Resume'}</Button>
        <Button variant="outline" size="sm" type="button" disabled={paging} onKeyDown={event => { if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) event.preventDefault(); }} onClick={() => { if (!paging) onControl('runNow', r); }}>Run now</Button>
        <Button variant="outline" size="sm" type="button" disabled={paging} onClick={() => { if (!paging) onEdit(r); }}>Modify plan</Button>
        <Button variant="outline" size="sm" type="button" disabled={paging} onClick={() => { if (!paging) onControl('end', r); }}>End plan</Button>
      </>}
      <ul aria-label={`Runs for ${r.title}`}>{occurrences.filter(o => o.routineId === r.routineId).map(o => <WorkRow key={o.occurrenceId} icon={History} data-occurrence-id={o.occurrenceId} style={text}>
        <p><time dateTime={o.scheduledAt}>{o.scheduledAt}</time>. {o.kind === 'scheduled' ? 'Scheduled' : 'Run now'}; saved revision {o.revision}.</p>
        <p>Scheduling state: {o.status}{o.reason === 'none' ? '' : ` (${reasonText[o.reason]})`}. Scheduling settlement does not establish the task outcome.</p>
        {o.taskId ? <Button variant="outline" size="sm" type="button" data-occurrence-open={o.occurrenceId} disabled={blocked || !onOpenOccurrence}
          aria-label={`Open run task: ${o.scheduledAt}, ${o.kind === 'scheduled' ? 'Scheduled' : 'Run now'}, revision ${o.revision}`}
          onKeyDown={event => { if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) event.preventDefault(); }}
          onClick={() => { if (!blocked) onOpenOccurrence?.(r, o); }}>Open run task</Button> : <p>No task is available for this run.</p>}
      </WorkRow>)}</ul>
    </WorkRow>)}</ol>
    {onMore && <Button variant="outline" size="sm" type="button" disabled={paging || pageStatus !== 'ready'} onClick={() => { if (!paging && pageStatus === 'ready') onMore(); }}>Load more routines</Button>}
  </section>;
}
