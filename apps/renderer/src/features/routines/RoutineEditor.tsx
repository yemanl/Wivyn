import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { NativeSelect } from '../../components/ui/native-select';
import { Button } from '../../components/ui/button';
import React, { useId } from 'react';
import { RoutineDefinitionSchema } from '@wivyn/contracts';
import { allowanceFields, validateAllowance } from '../tasks/manual-configuration.js';
import type { AllowanceText, AllowanceField } from '../tasks/manual-configuration.js';
import type { Routine } from '@wivyn/contracts';
type Definition = Pick<Routine, 'conversationId' | 'title' | 'content' | 'schedule' | 'capabilities' | 'budget'>;
/** Parent keeps the original routine/revision and new proposal identity until a definitive reply. */
export function RoutineEditor({ value, fields, busy, error, canReview = true, onChange, onField, onPropose }: {
  value: Definition; fields: AllowanceText; onField(key: AllowanceField, text: string): void; busy: boolean; canReview?: boolean; error?: string; onChange(value: Definition): void; onPropose(): void;
}) {
  const instructionsId = useId();
  const set = (patch: Partial<Definition>) => { if (!busy) onChange({ ...value, ...patch }); };
  const s = value.schedule;
  const { errors, budget } = validateAllowance(fields);
  const valid = !!budget && RoutineDefinitionSchema.safeParse({ ...value, budget }).success;
  return <form noValidate style={{ minWidth: 0, overflowWrap: 'anywhere' }} onKeyDown={e => { if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }} aria-label="Modify routine" aria-busy={busy} onSubmit={e => { e.preventDefault(); if (!busy && valid && canReview) onPropose(); }}>
    <fieldset disabled={busy}><legend>Plan details</legend>
      <label>Title<Input value={value.title} maxLength={120} onChange={e => set({ title: e.target.value })} /></label>
      <label htmlFor={instructionsId}>Instructions</label>
      <Textarea id={instructionsId} value={value.content} maxLength={8000} onChange={e => set({ content: e.target.value })} />
      <label>Schedule<NativeSelect value={s.kind} onChange={e => {
        const kind = e.target.value;
        set({ schedule: kind === 'once' ? { kind, zone: s.zone, at: '' } : kind === 'daily' ? { kind, zone: s.zone, time: '09:00' } : { kind: 'weekly', zone: s.zone, time: '09:00', weekdays: [1, 2, 3, 4, 5] } });
      }}><option value="once">Once</option><option value="daily">Daily</option><option value="weekly">Weekly</option></NativeSelect></label>
      <label>IANA time zone<Input value={s.zone} onChange={e => set({ schedule: { ...s, zone: e.target.value } })} /></label>
      {s.kind === 'once' ? <label>UTC instant (YYYY-MM-DDTHH:mm:ss.sssZ)<Input value={s.at} onChange={e => set({ schedule: { ...s, at: e.target.value } })} /></label> : <>
        <label>Local time<Input type="time" step={60} value={s.time} onChange={e => set({ schedule: { ...s, time: e.target.value } })} /></label>
        {s.kind === 'weekly' && <fieldset><legend>Days</legend>{['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((label, i) => <label key={label}><input type="checkbox" checked={s.weekdays.includes(i + 1)} onChange={e => set({ schedule: { ...s, weekdays: e.target.checked ? [...s.weekdays, i + 1].sort((a, b) => a - b) : s.weekdays.filter(d => d !== i + 1) } })} />{label}</label>)}</fieldset>}
      </>}
      <p>Selected tools: {value.capabilities.map(c => c.label).join(', ') || 'None'}. Change tool selection through the owner capability controls before proposing.</p>
      <fieldset style={{ minWidth: 0 }}><legend>Execution allowance</legend>
        {allowanceFields.map(key => <div key={key}>
          <label htmlFor={`${instructionsId}-${key}`}>{({ modelRequests: 'Model requests', toolCalls: 'Tool calls', durationMs: 'Duration in milliseconds' })[key]}</label>
          <Input id={`${instructionsId}-${key}`} type="text" inputMode="numeric" value={fields[key]} aria-invalid={!!errors[key]} aria-describedby={`${instructionsId}-${key}-help`} onChange={e => { if (!busy) onField(key, e.target.value); }} style={{ maxWidth: '100%', boxSizing: 'border-box' }} />
          <p id={`${instructionsId}-${key}-help`} role={errors[key] ? 'alert' : undefined}>{errors[key] ?? (key === 'modelRequests' ? 'Decimal digits only, 1–32 model requests. Default 8.' : key === 'toolCalls' ? 'Decimal digits only, 0–128 tool executions. Default 16. Zero allows no tool executions.' : 'Decimal digits only, 1000–3600000 milliseconds. Default 600000. Exact milliseconds are retained.')}</p>
        </div>)}
      </fieldset>
    </fieldset>
    {error && <p role="alert">{error}</p>}
    <p>Saving creates a new preview. The current plan changes only after you confirm it. Confirming a modification activates normal scheduling for that revision, including a previously paused plan. Eligible due work may start immediately. Run now is a separate explicit operation.</p>
    <Button variant="outline" size="sm" type="submit" aria-disabled={busy || !valid || !canReview}>Review modified plan</Button>
  </form>;
}
