import { Brain, FolderPlus, Settings, SquarePen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem,
} from '@/components/ui/sidebar';
import { ConversationGroups } from './ConversationGroups';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { Engine } from './EngineStatus';
import { useShell } from './shell-store';
import type { useConversations } from './use-conversations';

type Props = { engine: Engine; conversations: ReturnType<typeof useConversations> };

/** Three blocks (Inbox is frozen, ADR-0014): the wordmark with New conversation and the feature links; the conversations; Settings at the foot. */
export function AppSidebar({ engine, conversations }: Props) {
  const { page, go } = useShell();
  // A lost Engine makes the window read-only.
  const writable = engine === 'ready' || engine === 'no_model';

  return (
    <Sidebar variant="inset">
      <SidebarHeader>
        <div className="flex h-8 items-center justify-between pl-2">
          <span className="text-sm font-semibold tracking-wide">Wivyn</span>
          <div className="ml-auto flex items-center">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="新建项目对话" disabled={!writable}
                onClick={() => { go('conversation'); void conversations.startNew(true); }}><FolderPlus /></Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">新建项目对话</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="新对话" disabled={!writable}
                onClick={() => { go('conversation'); void conversations.startNew(); }}>
                <SquarePen />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">新对话</TooltipContent>
          </Tooltip>
          </div>
        </div>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton isActive={page === 'memories'} onClick={() => go('memories')}><Brain /><span>Hiraeth</span></SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <ConversationGroups engine={engine} conversations={conversations} />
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
