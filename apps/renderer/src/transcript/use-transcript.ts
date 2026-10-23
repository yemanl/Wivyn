import { useEffect, useState } from 'react';
import { bridge } from '@/lib/bridge';
import type { ConversationRead } from './model';
import type { ActivityState } from './activity-state';
import { watchActivity } from './watch-activity';

type TranscriptRead =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; value: ConversationRead; refreshFailed: boolean };

export function useTranscript(conversationId: string) {
  const [read, setRead] = useState<TranscriptRead>({ status: 'loading' });
  const [activity, setActivity] = useState<ActivityState | null>(null);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const value = await bridge().getConversation(conversationId);
        if (value.snapshot.conversationId !== conversationId) throw new Error('conversation_mismatch');
        if (live) setRead({ status: 'ready', value, refreshFailed: false });
      } catch {
        if (live) setRead(previous => previous.status === 'ready' ? { ...previous, refreshFailed: true } : { status: 'failed' });
      } finally {
        if (live) timer = setTimeout(() => void poll(), 2000);
      }
    };
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [conversationId]);
  useEffect(() => watchActivity(bridge().capabilities, conversationId, setActivity), [conversationId]);
  return { read, activity };
}
