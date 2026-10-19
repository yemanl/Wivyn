import { OccurrenceSchema, RoutineSchema } from '@wivyn/contracts';
import type { Occurrence, Routine, TaskBinding } from '@wivyn/contracts';

/** Capture only the displayed, validated pair. Old revisions keep the routine's immutable origin. */
export function occurrenceBinding(routines: readonly Routine[], occurrences: readonly Occurrence[], routine: Routine, occurrence: Occurrence): TaskBinding | null {
  if (!routines.includes(routine) || !occurrences.includes(occurrence)) return null;
  const r = RoutineSchema.safeParse(routine), o = OccurrenceSchema.safeParse(occurrence);
  if (!r.success || !o.success || r.data.routineId !== o.data.routineId || !o.data.taskId) return null;
  return { conversationId: r.data.conversationId, taskId: o.data.taskId };
}
