import type { ConversationMetadata } from '@wivyn/contracts';
import { Brain, Inbox, Settings, SquarePen } from 'lucide-react';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader,
  SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarMenuSkeleton, SidebarRail,
} from '@/components/ui/sidebar';
import { EngineDot, type Engine } from './EngineStatus';
import { useShell } from './shell-store';
import type { useConversations } from './use-conversations';

type Props = { engine: Engine; conversations: ReturnType<typeof useConversations> };

/** Three blocks, like the Claude Code and Codex desktop apps: features, conversations, settings. */
export function AppSidebar({ engine, conversations }: Props) {
  const { page, go } = useShell();
  const { list, select, startNew } = conversations;
  const writable = engine === 'ready' || engine === 'no_model';
  const selected = list.status === 'ready' ? list.value.selectedConversationId : null;

  return (
    <Sidebar variant="inset" collapsible="icon">
      {/* pt-11 leaves room for the macOS traffic lights; the strip drags the window. */}
      <SidebarHeader className="pt-11 [-webkit-app-region:drag]">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton tooltip="新对话" disabled={!writable} onClick={() => { go('conversation'); void startNew(); }}>
              <SquarePen /><span>新对话</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton tooltip="收件箱" isActive={page === 'inbox'} onClick={() => go('inbox')}>
              <Inbox /><span>收件箱</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton tooltip="记忆" isActive={page === 'memories'} onClick={() => go('memories')}>
              <Brain /><span>记忆</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup className="group-data-[collapsible=icon]:hidden">
          <SidebarGroupLabel>对话</SidebarGroupLabel>
          <SidebarMenu>
            {list.status === 'loading' && [0, 1, 2].map(n => <SidebarMenuItem key={n}><SidebarMenuSkeleton /></SidebarMenuItem>)}
            {list.status === 'failed' && <p className="px-2 py-1 text-xs text-subtle-foreground">暂时读不到对话列表。</p>}
            {list.status === 'ready' && recent(list.value.conversations).map(item => (
              <SidebarMenuItem key={item.conversationId}>
                <SidebarMenuButton
                  isActive={page === 'conversation' && item.conversationId === selected}
                  onClick={() => { go('conversation'); void select(item.conversationId); }}
                >
                  <span>{item.title}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
            {list.status === 'ready' && recent(list.value.conversations).length === 0 && (
              <p className="px-2 py-1 text-xs text-subtle-foreground">还没有对话。</p>
            )}
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton tooltip="设置" isActive={page === 'settings'} onClick={() => go('settings')}>
              <Settings /><span>设置</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <EngineDot engine={engine} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

// Pinned and archived groups come with their own components; this block lists the rest, newest first.
function recent(items: ConversationMetadata[]) {
  return items.filter(item => !item.archived).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
