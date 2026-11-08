import { conversations, type ConversationMetadata } from '@wivyn/accord';
import { useEffect, useMemo } from 'react';
import { toast } from 'sonner';
import { listen, vines } from '@/lib/bridge';
import { chooseConversationProject } from '@/lib/choose-project';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { withRetryIdentity } from './retry-identity';
import { initialConversationReader } from './initial-conversation';
import { useTabs } from './tabs-store';

/** The saved conversations and which one is selected. Re-reads when Heartwood says one changed, and polls as a fallback. */
export function useConversations() {
  const initial = useMemo(initialConversationReader, []);
  const [list, reload] = useBridgeRead(signal => initial.read(vines.conversations, signal), { everyMs: 2000 });
  const create = useMemo(() => withRetryIdentity(conversationId => vines.conversations.create({ conversationId })), []);
  useEffect(() => listen(conversations, 'changed', reload), [reload]);

  /** Opens a conversation in the active tab, or in a new tab beside it. */
  async function select(conversationId: string, newTab = false) {
    initial.skip();
    useTabs.getState().show(conversationId, list.status === 'ready' ? list.value.selectedConversationId : null, newTab);
    try { await vines.conversations.select({ conversationId }); }
    catch { toast.error('没能切换对话，请重试。'); }
    reload();
  }

  async function startNew(withProject: boolean | string = false) {
    initial.skip();
    try {
      const entry = await create();
      if (typeof withProject === 'string') {
        await vines.conversations.update({ action: 'project', conversationId: entry.conversationId, cwd: withProject });
      }
      await select(entry.conversationId, true);
      if (withProject === true) await chooseProject(entry.conversationId);
    } catch {
      // The id is kept, so trying again cannot create a second conversation.
      toast.error('没能确认新对话已创建。再点一次会用同一个身份重试。');
    }
  }

  async function setArchived(conversationId: ConversationMetadata['conversationId'], archived: boolean) {
    initial.skip();
    try { await vines.conversations.update({ action: 'archive', conversationId, archived }); }
    catch { toast.error(archived ? '没能归档这个对话，请重试。' : '没能恢复这个对话，请重试。'); }
    reload();
  }

  // Renaming to the same title twice is harmless, so a lost reply only needs a re-read.
  async function rename(conversationId: ConversationMetadata['conversationId'], title: string) {
    try { await vines.conversations.update({ action: 'rename', conversationId, title }); }
    catch { toast.error('没能重命名这个对话，请重试。'); }
    reload();
  }

  async function chooseProject(conversationId: string) {
    const current = list.status === 'ready' ? list.value.conversations.find(item => item.conversationId === conversationId)?.project?.cwd : undefined;
    try { await chooseConversationProject(conversationId, current); }
    catch { toast.error('没能设置项目目录，请重试。'); }
    reload();
  }

  async function clearProject(conversationId: ConversationMetadata['conversationId']) {
    try { await vines.conversations.update({ action: 'project', conversationId, cwd: null }); }
    catch { toast.error('没能移除项目目录，请重试。'); }
    reload();
  }

  return { list, select, startNew, setArchived, rename, chooseProject, clearProject };
}
