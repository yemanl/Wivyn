import { ask } from '@wivyn/accord';
import { vineClient } from '@/lib/bridge';

/** Ask's methods, called over the channel. */
export const askClient = vineClient(ask);
