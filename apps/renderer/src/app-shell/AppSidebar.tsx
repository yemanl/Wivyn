import type { ConversationMetadata } from '@wivyn/contracts';
import { Brain, ChevronDown, Inbox, Settings, SquarePen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader,
  SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarMenuSkeleton,
} from '@/components/ui/sidebar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { Engine } from './EngineStatus';
import { useShell } from './shell-store';
import type { useConversations } from './use-conversations';

type Props = { engine: Engine; conversations: ReturnType<typeof useConversations> };

/** Three blocks: the wordmark with New conversation and the feature links; the conversations; Settings at the foot. */
export function AppSidebar({ engine, conversations }: Props) {
  const { page, go } = useShell();
  const { list, select, startNew } = conversations;
  // A lost Engine makes the window read-only.
  const writable = engine === 'ready' || engine === 'no_model';
  const selected = list.status === 'ready' ? list.value.selectedConversationId : null;
  const items = list.status === 'ready' ? recent(list.value.conversations) : [];

  return (
    <Sidebar variant="inset">
      <SidebarHeader>
        <div className="flex h-8 items-center justify-between pl-2">
          <span className="text-sm font-semibold tracking-wide">Wivyn</span>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="新对话" disabled={!writable}
                onClick={() => { go('conversation'); void startNew(); }}>
                <SquarePen />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">新对话</TooltipContent>
          </Tooltip>
        </div>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton isActive={page === 'inbox'} onClick={() => go('inbox')}><Inbox /><span>收件箱</span></SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton isActive={page === 'memories'} onClick={() => go('memories')}><Brain /><span>记忆</span></SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <Collapsible defaultOpen className="group/collapsible">
          <SidebarGroup>
            <SidebarGroupLabel asChild>
              <CollapsibleTrigger className="w-fit gap-1 hover:text-sidebar-foreground">
                对话
                <ChevronDown className="size-3! transition-transform group-data-[state=closed]/collapsible:-rotate-90" />
              </CollapsibleTrigger>
            </SidebarGroupLabel>
            <CollapsibleContent>
              <SidebarMenu>
                {list.status === 'loading' && [0, 1, 2].map(n => <SidebarMenuItem key={n}><SidebarMenuSkeleton /></SidebarMenuItem>)}
                {list.status === 'failed' && <p className="px-2 py-1 text-xs text-subtle-foreground">暂时读不到对话列表。</p>}
                {list.status === 'ready' && items.length === 0 && <p className="px-2 py-1 text-xs text-subtle-foreground">还没有对话。</p>}
                {items.map(item => (
                  <SidebarMenuItem key={item.conversationId}>
                    <SidebarMenuButton
                      isActive={page === 'conversation' && item.conversationId === selected}
                      onClick={() => { go('conversation'); void select(item.conversationId); }}
                    >
                      <span>{item.title}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </CollapsibleContent>
          </SidebarGroup>
        </Collapsible>
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton isActive={page === 'settings'} onClick={() => go('settings')}><Settings /><span>设置</span></SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}

// Pinned and archived groups come with their own components; this block lists the rest, newest first.
function recent(items: ConversationMetadata[]) {
  return items.filter(item => !item.archived).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
