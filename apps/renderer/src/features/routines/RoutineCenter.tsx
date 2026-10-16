import React from 'react';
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
export function RoutineCenter({ routines, proposals, occurrences, busy, now, error, onConfirm, onControl, onEdit, onReload, onMore }: {
  routines: readonly Routine[]; proposals: readonly RoutineProposalView[]; occurrences: readonly Occurrence[];
  busy: boolean; now: string; error?: string; onConfirm(input: ReturnType<typeof RoutineDecisionSchema.parse>): void;
  onControl(operation: 'pause' | 'resume' | 'end' | 'runNow', routine: Routine): void;
  onEdit(routine: Routine): void; onReload(): void; onMore?: () => void;
}) {
  return <section aria-label="Routines" aria-busy={busy}>
    <h2>Routines</h2>
    <p>Review a plan proposed in chat before it can run. Changes need a new confirmation.</p>
    <p>Wivyn must be running. Sleep and full Quit stop execution. On return, only the latest run within 60 minutes can start. One unfinished run per plan; four tasks at most.</p>
    <p>Missing provider, disconnected tools and changed permissions can block a run. Wivyn will not connect tools or grant permissions for you.</p>
    {error && <p role="alert">{error}</p>}
    <button type="button" disabled={busy} onClick={() => { if (!busy) onReload(); }}>Refresh routines</button>
    <ul aria-label="Plans awaiting confirmation">{proposals.map(({ proposal: p, state }) => {
      const canConfirm = !busy && state === 'pending' && Date.parse(now) < Date.parse(p.expiresAt);
      return <li key={p.proposalId}>
        <h3>{p.title}</h3><p>{scheduleText(p.schedule)}</p>
        <p>Originating chat: {p.conversationId}</p><p style={text}>{p.content}</p>
        <p>Tools: {p.capabilities.map(c => c.label).join(', ') || 'None'}</p>
        <p>Limit: {p.budget.modelRequests} model requests, {p.budget.toolCalls} tool calls, {p.budget.durationMs / 1000} seconds. Your model provider receives the instructions.</p>
        <p>Missing local times are skipped; repeated times run at the earlier instant. The time zone stays fixed.</p>
        <p role="status">{state === 'pending' && !canConfirm && !busy ? 'expired' : state}. Confirmation expires at {p.expiresAt}.</p>
        <button type="button" disabled={!canConfirm} onClick={() => { if (canConfirm) onConfirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: p.expectedRevision }); }}>Confirm this exact plan</button>
      </li>;
    })}</ul>
    {!routines.length && <p>No confirmed routines. Describe a one-time, daily or weekly plan in chat.</p>}
    <ol aria-label="Confirmed routines">{routines.map(r => <li key={r.routineId}>
      <h3>{r.title}</h3><p>{scheduleText(r.schedule)}</p><p style={text}>{r.content}</p>
      <p role="status">{r.status}; revision {r.revision}. Next: {r.nextAt ?? 'No scheduled run'}.</p>
      {r.status !== 'ended' && <>
        <button type="button" disabled={busy} onClick={() => { if (!busy) onControl(r.status === 'active' ? 'pause' : 'resume', r); }}>{r.status === 'active' ? 'Pause' : 'Resume'}</button>
        <button type="button" disabled={busy} onClick={() => { if (!busy) onControl('runNow', r); }}>Run now</button>
        <button type="button" disabled={busy} onClick={() => { if (!busy) onEdit(r); }}>Modify plan</button>
        <button type="button" disabled={busy} onClick={() => { if (!busy) onControl('end', r); }}>End plan</button>
      </>}
      <ul aria-label={`Runs for ${r.title}`}>{occurrences.filter(o => o.routineId === r.routineId).map(o => <li key={o.occurrenceId}>{o.scheduledAt}: {o.status}{o.reason === 'none' ? '' : ` (${reasonText[o.reason]})`}</li>)}</ul>
    </li>)}</ol>
    {onMore && <button type="button" disabled={busy} onClick={() => { if (!busy) onMore(); }}>Load more routines</button>}
  </section>;
}
