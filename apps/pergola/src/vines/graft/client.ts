import { graft } from '@wivyn/accord';
import { vineClient } from '@/lib/bridge';

/** Graft's methods, called over the channel. */
export const graftClient = vineClient(graft);
