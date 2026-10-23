import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import React, { useId, useRef, useState, useEffect, useCallback } from 'react';
import { allowanceFields } from './manual-configuration';
import type { createManualConfiguration, ManualConfigurationState } from './manual-configuration';
const labels = { modelRequests: 'Model requests', toolCalls: 'Tool executions', durationMs: 'Duration (milliseconds)' } as const;
function UnavailableTaskCapability({ choice, onRemove, refresh }: {
  choice: ManualConfigurationState['selected'][number]; onRemove(): void; refresh: React.RefObject<HTMLButtonElement | null>;
}) {
  const input = useRef<HTMLInputElement | null>(null);
  const capture = useCallback((node: HTMLInputElement | null) => {
    const previous = input.current; input.current = node;
    // Explicit removal retires this exact saved pair and its checkbox. Restore
    // focus at detachment only while the disappearing control still owns it.
    if (!node && previous && previous.ownerDocument.activeElement === previous) refresh.current?.focus({ preventScroll: true });
  }, [refresh]);
  return <label style={{ display: 'block' }}><input ref={capture} type="checkbox" checked onChange={onRemove} />Unavailable saved selection: {choice.label} ({choice.id}). Deselect to reconfigure.</label>;
}

export function ManualTaskConfiguration({ controller, state, disabled, onReview, refreshRef }: {
  controller: ReturnType<typeof createManualConfiguration>; state: ManualConfigurationState; disabled: boolean; onReview(): boolean; refreshRef?: React.RefObject<HTMLButtonElement | null>;
}) {
  const localRefresh = useRef<HTMLButtonElement>(null); const refresh = refreshRef ?? localRefresh;
  const id = useId(); const form = useRef<HTMLFormElement>(null); const [failed, setFailed] = useState(0);
  useEffect(() => { if (failed) form.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus({ preventScroll: true }); }, [failed]);
  return <form ref={form} aria-label="Configure task" noValidate className="flex flex-col gap-5" style={{ minWidth: 0, overflowWrap: 'anywhere' }}
    onKeyDown={e => { if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }}
    onSubmit={e => { e.preventDefault(); if (!disabled && !onReview()) setFailed(n => n + 1); }}>
    <fieldset disabled={disabled} style={{ minWidth: 0 }} className="gap-2 border-0 bg-transparent p-0"><legend className="mb-1 text-xs font-medium text-muted-foreground">Task capabilities</legend>
      <p className="text-xs text-subtle-foreground">Initially all available capabilities are selected. Choose any subset, including none. Refresh never selects later grants.</p>
      {state.status === 'loading' && <p role="status">Reading current capabilities…</p>}
      {state.status === 'ready' && state.choices.length === 0 && <p>No capabilities currently available.</p>}
      {state.choices.map(choice => {
        const selected = state.selected.some(c => c.id === choice.id && c.label === choice.label);
        const obsolete = state.selected.some(c => c.id === choice.id && c.label !== choice.label);
        return <label key={choice.id} className="flex"><input type="checkbox" checked={selected} disabled={obsolete} onChange={e => controller.toggle(choice.id, e.target.checked)} />{choice.label} <span className="font-mono text-[11px] text-subtle-foreground">({choice.id})</span></label>;
      })}
      {state.selected.filter(c => !state.choices.some(v => v.id === c.id && v.label === c.label)).map(choice => <UnavailableTaskCapability key={`saved-${choice.id}`} choice={choice} refresh={refresh} onRemove={() => controller.toggle(choice.id, false)} />)}
      <Button variant="ghost" size="sm" className="-ml-2 justify-self-start" ref={refresh} type="button" onClick={() => void controller.refresh()}>Refresh task capabilities</Button>
    </fieldset>
    <fieldset disabled={disabled} style={{ minWidth: 0 }} className="grid-cols-3 gap-3 border-0 bg-transparent p-0"><legend className="mb-1 text-xs font-medium text-muted-foreground">Execution allowance</legend>
      {allowanceFields.map(key => <div key={key} className="flex min-w-0 flex-col gap-1.5">
        <label htmlFor={`${id}-${key}`}>{labels[key]}</label>
        <Input id={`${id}-${key}`} type="text" inputMode="numeric" value={state.fields[key]} aria-invalid={!!state.errors[key]} aria-describedby={`${id}-${key}-help`} onChange={e => controller.field(key, e.target.value)} style={{ maxWidth: '100%', boxSizing: 'border-box' }} />
        <p id={`${id}-${key}-help`} className="text-[11px] leading-snug text-subtle-foreground" role={state.errors[key] ? 'alert' : undefined}>{state.errors[key] ?? (key === 'modelRequests' ? 'Decimal digits only, 1–32. Default 8.' : key === 'toolCalls' ? 'Decimal digits only, 0–128. Default 16. Zero allows no tool executions.' : 'Decimal digits only, 1000–3600000 milliseconds. Default 600000. Exact milliseconds are retained.')}</p>
      </div>)}
    </fieldset>
    {state.message && <p role="alert">{state.message}</p>}
    <Button size="sm" className="self-start" type="submit" disabled={disabled || state.status !== 'ready' || !state.source.content.trim()}>Review task</Button>
  </form>;
}
