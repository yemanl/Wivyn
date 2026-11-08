import { trellis } from '@wivyn/accord';
import { vineClient } from '@/lib/bridge';

/** Trellis's methods, called over the channel. */
export const trellisClient = vineClient(trellis);
