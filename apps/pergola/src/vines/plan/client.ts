import { plan } from '@wivyn/accord';
import { vineClient } from '@/lib/bridge';

/** Plan's methods, called over the channel. */
export const planClient = vineClient(plan);
