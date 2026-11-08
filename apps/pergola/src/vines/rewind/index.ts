import { Undo2Icon } from 'lucide-react';
import { commandFits } from '@/composer/suggest';
import { vines } from '@/lib/bridge';
import type { PergolaVine } from '../types';
import { useRewindAsked } from './asked';
import { RewindAction } from './RewindAction';

/**
 * Rewind in the window: 回到这里之前 on each of the owner's settled messages, and `/rewind`, which opens it on the last
 * one while no turn runs.
 */
export const rewindVine: PergolaVine = {
  name: 'rewind',
  messageActions: [{ id: 'rewind', Action: RewindAction }],
  suggestions: [{
    id: 'rewind',
    trigger: '/',
    label: '命令',
    async search({ conversationId, query }) {
      if (!commandFits(query, 'rewind', '回到上一条消息之前 回退')) return [];
      const last = (await vines.conversations.snapshot({ conversationId, page: { limit: 0 } })).turns.at(-1);
      if (!last || last.status === 'pending') return [];
      return [{ id: 'rewind', label: '/rewind', detail: '回到上一条消息之前', icon: Undo2Icon, run: () => useRewindAsked.getState().ask(last.requestId) }];
    },
  }],
};
