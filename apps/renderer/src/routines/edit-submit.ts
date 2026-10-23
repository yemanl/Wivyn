import { bridge } from '@/lib/bridge';
import { createEditSubmit } from './routine-edit';

/** One window-wide submit per editing attempt: a retry after a remount or a lost reply is the identical frozen proposal. */
export const submitEdit = createEditSubmit(() => bridge().proactive);
