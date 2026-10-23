import { useEffect, useState } from 'react';
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { AppSidebar } from './AppSidebar';
import { EngineNotice, engineOf } from './EngineStatus';
import { useShell, type Page } from './shell-store';
import { useConversations } from './use-conversations';

const STARTUP_GRACE_MS = 10_000;
const pageTitle: Record<Exclude<Page, 'conversation'>, string> = { inbox: '收件箱', memories: '记忆', settings: '设置' };

/** The window: an inset sidebar and one main area with a 54px top bar. Pages are mounted here as they are rebuilt. */
export function AppShell() {
  const { page, sidebarOpen, setSidebarOpen } = useShell();
  const [health] = useBridgeRead(wivyn => wivyn.getHealth(), { everyMs: 2000 });
  const [graceOver, setGraceOver] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setGraceOver(true), STARTUP_GRACE_MS); return () => clearTimeout(timer); }, []);
  const engine = engineOf(health, graceOver || health.status === 'ready');
  const conversations = useConversations();

  const list = conversations.list.status === 'ready' ? conversations.list.value : null;
  const current = list?.conversations.find(item => item.conversationId === list.selectedConversationId);
  const title = page === 'conversation' ? current?.title ?? '' : pageTitle[page];

  return (
    <SidebarProvider open={sidebarOpen} onOpenChange={setSidebarOpen} className="h-svh">
      <AppSidebar engine={engine} conversations={conversations} />
      <SidebarInset className="min-w-0 overflow-hidden">
        <header className="flex h-[54px] shrink-0 items-center gap-2 border-b px-3 [-webkit-app-region:drag]">
          <SidebarTrigger className="text-subtle-foreground" />
          <h1 className="truncate text-sm font-medium">{title}</h1>
        </header>
        <EngineNotice engine={engine} />
        <div className="grid flex-1 place-items-center text-sm text-subtle-foreground">
          {page === 'conversation' && !current ? '选一个对话，或新建一个。' : '这一页正在重建。'}
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
