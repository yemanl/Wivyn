import { useEffect, useMemo, useRef, useState } from 'react';
import { Composer } from '@/composer/Composer';
import { useTranscriptState } from '@/transcript/use-transcript';
import { useComposer } from '@/composer/use-composer';
import { ArchiveSection } from '@/settings/ArchiveSection';
import { InboxPage } from '@/inbox/InboxPage';
import { MemoriesPage } from '@/memories/MemoriesPage';
import { SettingsPage } from '@/settings/SettingsPage';
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { ConversationTranscript } from '@/transcript/ConversationTranscript';
import type { ReadingPosition } from '@/transcript/model';
import { AppSidebar } from './AppSidebar';
import { ConversationBackdrop, StartContinue, StartHeading } from './StartPage';
import { EngineIndicator, engineOf } from './EngineStatus';
import { useShell } from './shell-store';
import { useConversations } from './use-conversations';
import { TabStrip } from './TabStrip';

const STARTUP_GRACE_MS = 10_000;
const noConversations: never[] = [];

/**
 * The window, laid out like Linear: a title strip holds the traffic lights, a sidebar toggle that never moves and the
 * open conversations as tabs; under it sit the sidebar and the main card. A hidden sidebar peeks on hover.
 */
export function AppShell() {
  const { page, mode, go, sidebarOpen, setSidebarOpen } = useShell();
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
  const transcript = useTranscriptState(current?.conversationId ?? '');
  const { phase, turn } = useComposer(current?.conversationId ?? '');
  const hasContent = transcript.read.status === 'failed' || transcript.items.length > 0 || (transcript.read.status === 'ready' && (transcript.read.value.snapshot.turns.length > 0 || transcript.read.value.pending !== null)) || Boolean(turn) || ['sending', 'checking', 'unresolved'].includes(phase.kind);
  const titles = useMemo(() => new Map(list?.conversations.map(item => [item.conversationId, item.title])), [list]);
  const openConversation = (conversationId: string) => { go('conversation'); void conversations.select(conversationId); };
  const writable = engine === 'ready' || engine === 'no_model';

  return (
    <SidebarProvider open={sidebarOpen} onOpenChange={setSidebarOpen} className="h-svh">
      {/* Traffic lights, toggle and tabs share one centre line (apps/desktop trafficLightPosition); pl-[82px] leaves the
          same gap after the green light as between the lights. With the sidebar open, the tabs line up with the card. */}
      <div className="fixed inset-x-0 top-0 z-40 flex h-(--titlebar-height) items-center gap-2 pr-4 pl-[82px] [-webkit-app-region:drag]">
        <SidebarTrigger className="text-subtle-foreground" />
        <div className={`flex min-w-0 flex-1 transition-[padding] duration-[220ms] ease-out motion-reduce:transition-none ${sidebarOpen ? 'pl-[122px]' : 'pl-1'}`}>
          {list && <TabStrip conversations={list.conversations} selectedId={list.selectedConversationId} current={page === 'conversation' && mode.kind === 'workspace'}
            open={openConversation} startNew={() => { go('conversation'); void conversations.startNew(); }} writable={writable} />}
        </div>
        <EngineIndicator engine={engine} />
      </div>
      <AppSidebar engine={engine} conversations={conversations} />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <div inert={mode.kind === 'settings'} className={`flex min-h-0 flex-1 flex-col ${mode.kind === 'settings' ? 'invisible' : ''}`}>
          {page === 'inbox' ? (
            <InboxPage titles={titles} conversations={list?.conversations ?? noConversations} currentConversationId={list?.selectedConversationId ?? null} writable={engine === 'ready' || engine === 'no_model'} openConversation={openConversation} />
          ) : page === 'memories' ? (
            <MemoriesPage titles={titles} writable={engine === 'ready' || engine === 'no_model'} openConversation={openConversation} />
          ) : current ? (
            <div className="relative flex min-h-0 flex-1 flex-col" data-conversation-layout={hasContent ? 'docked' : 'empty'}>
              {/* The wisteria stays behind the whole conversation (WIVYN-49), quieter once there is something to read. */}
              <ConversationBackdrop quiet={hasContent} />
              <div className={hasContent ? 'relative flex min-h-0 flex-1 flex-col' : 'hidden'}><ConversationTranscript key={current.conversationId} conversationId={current.conversationId} positions={positions.current} writable={engine === 'ready' || engine === 'no_model'} /></div>
              {/* The same Composer instance docks after the first send: the start page's art and words are siblings, never its parents. */}
              <div className={hasContent ? 'relative' : 'relative flex flex-1 flex-col items-center justify-center pb-[8%]'}>
                {!hasContent && <StartHeading />}
                <Composer key={`composer-${current.conversationId}`} conversationId={current.conversationId} engine={engine} archived={current.archived} project={current.project} />
                {!hasContent && <StartContinue conversations={list?.conversations ?? noConversations} currentId={current.conversationId} open={openConversation} />}
              </div>
            </div>
          ) : (
            <div className="grid min-h-0 flex-1 place-items-center text-sm text-subtle-foreground">
              选一个对话，或新建一个。
            </div>
          )}
        </div>
        <div hidden={mode.kind !== 'settings'} className="absolute inset-0 flex min-h-0 flex-col hidden:hidden">
          <SettingsPage health={health} writable={engine === 'ready' || engine === 'no_model'} active={mode.kind === 'settings'} section={mode.kind === 'settings' ? mode.section : 'model'} archive={<ArchiveSection conversations={conversations} writable={engine === 'ready' || engine === 'no_model'} openConversation={openConversation} />} />
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
