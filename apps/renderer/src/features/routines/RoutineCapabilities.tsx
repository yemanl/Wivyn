import React, { useCallback, useRef } from 'react';
import { sameCapability, unavailableSelections } from './repair-controller';
import type { createRoutineRepair, RepairState, Definition } from './repair-controller';
import { revealRoutineControl } from './occurrence-navigation';
function Unavailable({ choice, remove, refresh }: { choice: Definition['capabilities'][number]; remove(): void; refresh: React.RefObject<HTMLButtonElement | null> }) {
  const input = useRef<HTMLInputElement | null>(null);
  const capture = useCallback((node: HTMLInputElement | null) => {
    const previous = input.current; input.current = node;
    if (!node && previous?.ownerDocument.activeElement === previous && refresh.current && !refresh.current.disabled) {
      refresh.current.focus({ preventScroll: true });
      revealRoutineControl(refresh.current.closest<HTMLElement>('.capability-manager'), refresh.current);
    }
  }, [refresh]);
  return <label style={{ display: 'block' }}><input ref={capture} type="checkbox" checked onChange={remove} />Unavailable saved selection: {choice.label} ({choice.id}). Deselect to remove.</label>;
}
export function RoutineCapabilities({ controller, state, disabled }: { controller: ReturnType<typeof createRoutineRepair>; state: RepairState; disabled: boolean }) {
  const refresh = useRef<HTMLButtonElement>(null);
  const selected = state.draft?.value.capabilities ?? [];
  return <fieldset disabled={disabled} style={{ minWidth: 0, overflowWrap: 'anywhere' }} aria-label="Tools for the modified plan"><legend>Tools for the modified plan</legend>
    <p>Saved selections are preserved. Choose any subset, including none. Refresh leaves later grants unchecked. Remove an unavailable saved pair before choosing its replacement.</p>
    {state.status === 'loading' && <p role="status">Reading current routine capabilities… Review waits for discovery.</p>}
    {state.status === 'ready' && !state.choices.length && <p role="status">No capabilities currently available.</p>}
    {(state.status === 'idle' || state.status === 'unavailable') && <p role="alert">Routine capability discovery unavailable. Last-known choices may be stale; this is not an empty discovery. Refresh routine capabilities before reviewing.</p>}
    {state.choices.map(choice => {
      const checked = selected.some(c => sameCapability(c, choice));
      const obsolete = selected.some(c => c.id === choice.id && !sameCapability(c, choice));
      return <label key={choice.id} style={{ display: 'block' }}><input type="checkbox" checked={checked}
        disabled={obsolete || !checked && (state.status !== 'ready' || selected.length >= 64)}
        onChange={event => controller.toggle(choice, event.target.checked)} />{choice.label} ({choice.id})</label>;
    })}
    {unavailableSelections(state).map(choice => <Unavailable key={`${choice.id}-${choice.label}`} choice={choice} refresh={refresh} remove={() => controller.toggle(choice, false)} />)}
    {!!unavailableSelections(state).length && <p role="alert">Remove unavailable saved selections before reviewing. Current Engine authority will be checked again at review and confirmation.</p>}
    <button ref={refresh} type="button" onClick={() => { if (!disabled) void controller.refresh(); }}>Refresh routine capabilities</button>
  </fieldset>;
}
