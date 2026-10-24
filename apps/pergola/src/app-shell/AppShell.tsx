import { useEffect, useMemo, useRef, useState } from 'react';
import { Composer } from '@/composer/Composer';
import { useTurnState } from '@/composer/use-turn-state';
import { InboxPage } from '@/inbox/InboxPage';
import { MemoriesPage } from '@/memories/MemoriesPage';
import { SettingsPage } from '@/settings/SettingsPage';
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { ConversationTranscript } from '@/transcript/ConversationTranscript';
import type { ReadingPosition } from '@/transcript/model';
import { ConversationHeader } from './ConversationHeader';
import { AppSidebar } from './AppSidebar';
import { EngineIndicator, engineOf } from './EngineStatus';
import { useShell } from './shell-store';
import { useConversations } from './use-conversations';

const STARTUP_GRACE_MS = 10_000;
const noConversations: never[] = [];

/**
 * The window, laid out like Linear: a title strip holds the traffic lights and a sidebar toggle
 * that never moves; under it sit the sidebar and the main card. A hidden sidebar peeks on hover.
 */
export function AppShell() {
  const { page, go, sidebarOpen, setSidebarOpen } = useShell();
  const [health] = useBridgeRead(wivyn => wivyn.getHealth(), { everyMs: 2000 });
  const [graceOver, setGraceOver] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setGraceOver(true), STARTUP_GRACE_MS); return () => clearTimeout(timer); }, []);
  const engine = engineOf(health, graceOver || health.status === 'ready');
  const conversations = useConversations();

  const lastList = useRef(conversations.list.status === 'ready' ? conversations.list.value : null);
  if (conversations.list.status === 'ready') lastList.current = conversations.list.value;
  const list = lastList.current;
  const positions = useRef(new Map<string, ReadingPosition>());
  const current = list?.conversations.find(item => item.conversationId === list.selectedConversationId);
  const { projectLocked } = useTurnState(current?.conversationId ?? '');
  const titles = useMemo(() => new Map(list?.conversations.map(item => [item.conversationId, item.title])), [list]);
  const openConversation = (conversationId: string) => { go('conversation'); void conversations.select(conversationId); };

  return (
    <SidebarProvider open={sidebarOpen} onOpenChange={setSidebarOpen} className="h-svh">
      {/* pl-[84px] clears the macOS traffic lights; the strip drags the window. */}
      <div className="fixed inset-x-0 top-0 z-40 flex h-(--titlebar-height) items-center gap-2 pr-4 pl-[84px] [-webkit-app-region:drag]">
        <SidebarTrigger className="text-subtle-foreground" />
        <div className="ml-auto"><EngineIndicator engine={engine} /></div>
      </div>
      <AppSidebar engine={engine} conversations={conversations} />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        {page === 'conversation' && (
          <ConversationHeader title={current?.title ?? ''} cwd={current?.project?.cwd ?? null} branch={current?.project?.branch ?? null}
            disabled={!current || projectLocked || engine !== 'ready' && engine !== 'no_model'}
            chooseProject={current ? () => void conversations.chooseProject(current.conversationId) : undefined}
            clearProject={current ? () => void conversations.clearProject(current.conversationId) : undefined} />
        )}
        {page === 'inbox' ? (
          <InboxPage titles={titles} conversations={list?.conversations ?? noConversations} currentConversationId={list?.selectedConversationId ?? null} writable={engine === 'ready' || engine === 'no_model'} openConversation={openConversation} />
        ) : page === 'memories' ? (
          <MemoriesPage titles={titles} writable={engine === 'ready' || engine === 'no_model'} openConversation={openConversation} />
        ) : page === 'settings' ? (
          <SettingsPage health={health} writable={engine === 'ready' || engine === 'no_model'} />
        ) : current ? (
          <>
            <ConversationTranscript key={current.conversationId} conversationId={current.conversationId} positions={positions.current} writable={engine === 'ready' || engine === 'no_model'} />
            <Composer key={`composer-${current.conversationId}`} conversationId={current.conversationId} engine={engine} archived={current.archived} project={current.project} />
          </>
        ) : (
          <div className="grid min-h-0 flex-1 place-items-center text-sm text-subtle-foreground">
            选一个对话，或新建一个。
          </div>
        )}
      </SidebarInset>
    </SidebarProvider>
  );
}
