import { usableActionSource } from '../actions/action-source.js';
import { OccurrenceSchema, RoutineSchema } from '@wivyn/contracts';
import type { Occurrence, Routine, TaskBinding } from '@wivyn/contracts';

/** Capture only the displayed, validated pair. Old revisions keep the routine's immutable origin. */
export function occurrenceBinding(routines: readonly Routine[], occurrences: readonly Occurrence[], routine: Routine, occurrence: Occurrence): TaskBinding | null {
  if (!routines.includes(routine) || !occurrences.includes(occurrence)) return null;
  const r = RoutineSchema.safeParse(routine), o = OccurrenceSchema.safeParse(occurrence);
  if (!r.success || !o.success || r.data.routineId !== o.data.routineId || !o.data.taskId) return null;
  return { conversationId: r.data.conversationId, taskId: o.data.taskId };
}


/** Reveal only the intentionally focused control inside this panel, without scrolling ancestors. */
export function revealRoutineControl(panel: HTMLElement | null, control: HTMLElement | null) {
  if (!panel || !usableActionSource(control) || control.ownerDocument.activeElement !== control || !panel.contains(control) || panel.clientHeight <= 0) return;
  const bounds = control.getBoundingClientRect();
  const edge = panel.getBoundingClientRect().top + panel.clientTop;
  const inset = Math.min(8, panel.clientHeight / 4); // Keep the focus outline inside the viewport.
  const top = edge + inset;
  const bottom = edge + panel.clientHeight - inset;
  const offset = bounds.top < top ? bounds.top - top
    : bounds.bottom > bottom ? Math.min(bounds.bottom - bottom, bounds.top - top) : 0;
  if (offset) panel.scrollTop += offset;
}
