import { vines } from './bridge';

/** Pick a directory in Main's dialog and bind it as the conversation's project. Cancelling changes nothing. */
export async function chooseConversationProject(conversationId: string, current?: string) {
  const cwd = await vines.desktop.chooseDirectory(current ? { defaultPath: current } : {});
  return cwd === null ? null : vines.conversations.update({ action: 'project', conversationId, cwd });
}
