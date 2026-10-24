import { useState } from 'react';
import type { Ask } from '@wivyn/accord';
import { bridge } from '@/lib/bridge';
import { AskCard } from './AskCard';

const NOTICES: Record<string, string> = {
  unknown_ask: 'Wivyn 现在没有在等这个回答，可能这一轮已经停止，或 Heartwood 正在恢复。稍后再试。',
  answer_conflict: '这个问题已经有了别的回答。',
  invalid_answer: '请从选项里选一个。',
};

/**
 * An ask in the transcript. Heartwood saves answers idempotently, so a reply that is lost or refused just
 * leaves the card open for the owner to send again; the next snapshot shows it answered.
 */
export function AskItem({ conversationId, callId, ask, writable }: { conversationId: string; callId: string; ask: Ask; writable: boolean }) {
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [notice, setNotice] = useState<string>();
  const shown: Ask = ask.status === 'open' && sent !== null ? { ...ask, status: 'answered', answer: sent } : ask;

  async function answer(text: string) {
    setSending(true);
    setNotice(undefined);
    try {
      const reply = await bridge().answerAsk({ conversationId, callId, answer: text });
      setSent(reply.answer);
    } catch (error) {
      const code = error instanceof Error ? error.message.split(': ').at(-1) ?? '' : '';
      setNotice(NOTICES[code] ?? '回答没有送达，可以再试一次。');
    } finally {
      setSending(false);
    }
  }

  return <AskCard ask={shown} sending={sending} disabled={!writable} notice={notice} onAnswer={text => void answer(text)} />;
}
