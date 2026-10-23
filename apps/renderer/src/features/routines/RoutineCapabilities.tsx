import { Button } from '../../components/ui/button';
import React, { useCallback, useRef, useLayoutEffect, useMemo } from 'react';
import { sameCapability, unavailableSelections } from './repair-controller';
import type { createRoutineRepair, RepairState, Definition } from './repair-controller';
import { createCapabilityRef, captureCapabilityDeselect, restoreCapabilityFocus } from './capability-focus';
function CapabilityChoice({ choice, checked, disabled, disableOnDeselect = false, unavailable = false, toggle, retire }: {
  choice: Definition['capabilities'][number]; checked: boolean; disabled?: boolean; disableOnDeselect?: boolean; unavailable?: boolean;
  toggle(checked: boolean): void; retire(input: HTMLInputElement): void;
}) {
  const capture = useMemo(() => createCapabilityRef(retire), [retire]);
  return <label style={{ display: 'block' }}><input ref={capture} type="checkbox" checked={checked} disabled={disabled} onChange={event => { captureCapabilityDeselect(event.target, disableOnDeselect, retire); toggle(event.target.checked); }} />{unavailable ? 'Unavailable saved selection: ' : ''}{choice.label} ({choice.id}){unavailable ? '. Deselect to remove.' : ''}</label>;
}
export function RoutineCapabilities({ controller, state, disabled }: { controller: ReturnType<typeof createRoutineRepair>; state: RepairState; disabled: boolean }) {
  const refresh = useRef<HTMLButtonElement>(null);
  const retired = useRef<HTMLInputElement | null>(null);
  const retire = useCallback((input: HTMLInputElement) => { retired.current = input; }, []);
  useLayoutEffect(() => {
    const previous = retired.current; retired.current = null;
    restoreCapabilityFocus(previous, refresh.current, disabled);
  });
  const selected = state.draft?.value.capabilities ?? [];
  return <fieldset disabled={disabled} style={{ minWidth: 0, overflowWrap: 'anywhere' }} aria-label="Tools for the modified plan"><legend>Tools for the modified plan</legend>
    <p>Saved selections are preserved. Choose any subset, including none. Refresh leaves later grants unchecked. Remove an unavailable saved pair before choosing its replacement.</p>
    {state.status === 'loading' && <p role="status">Reading current routine capabilities… Review waits for discovery.</p>}
    {state.status === 'ready' && !state.choices.length && <p role="status">No capabilities currently available.</p>}
    {(state.status === 'idle' || state.status === 'unavailable') && <p role="alert">Routine capability discovery unavailable. Last-known choices may be stale; this is not an empty discovery. Refresh routine capabilities before reviewing.</p>}
    {state.choices.map(choice => {
      const checked = selected.some(c => sameCapability(c, choice));
      const obsolete = selected.some(c => c.id === choice.id && !sameCapability(c, choice));
      return <CapabilityChoice key={`current-${choice.id}-${choice.label}`} choice={choice} checked={checked} retire={retire}
        disableOnDeselect={state.status !== 'ready'} disabled={obsolete || !checked && (state.status !== 'ready' || selected.length >= 64)}
        toggle={checked => controller.toggle(choice, checked)} />;
    })}
    {unavailableSelections(state).map(choice => <CapabilityChoice key={`saved-${choice.id}-${choice.label}`} choice={choice} checked unavailable retire={retire} toggle={() => controller.toggle(choice, false)} />)}
    {!!unavailableSelections(state).length && <p role="alert">Remove unavailable saved selections before reviewing. Current Engine authority will be checked again at review and confirmation.</p>}
    <Button variant="outline" size="sm" ref={refresh} type="button" onClick={() => { if (!disabled) void controller.refresh(); }}>Refresh routine capabilities</Button>
  </fieldset>;
}
