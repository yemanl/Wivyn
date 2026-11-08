import { tendril } from '@wivyn/accord';
import { vineClient } from '@/lib/bridge';

/** Tendril's methods, called over the channel. */
export const tendrilClient = vineClient(tendril);
