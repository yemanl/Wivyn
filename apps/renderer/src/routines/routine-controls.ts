import type { DesktopBridge, Routine } from '@wivyn/contracts';

export type RoutineControl = 'pause' | 'resume' | 'end';
type Client = Pick<DesktopBridge['proactive'], RoutineControl>;

/**
 * Pause, resume and end for saved Routines. A control whose reply is lost keeps its request id, so
 * pressing it again is the same request to the Engine and never a second change. The id is bound to
 * the routine, the control and the revision it was pressed on; a new id is drawn only after success.
 */
export function createRoutineControls(client: () => Client, newId: () => string = () => crypto.randomUUID()) {
  const pending = new Map<string, string>();
  return async (control: RoutineControl, routine: Pick<Routine, 'routineId' | 'revision'>): Promise<Routine> => {
    const key = `${routine.routineId}/${control}/${routine.revision}`;
    const requestId = pending.get(key) ?? newId();
    pending.set(key, requestId);
    const result = await client()[control]({ routineId: routine.routineId, expectedRevision: routine.revision, requestId });
    pending.delete(key);
    return result;
  };
}
