import { hiraeth } from '@wivyn/accord';
import { vineClient } from '@/lib/bridge';

/** Hiraeth's methods, called over the channel. */
export const hiraethClient = vineClient(hiraeth);
