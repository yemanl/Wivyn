import React, { useId } from 'react';
import { RoutineDefinitionSchema } from '@wivyn/contracts';
import type { Routine } from '@wivyn/contracts';
type Definition = Pick<Routine, 'conversationId' | 'title' | 'content' | 'schedule' | 'capabilities' | 'budget'>;
/** Parent keeps the original routine/revision and new proposal identity until a definitive reply. */
export function RoutineEditor({ value, busy, error, canReview = true, onChange, onPropose }: {
  value: Definition; busy: boolean; canReview?: boolean; error?: string; onChange(value: Definition): void; onPropose(): void;
}) {
  const instructionsId = useId();
  const set = (patch: Partial<Definition>) => { if (!busy) onChange({ ...value, ...patch }); };
  const s = value.schedule;
  const valid = RoutineDefinitionSchema.safeParse(value).success;
  return <form style={{ minWidth: 0, overflowWrap: 'anywhere' }} onKeyDown={e => { if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }} aria-label="Modify routine" aria-busy={busy} onSubmit={e => { e.preventDefault(); if (!busy && valid && canReview) onPropose(); }}>
    <fieldset disabled={busy}><legend>Plan details</legend>
      <label>Title<input value={value.title} maxLength={120} onChange={e => set({ title: e.target.value })} /></label>
      <label htmlFor={instructionsId}>Instructions</label>
      <textarea id={instructionsId} value={value.content} maxLength={8000} onChange={e => set({ content: e.target.value })} />
      <label>Schedule<select value={s.kind} onChange={e => {
        const kind = e.target.value;
        set({ schedule: kind === 'once' ? { kind, zone: s.zone, at: '' } : kind === 'daily' ? { kind, zone: s.zone, time: '09:00' } : { kind: 'weekly', zone: s.zone, time: '09:00', weekdays: [1, 2, 3, 4, 5] } });
      }}><option value="once">Once</option><option value="daily">Daily</option><option value="weekly">Weekly</option></select></label>
      <label>IANA time zone<input value={s.zone} onChange={e => set({ schedule: { ...s, zone: e.target.value } })} /></label>
      {s.kind === 'once' ? <label>UTC instant (YYYY-MM-DDTHH:mm:ss.sssZ)<input value={s.at} onChange={e => set({ schedule: { ...s, at: e.target.value } })} /></label> : <>
        <label>Local time<input type="time" step={60} value={s.time} onChange={e => set({ schedule: { ...s, time: e.target.value } })} /></label>
        {s.kind === 'weekly' && <fieldset><legend>Days</legend>{['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((label, i) => <label key={label}><input type="checkbox" checked={s.weekdays.includes(i + 1)} onChange={e => set({ schedule: { ...s, weekdays: e.target.checked ? [...s.weekdays, i + 1].sort((a, b) => a - b) : s.weekdays.filter(d => d !== i + 1) } })} />{label}</label>)}</fieldset>}
      </>}
      <p>Selected tools: {value.capabilities.map(c => c.label).join(', ') || 'None'}. Change tool selection through the owner capability controls before proposing.</p>
      {(['modelRequests', 'toolCalls', 'durationMs'] as const).map(key => <label key={key}>{({ modelRequests: 'Model requests', toolCalls: 'Tool calls', durationMs: 'Duration in milliseconds' })[key]}<input type="number" min={key === 'toolCalls' ? 0 : key === 'durationMs' ? 1000 : 1} max={key === 'modelRequests' ? 32 : key === 'toolCalls' ? 128 : 3600000} value={value.budget[key]} onChange={e => set({ budget: { ...value.budget, [key]: Number(e.target.value) } })} /></label>)}
    </fieldset>
    {error && <p role="alert">{error}</p>}
    <p>Saving creates a new preview. The current plan changes only after you confirm it. Confirming a modification activates normal scheduling for that revision, including a previously paused plan. Eligible due work may start immediately. Run now is a separate explicit operation.</p>
    <button type="submit" aria-disabled={busy || !valid || !canReview}>Review modified plan</button>
  </form>;
}
