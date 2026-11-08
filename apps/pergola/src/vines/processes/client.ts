import { processes } from '@wivyn/accord';
import { vineClient } from '@/lib/bridge';

/** Processes's methods, called over the channel. */
export const processesClient = vineClient(processes);
