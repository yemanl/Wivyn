import { useMemo } from 'react';
import { toast } from 'sonner';
import { bridge } from '@/lib/bridge';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { withRetryIdentity } from './retry-identity';

/** The saved conversations and which one the Engine has selected. Polls, so other windows' changes show up. */
export function useConversations() {
  const [list, reload] = useBridgeRead(wivyn => wivyn.listConversations(), { everyMs: 2000 });
  const create = useMemo(() => withRetryIdentity(id => bridge().createConversation(id)), []);

  async function select(conversationId: string) {
    try { await bridge().selectConversation(conversationId); }
    catch { toast.error('没能切换对话，请重试。'); }
    reload();
  }

  async function startNew() {
    try {
      const entry = await create();
      await select(entry.conversationId);
    } catch {
      // The id is kept, so trying again cannot create a second conversation.
      toast.error('没能确认新对话已创建。再点一次会用同一个身份重试。');
    }
  }

  return { list, select, startNew };
}
