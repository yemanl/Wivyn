import { rewind } from '@wivyn/accord';
import { vineClient } from '@/lib/bridge';

/** Rewind's methods, called over the channel. */
export const rewindClient = vineClient(rewind);
