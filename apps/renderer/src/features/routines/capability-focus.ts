import { usableActionSource } from '../actions/action-source.js';
import { revealRoutineControl } from './occurrence-navigation.js';

/** Capture ownership at React detachment; focus waits for the replacement DOM. */
export function createCapabilityRef(retire: (input: HTMLInputElement) => void) {
  let previous: HTMLInputElement | null = null;
  return (node: HTMLInputElement | null) => {
    const old = previous; previous = node;
    if (!node && old && old.ownerDocument.activeElement === old) retire(old);
  };
}
/** A selected current choice can become disabled in place when discovery is stale. */
export function captureCapabilityDeselect(input: HTMLInputElement, disableOnDeselect: boolean, retire: (input: HTMLInputElement) => void) {
  if (disableOnDeselect && !input.checked && input.ownerDocument.activeElement === input) retire(input);
}
export function restoreCapabilityFocus(retired: HTMLInputElement | null, refresh: HTMLButtonElement | null, disabled: boolean) {
  if (!retired || disabled || !usableActionSource(refresh)) return;
  const doc = retired.ownerDocument;
  if (doc.activeElement !== doc.body && doc.activeElement !== retired) return;
  refresh.focus({ preventScroll: true });
  revealRoutineControl(refresh.closest<HTMLElement>('.capability-manager'), refresh);
}
