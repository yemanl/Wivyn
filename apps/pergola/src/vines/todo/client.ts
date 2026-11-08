import { todo } from '@wivyn/accord';
import { vineClient } from '@/lib/bridge';

/** Todo's methods, called over the channel. */
export const todoClient = vineClient(todo);
