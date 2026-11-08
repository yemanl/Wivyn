import { createContext, useContext } from 'react';
import type { AgentReadiness } from '@wivyn/accord';
import type { BridgeRead } from '@/lib/use-bridge-read';
import type { useConversations } from './use-conversations';

/** What the shell knows that a Vine's part in the window may need. */
export type Workspace = {
  readonly readiness: BridgeRead<AgentReadiness>;
  /** Heartwood answers, so writes can be sent. */
  readonly writable: boolean;
  readonly conversations: ReturnType<typeof useConversations>;
  openConversation(conversationId: string): void;
  /** Send `message` to a conversation as the owner, through its composer, whose draft stays as it is. */
  send(conversationId: string, message: string): Promise<void>;
};

const WorkspaceContext = createContext<Workspace | null>(null);
export const WorkspaceProvider = WorkspaceContext.Provider;

export function useWorkspace(): Workspace {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw new Error('useWorkspace needs the WorkspaceProvider that AppShell sets.');
  return workspace;
}
