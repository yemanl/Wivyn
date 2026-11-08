import { review } from '@wivyn/accord';
import { vineClient } from '@/lib/bridge';

/** Review's methods, called over the channel. */
export const reviewClient = vineClient(review);
