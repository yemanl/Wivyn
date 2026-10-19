import React, { useId, useRef, useState, useEffect } from 'react';
import { allowanceFields } from './manual-configuration';
import type { createManualConfiguration, ManualConfigurationState } from './manual-configuration';
const labels = { modelRequests: 'Model requests', toolCalls: 'Tool executions', durationMs: 'Duration (milliseconds)' } as const;
export function ManualTaskConfiguration({ controller, state, disabled, onReview }: {
  controller: ReturnType<typeof createManualConfiguration>; state: ManualConfigurationState; disabled: boolean; onReview(): boolean;
}) {
  const id = useId(); const form = useRef<HTMLFormElement>(null); const [failed, setFailed] = useState(0);
  useEffect(() => { if (failed) form.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus({ preventScroll: true }); }, [failed]);
  return <form ref={form} aria-label="Configure task" noValidate style={{ minWidth: 0, overflowWrap: 'anywhere' }}
    onKeyDown={e => { if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }}
    onSubmit={e => { e.preventDefault(); if (!disabled && !onReview()) setFailed(n => n + 1); }}>
    <fieldset disabled={disabled} style={{ minWidth: 0 }}><legend>Task capabilities</legend>
      <p>Initially all available capabilities are selected. Choose any subset, including none. Refresh never selects later grants.</p>
      {state.status === 'loading' && <p role="status">Reading current capabilities…</p>}
      {state.status === 'ready' && state.choices.length === 0 && <p>No capabilities currently available.</p>}
      {state.choices.map(choice => {
        const selected = state.selected.some(c => c.id === choice.id && c.label === choice.label);
        const obsolete = state.selected.some(c => c.id === choice.id && c.label !== choice.label);
        return <label key={choice.id} style={{ display: 'block' }}><input type="checkbox" checked={selected} disabled={obsolete} onChange={e => controller.toggle(choice.id, e.target.checked)} />{choice.label} <span>({choice.id})</span></label>;
      })}
      {state.selected.filter(c => !state.choices.some(v => v.id === c.id && v.label === c.label)).map(choice => <label key={`saved-${choice.id}`} style={{ display: 'block' }}><input type="checkbox" checked onChange={() => controller.toggle(choice.id, false)} />Unavailable saved selection: {choice.label} ({choice.id}). Deselect to reconfigure.</label>)}
      <button type="button" onClick={() => void controller.refresh()}>Refresh task capabilities</button>
    </fieldset>
    <fieldset disabled={disabled} style={{ minWidth: 0 }}><legend>Execution allowance</legend>
      {allowanceFields.map(key => <div key={key}>
        <label htmlFor={`${id}-${key}`}>{labels[key]}</label>
        <input id={`${id}-${key}`} type="text" inputMode="numeric" value={state.fields[key]} aria-invalid={!!state.errors[key]} aria-describedby={`${id}-${key}-help`} onChange={e => controller.field(key, e.target.value)} style={{ maxWidth: '100%', boxSizing: 'border-box' }} />
        <p id={`${id}-${key}-help`} role={state.errors[key] ? 'alert' : undefined}>{state.errors[key] ?? (key === 'modelRequests' ? 'Whole number 1–32. Default 8.' : key === 'toolCalls' ? 'Whole number 0–128. Default 16. Zero allows no tool executions.' : 'Whole number 1000–3600000 milliseconds. Default 600000. Exact milliseconds are retained.')}</p>
      </div>)}
    </fieldset>
    {state.message && <p role="alert">{state.message}</p>}
    <button type="submit" disabled={disabled || state.status !== 'ready' || !state.source.content.trim()}>Review task</button>
  </form>;
}
